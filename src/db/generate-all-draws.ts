import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { createDb } from "./index";
import {
  categories,
  clubs,
  draws,
  drawSlots,
  entries,
  groupMembers,
  groups,
  matches,
  players,
  scoreAuditLogs,
  tournaments,
} from "./schema";
import { selectDashboardKPIsFromDb, selectMatchesAndTiesFromDb } from "./repository";
import {
  distributeIntoGroups,
  nextPow2,
  partitionDirectKoSeeds,
  placeDirectKoSeeds,
} from "../engine/seeding";
import { generateRoundRobinPairings } from "../engine/round-robin";
import { buildKnockoutBracket } from "../engine/bracket";
import type { SeedableParticipant } from "../engine/types";
import { generateScoreSheetsPdf } from "../lib/exporters/pdf-generator";

const SLUG = "bdttc-2026";

function makePrefix(catName: string): string {
  // Ensure deterministic unique prefixes per category (avoid collisions between Boys/Girls/U9/U11/U13/etc.)
  const map: Record<string, string> = {
    "Hopes Boys Singles (U9)": "U9B",
    "Hopes Girls Singles (U9)": "U9G",
    "U-11 Boys Singles": "U11B",
    "U-11 Girls Singles": "U11G",
    "U-13 Boys Singles": "U13B",
    "U-13 Girls Singles": "U13G",
    "U-15 Boys Singles": "U15B",
    "U-15 Girls Singles": "U15G",
    "U-17 Boys Singles": "U17B",
    "U-17 Girls Singles": "U17G",
    "U-19 Boys Singles": "U19B",
    "U-19 Girls Singles": "U19G",
    "Men's Open Singles": "MENS",
    "Women's Open Singles": "WS",
    "Men's Doubles": "MD",
    "Mixed Doubles": "XD",
    "Veteran 39+ Men's Singles": "V39M",
    "Veteran 39+ Women's Singles": "V39W",
    "Veteran 49+ Men's Singles": "V49M",
    "Veteran 59+ Men's Singles": "V59M",
    "Veteran 64+ Men's Singles": "V64M",
  };
  return (
    map[catName] ??
    catName
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 6)
      .toUpperCase()
  );
}

interface CatSummary {
  category: string;
  entries: number;
  stage: string;
  structure: string;
  directSeeds: number;
  playableMatches: number;
  byes: number;
  collisions: number;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not set.");
  const db = createDb(url);

  const [t] = await db.select().from(tournaments).where(eq(tournaments.slug, SLUG)).limit(1);
  if (!t) throw new Error(`Tournament ${SLUG} not found.`);

  const [catRows, allEntryRows] = await Promise.all([
    db.select().from(categories).where(eq(categories.tournamentId, t.id)),
    db
      .select({
        entryUuid: entries.id,
        categoryId: entries.categoryId,
        entryCode: entries.entryCode,
        seed: entries.seed,
        entryStatus: entries.entryStatus,
        eligibilityWarnings: entries.eligibilityWarnings,
        playerName: players.fullName,
        clubName: clubs.canonicalName,
        clubIsInd: clubs.isIndependent,
        partnerRawName: entries.partnerRawName,
      })
      .from(entries)
      .innerJoin(players, eq(entries.playerId, players.id))
      .leftJoin(clubs, eq(entries.clubId, clubs.id))
      .where(eq(entries.tournamentId, t.id)),
  ]);

  const catById = new Map(catRows.map((c) => [c.id, c]));

  // Report all PARTNER_ONLY_FLAG_WITH_EVENT rows kept flagged for desk review
  const partnerFlagged = allEntryRows.filter(
    (e) =>
      e.entryStatus === "ACTIVE" &&
      (e.eligibilityWarnings ?? []).some((w) => w.code === "PARTNER_ONLY_FLAG_WITH_EVENT"),
  );
  console.log(`=== FLAGGED PARTNER_ONLY_FLAG_WITH_EVENT ROWS (${partnerFlagged.length}) ===`);
  for (const f of partnerFlagged) {
    console.log(
      `  - [${f.entryCode}] ${f.playerName} (${f.clubName ?? "Independent"}) -> ${catById.get(f.categoryId)?.name}`,
    );
  }

  // Group active entries by category
  const activeByCatId = new Map<string, typeof allEntryRows>();
  for (const e of allEntryRows) {
    if (e.entryStatus !== "ACTIVE") continue;
    if (!activeByCatId.has(e.categoryId)) activeByCatId.set(e.categoryId, []);
    activeByCatId.get(e.categoryId)!.push(e);
  }

  const summaries: CatSummary[] = [];
  let globalTableSeq = 0;

  // Sort categories deterministically by name for clean table
  const activeCats = catRows
    .filter((c) => (activeByCatId.get(c.id)?.length ?? 0) > 0)
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const cat of activeCats) {
    const catEntries = activeByCatId.get(cat.id)!;
    const prefix = makePrefix(cat.name);

    // Keep Men's Open Singles untouched (already generated & verified in Supabase!)
    if (cat.name === "Men's Open Singles") {
      const existingMsMatches = await db
        .select({ status: matches.status })
        .from(matches)
        .where(and(eq(matches.tournamentId, t.id), eq(matches.categoryId, cat.id)));
      const existingMsGroups = await db
        .select({ id: groups.id })
        .from(groups)
        .where(and(eq(groups.tournamentId, t.id), eq(groups.categoryId, cat.id)));
      const dsCount = existingMsMatches.filter((m) => m.status === "DIRECT_SEED").length;
      const rrCount = existingMsMatches.filter(
        (m) => m.status !== "DIRECT_SEED" && m.status !== "BYE",
      ).length;
      summaries.push({
        category: cat.name,
        entries: catEntries.length,
        stage: "STAGE_1_GROUP (kept)",
        structure: `${existingMsGroups.length} groups (size 4)`,
        directSeeds: dsCount,
        playableMatches: rrCount,
        byes: 0,
        collisions: 2,
      });
      continue;
    }

    // Idempotent cleanup for this category before regenerating
    const oldGroups = await db
      .select({ id: groups.id })
      .from(groups)
      .where(and(eq(groups.tournamentId, t.id), eq(groups.categoryId, cat.id)));
    if (oldGroups.length > 0) {
      await db.delete(groups).where(inArray(groups.id, oldGroups.map((g) => g.id)));
    }
    const oldDraws = await db
      .select({ id: draws.id })
      .from(draws)
      .where(and(eq(draws.tournamentId, t.id), eq(draws.categoryId, cat.id)));
    if (oldDraws.length > 0) {
      await db.delete(draws).where(inArray(draws.id, oldDraws.map((d) => d.id)));
    }
    await db
      .delete(matches)
      .where(and(eq(matches.tournamentId, t.id), eq(matches.categoryId, cat.id)));

    const entryUuidByCode = new Map(catEntries.map((r) => [r.entryCode, r.entryUuid]));
    const participants: SeedableParticipant[] = catEntries.map((r, idx) => ({
      id: r.entryCode,
      name:
        cat.eventKind === "DOUBLES" && r.partnerRawName
          ? `${r.playerName} / ${r.partnerRawName}`
          : r.playerName,
      clubCanonical: r.clubName ?? "Independent",
      clubIsIndependent: Boolean(r.clubIsInd),
      seed: r.seed,
      srNo: idx + 1,
    }));

    const directTarget = cat.directKoSeedsOverride ?? t.directKoSeeds; // 8 default, 16 MS
    const partition = partitionDirectKoSeeds(participants, directTarget);

    if (!partition.useDirectKoFallback) {
      // Stage 1 Groups + Direct Seed bypass markers
      const grpBuckets = distributeIntoGroups(partition.groupPool, {
        groupSize: cat.groupSizeOverride ?? t.defaultGroupSize,
        snakeSeeding: t.snakeSeeding,
        separateSameUnit: t.separateSameUnitInGroups,
      });

      if (partition.directSeeds.length > 0) {
        await db.insert(matches).values(
          partition.directSeeds.map((ds, idx) => ({
            tournamentId: t.id,
            categoryId: cat.id,
            matchCode: `${prefix}-DS-${idx + 1}-S${ds.seed}`,
            matchKind: "INDIVIDUAL" as const,
            stage: "STAGE_2_KO" as const,
            roundNum: 0,
            roundLabel: `Direct Seed #${ds.seed}`,
            p1EntryId: entryUuidByCode.get(ds.id)!,
            p1LabelOverride: ds.name,
            p2LabelOverride: "BYE -> Stage 2 KO",
            status: "DIRECT_SEED" as const,
            version: 1,
          })),
        );
      }

      let catMatches = 0;
      let totalCollisions = 0;
      for (const grp of grpBuckets) {
        totalCollisions += grp.sameClubCollisions;
        const [grpRow] = await db
          .insert(groups)
          .values({
            tournamentId: t.id,
            categoryId: cat.id,
            stage: "STAGE_1_GROUP",
            groupNum: grp.groupNum,
            groupLetter: grp.groupLetter,
            targetSize: cat.groupSizeOverride ?? t.defaultGroupSize,
            qualifiersCount: cat.qualifiersPerGroupOverride ?? t.defaultQualifiersPerGroup,
            status: "OPEN",
          })
          .returning({ id: groups.id });

        await db.insert(groupMembers).values(
          grp.players.map((p, idx) => ({
            groupId: grpRow!.id,
            entryId: entryUuidByCode.get(p.id)!,
            seedInGroup: idx + 1,
            drawOrder: idx + 1,
          })),
        );

        const pairings = generateRoundRobinPairings(grp.players);
        if (pairings.length > 0) {
          await db.insert(matches).values(
            pairings.map(([p1, p2], mIdx) => {
              catMatches++;
              globalTableSeq++;
              return {
                tournamentId: t.id,
                categoryId: cat.id,
                matchCode: `${prefix}-G${grp.groupNum}-M${mIdx + 1}`,
                matchKind: "INDIVIDUAL" as const,
                stage: "STAGE_1_GROUP" as const,
                groupId: grpRow!.id,
                roundNum: 1,
                roundLabel: `Group ${grp.groupNum} (${grp.groupLetter})`,
                matchInRound: mIdx + 1,
                drawRef: `${prefix}:G${grp.groupNum}:M${mIdx + 1}`,
                p1EntryId: entryUuidByCode.get(p1.id)!,
                p2EntryId: entryUuidByCode.get(p2.id)!,
                tableNo: ((globalTableSeq - 1) % t.tablesCount) + 1,
                status: "QUEUED" as const,
                version: 1,
              };
            }),
          );
        }
      }

      const sizes = grpBuckets.map((g) => g.players.length);
      const sizeStr =
        Math.min(...sizes) === Math.max(...sizes)
          ? `size ${sizes[0]}`
          : `sizes ${Math.min(...sizes)}-${Math.max(...sizes)}`;
      summaries.push({
        category: cat.name,
        entries: catEntries.length,
        stage: "GROUPS_TO_KO",
        structure: `${grpBuckets.length} groups (${sizeStr})`,
        directSeeds: partition.directSeeds.length,
        playableMatches: catMatches,
        byes: 0,
        collisions: totalCollisions,
      });
    } else {
      // Direct KO Bracket (entries < 2 * directSeeds or groupPool < 2)
      const drawSize = nextPow2(Math.max(2, participants.length));
      const slots = placeDirectKoSeeds(participants, drawSize);
      const bracketNodes = buildKnockoutBracket(slots, {
        category: cat.name,
        catPrefix: prefix,
        stage: "DIRECT_KO",
        playThirdPlace: cat.playThirdPlace,
      });

      const [drawRow] = await db
        .insert(draws)
        .values({
          tournamentId: t.id,
          categoryId: cat.id,
          stage: "DIRECT_KO",
          drawSize,
          roundsCount: Math.log2(drawSize),
          hasThirdPlaceMatch: cat.playThirdPlace,
          directKoSeedCount: 0,
          status: "PUBLISHED",
        })
        .returning({ id: draws.id });

      await db.insert(drawSlots).values(
        slots.map((s) => ({
          drawId: drawRow!.id,
          slotIndex: s.slotIndex,
          entryId: s.participant ? entryUuidByCode.get(s.participant.id)! : null,
          slotType: s.participant ? ("ENTRY" as const) : ("BYE" as const),
          isLocked: true,
        })),
      );

      // Pass 1: Insert all match nodes without self-referencing nextMatchId FKs
      const inserted = await db
        .insert(matches)
        .values(
          bracketNodes.map((n) => {
            const isPlayable = n.status !== "BYE";
            if (isPlayable) globalTableSeq++;
            return {
              tournamentId: t.id,
              categoryId: cat.id,
              matchCode: n.matchId,
              matchKind: "INDIVIDUAL" as const,
              stage: n.stage,
              drawId: drawRow!.id,
              roundNum: n.roundNum,
              roundLabel: n.roundLabel,
              matchInRound: n.matchInRound,
              drawRef: n.drawRef,
              p1EntryId: n.p1 ? entryUuidByCode.get(n.p1.id)! : null,
              p2EntryId: n.p2 ? entryUuidByCode.get(n.p2.id)! : null,
              p1LabelOverride: n.p1 ? n.p1.name : n.roundNum === 1 ? "BYE" : "TBD",
              p2LabelOverride: n.p2 ? n.p2.name : n.roundNum === 1 ? "BYE" : "TBD",
              winnerEntryId: n.winner ? entryUuidByCode.get(n.winner.id)! : null,
              winnerSide: n.winnerSide,
              tableNo: isPlayable && n.status === "QUEUED" ? ((globalTableSeq - 1) % t.tablesCount) + 1 : null,
              status: n.status,
              version: 1,
            };
          }),
        )
        .returning({ id: matches.id, matchCode: matches.matchCode });

      // Pass 2: Wire real UUID next_match_id / next_side links
      const uuidByCode = new Map(inserted.map((r) => [r.matchCode, r.id]));
      for (const n of bracketNodes) {
        if (!n.nextMatchId && !n.loserNextMatchId) continue;
        await db
          .update(matches)
          .set({
            nextMatchId: n.nextMatchId ? (uuidByCode.get(n.nextMatchId) ?? null) : null,
            nextSide: n.nextSide,
            loserNextMatchId: n.loserNextMatchId
              ? (uuidByCode.get(n.loserNextMatchId) ?? null)
              : null,
            loserNextSide: n.loserNextSide,
          })
          .where(eq(matches.id, uuidByCode.get(n.matchId)!));
      }

      const byes = bracketNodes.filter((n) => n.status === "BYE").length;
      const playable = bracketNodes.length - byes;
      summaries.push({
        category: cat.name,
        entries: catEntries.length,
        stage: "DIRECT_KO",
        structure: `Draw of ${drawSize}`,
        directSeeds: 0,
        playableMatches: playable,
        byes,
        collisions: 0,
      });
    }
  }

  // Record audit log entry
  await db
    .insert(scoreAuditLogs)
    .values({
      tournamentId: t.id,
      clientMutationId: "all-remaining-cats-gen-v1",
      action: "MANUAL_ADVANCE",
      beforeState: null,
      afterState: {
        categoriesProcessed: summaries.length,
        partnerOnlyFlaggedCount: partnerFlagged.length,
        totalPlayableMatches: summaries.reduce((s, c) => s + c.playableMatches, 0),
        totalDirectSeeds: summaries.reduce((s, c) => s + c.directSeeds, 0),
      },
      reason: "Generated Stage 1 groups & Direct KO brackets for all remaining active categories",
    })
    .onConflictDoNothing();

  console.log("\n=== SUMMARY OF ALL 20 ACTIVE CATEGORIES ===");
  for (const s of summaries) {
    console.log(
      `${s.category.padEnd(28)} | E=${String(s.entries).padStart(2)} | ${s.stage.padEnd(20)} | ${s.structure.padEnd(22)} | DS=${String(s.directSeeds).padStart(2)} | Matches=${String(s.playableMatches).padStart(2)} | BYEs=${String(s.byes).padStart(2)} | Coll=${s.collisions}`,
    );
  }

  console.log("\n=== LIVE selectDashboardKPIsFromDb(db, 'bdttc-2026') ===");
  const kpis = await selectDashboardKPIsFromDb(db, SLUG);
  console.log(JSON.stringify(kpis, null, 2));

  // Export sample printable 2-per-A4 Score Sheets PDF for Men's Open Singles G1-G2
  console.log("\n=== EXPORTING SAMPLE 2-PER-A4 PDF (MS G1-G2) ===");
  const liveData = await selectMatchesAndTiesFromDb(db, SLUG);
  const g1g2Matches = liveData.matches
    .filter(
      (m) =>
        m.categoryName === "Men's Open Singles" &&
        (m.id.startsWith("MENS-G1-") || m.id.startsWith("MENS-G2-")),
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const pdfBytes = await generateScoreSheetsPdf(
    t.name,
    "GROUPS_TO_KO",
    g1g2Matches,
    [],
  );
  const outDir = path.resolve(import.meta.dirname, "../../exports");
  mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "ms-g1-g2-scoresheets-2perA4.pdf");
  writeFileSync(outPath, pdfBytes);

  const parsedPdf = await PDFDocument.load(pdfBytes);
  console.log(
    JSON.stringify(
      {
        outputPath: outPath,
        matchesIncluded: g1g2Matches.length,
        pages: parsedPdf.getPageCount(),
        bytes: pdfBytes.length,
        matchIds: g1g2Matches.map((m) => m.id),
      },
      null,
      2,
    ),
  );

  process.exit(0);
}

main().catch((err) => {
  console.error("Generation failed:", err);
  process.exit(1);
});
