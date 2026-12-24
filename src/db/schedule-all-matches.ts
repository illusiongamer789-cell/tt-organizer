import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  groups,
  matches,
  players,
  scoreAuditLogs,
  tournaments,
} from "./schema";
import { selectDashboardKPIsFromDb, selectMatchesAndTiesFromDb } from "./repository";
import { nextPow2, placeDirectKoSeeds } from "../engine/seeding";
import { buildKnockoutBracket } from "../engine/bracket";
import type { SeedableParticipant } from "../engine/types";
import { previewRankingImport } from "../importers/ranking-importer";
import { normalizeName } from "../importers/normalize";
import { generateScoreSheetsPdf } from "../lib/exporters/pdf-generator";

const SLUG = "bdttc-2026";
const RANKING_XLSX = "/home/antigravity/upload/Ranking 2026-27 TTAB.xlsx";
const TABLES = 6;
const MATCH_MINS = 25;
const SESSION_START_HOUR = 9; // 09:00 IST
const SESSION_END_HOUR = 20; // 20:00 IST (all matches must finish by 20:00)
const WAVES_PER_DAY = Math.floor(
  ((SESSION_END_HOUR - SESSION_START_HOUR) * 60) / MATCH_MINS,
); // 26 waves/day: 09:00..19:25 start (finishes 19:50 IST)
const START_DATE_IST = "2026-09-11T09:00:00+05:30"; // BDTTC-26 Day 1, 09:00 IST

function getWaveStartTime(startMs: number, waveIdx: number): Date {
  const dayOffset = Math.floor(waveIdx / WAVES_PER_DAY);
  const waveInDay = waveIdx % WAVES_PER_DAY;
  return new Date(
    startMs + dayOffset * 86_400_000 + waveInDay * MATCH_MINS * 60_000,
  );
}

function getISTHourMinute(dt: Date): { day: string; mins: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(dt);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    day: `${g("day")} ${g("month")}`,
    mins: Number(g("hour")) * 60 + Number(g("minute")),
  };
}

function formatIST(dt: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(dt);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${g("day")} ${g("month")} ${g("hour")}:${g("minute")}`;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not set.");
  const db = createDb(url);

  const [t] = await db.select().from(tournaments).where(eq(tournaments.slug, SLUG)).limit(1);
  if (!t) throw new Error(`Tournament ${SLUG} not found.`);

  // -------------------------------------------------------------------------
  // 1) Confirm Men's Doubles has NO doubles ranking section & switch to DIRECT_KO
  // -------------------------------------------------------------------------
  const rp = previewRankingImport(readFileSync(RANKING_XLSX));
  const doublesSections = rp.sectionsDetected.filter((s) =>
    /doubles/i.test(s.header) || /doubles/i.test(s.categoryName),
  );
  console.log("=== 1. DOUBLES RANKING CHECK ===");
  console.log("Ranking sections containing 'doubles':", doublesSections.length, doublesSections);

  const [mdCat] = await db
    .select()
    .from(categories)
    .where(and(eq(categories.tournamentId, t.id), eq(categories.name, "Men's Doubles")))
    .limit(1);
  if (!mdCat) throw new Error("Men's Doubles category not found");

  const existingMdDraw = await db
    .select({ id: draws.id, drawSize: draws.drawSize, stage: draws.stage })
    .from(draws)
    .where(and(eq(draws.tournamentId, t.id), eq(draws.categoryId, mdCat.id)));

  if (existingMdDraw.some((d) => d.stage === "DIRECT_KO" && d.drawSize === 32)) {
    console.log("Men's Doubles already switched to DIRECT_KO (Draw of 32). Keeping existing bracket.");
  } else if (doublesSections.length === 0) {
    console.log("Confirmed: ZERO doubles ranking sections in Ranking 2026-27 TTAB.xlsx -> switching Men's Doubles to DIRECT_KO.");

    // Delete old MD groups & matches idempotently
    const oldMdGroups = await db
      .select({ id: groups.id })
      .from(groups)
      .where(and(eq(groups.tournamentId, t.id), eq(groups.categoryId, mdCat.id)));
    if (oldMdGroups.length > 0) {
      await db.delete(groups).where(inArray(groups.id, oldMdGroups.map((g) => g.id)));
    }
    const oldMdDraws = await db
      .select({ id: draws.id })
      .from(draws)
      .where(and(eq(draws.tournamentId, t.id), eq(draws.categoryId, mdCat.id)));
    if (oldMdDraws.length > 0) {
      await db.delete(draws).where(inArray(draws.id, oldMdDraws.map((d) => d.id)));
    }
    await db
      .delete(matches)
      .where(and(eq(matches.tournamentId, t.id), eq(matches.categoryId, mdCat.id)));

    const mdEntries = await db
      .select({
        entryUuid: entries.id,
        entryCode: entries.entryCode,
        seed: entries.seed,
        entryStatus: entries.entryStatus,
        playerName: players.fullName,
        partnerRawName: entries.partnerRawName,
        clubName: clubs.canonicalName,
        clubIsInd: clubs.isIndependent,
      })
      .from(entries)
      .innerJoin(players, eq(entries.playerId, players.id))
      .leftJoin(clubs, eq(entries.clubId, clubs.id))
      .where(and(eq(entries.tournamentId, t.id), eq(entries.categoryId, mdCat.id)));

    const mdActive = mdEntries.filter((e) => e.entryStatus === "ACTIVE");
    const entryUuidByCode = new Map(mdActive.map((r) => [r.entryCode, r.entryUuid]));
    const participants: SeedableParticipant[] = mdActive.map((r, idx) => ({
      id: r.entryCode,
      name: r.partnerRawName ? `${r.playerName} / ${r.partnerRawName}` : r.playerName,
      clubCanonical: r.clubName ?? "Independent",
      clubIsIndependent: Boolean(r.clubIsInd),
      seed: r.seed,
      srNo: idx + 1,
    }));

    const drawSize = nextPow2(Math.max(2, participants.length)); // 32
    const slots = placeDirectKoSeeds(participants, drawSize);
    const bracketNodes = buildKnockoutBracket(slots, {
      category: "Men's Doubles",
      catPrefix: "MD",
      stage: "DIRECT_KO",
      playThirdPlace: mdCat.playThirdPlace,
    });

    const [drawRow] = await db
      .insert(draws)
      .values({
        tournamentId: t.id,
        categoryId: mdCat.id,
        stage: "DIRECT_KO",
        drawSize,
        roundsCount: Math.log2(drawSize),
        hasThirdPlaceMatch: mdCat.playThirdPlace,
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

    const inserted = await db
      .insert(matches)
      .values(
        bracketNodes.map((n) => ({
          tournamentId: t.id,
          categoryId: mdCat.id,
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
          status: n.status,
          version: 1,
        })),
      )
      .returning({ id: matches.id, matchCode: matches.matchCode });

    const uuidByCode = new Map(inserted.map((r) => [r.matchCode, r.id]));
    for (const n of bracketNodes) {
      if (!n.nextMatchId) continue;
      await db
        .update(matches)
        .set({
          nextMatchId: uuidByCode.get(n.nextMatchId) ?? null,
          nextSide: n.nextSide,
        })
        .where(eq(matches.id, uuidByCode.get(n.matchId)!));
    }

    const byes = bracketNodes.filter((n) => n.status === "BYE").length;
    const playable = bracketNodes.length - byes;
    console.log(
      `Men's Doubles rebuilt: ${mdActive.length} pairs -> Draw of ${drawSize}, ${playable} playable matches, ${byes} BYEs.`,
    );
  }

  // -------------------------------------------------------------------------
  // 2) Conflict-aware wave/table scheduler across ALL playable matches
  // -------------------------------------------------------------------------
  console.log("\n=== 2. CONFLICT-AWARE WAVE/TABLE SCHEDULING ===");
  const [catRows, entryRows, playerRows, allMatches] = await Promise.all([
    db.select().from(categories).where(eq(categories.tournamentId, t.id)),
    db.select().from(entries).where(eq(entries.tournamentId, t.id)),
    db.select().from(players),
    db.select().from(matches).where(eq(matches.tournamentId, t.id)),
  ]);

  const catById = new Map(catRows.map((c) => [c.id, c]));
  const entryById = new Map(entryRows.map((e) => [e.id, e]));
  const playerById = new Map(playerRows.map((p) => [p.id, p]));

  // Build conflict participant keys for each match (actual player UUIDs + partner normalized names for Doubles!)
  const getMatchParticipantKeys = (m: (typeof allMatches)[number]): string[] => {
    const keys = new Set<string>();
    for (const eUuid of [m.p1EntryId, m.p2EntryId]) {
      if (!eUuid) continue;
      const en = entryById.get(eUuid);
      if (!en) continue;
      keys.add(`player:${en.playerId}`);
      if (en.partnerPlayerId) {
        keys.add(`player:${en.partnerPlayerId}`);
      } else if (en.partnerRawName) {
        // Resolve partner if present in players table, else normalized name
        const pNorm = normalizeName(en.partnerRawName);
        if (pNorm) keys.add(`name:${pNorm}`);
      }
    }
    return [...keys];
  };

  // Clear table/time/wave on DIRECT_SEED and BYE rows
  const playableMatches = allMatches.filter(
    (m) => m.status !== "DIRECT_SEED" && m.status !== "BYE" && m.status !== "CANCELLED",
  );
  const byId = new Map(allMatches.map((m) => [m.id, m]));

  // Track prerequisite feeder match IDs for KO rounds so R2+ waits for feeder waves!
  const feedersByMatchId = new Map<string, string[]>();
  for (const m of allMatches) {
    if (m.nextMatchId && m.status !== "BYE") {
      if (!feedersByMatchId.has(m.nextMatchId)) feedersByMatchId.set(m.nextMatchId, []);
      feedersByMatchId.get(m.nextMatchId)!.push(m.id);
    }
  }

  // Sort pool deterministically: Stage 1 Groups first (by category & round/match), then KO by roundNum ascending
  const remaining = playableMatches.slice().sort((a, b) => {
    const sA = a.stage === "STAGE_1_GROUP" ? 0 : 1;
    const sB = b.stage === "STAGE_1_GROUP" ? 0 : 1;
    if (sA !== sB) return sA - sB;
    if (a.roundNum !== b.roundNum) return a.roundNum - b.roundNum;
    const cA = catById.get(a.categoryId)?.name ?? "";
    const cB = catById.get(b.categoryId)?.name ?? "";
    // Prioritize Men's Open Singles G1-G2 near start so PDF shows morning slots cleanly
    if (cA === "Men's Open Singles" && cB !== "Men's Open Singles") return -1;
    if (cB === "Men's Open Singles" && cA !== "Men's Open Singles") return 1;
    return cA.localeCompare(cB) || a.matchCode.localeCompare(b.matchCode);
  });

  const startMs = new Date(START_DATE_IST).getTime();
  const scheduledWaveById = new Map<string, number>();
  const updates: Array<{
    id: string;
    matchCode: string;
    tableNo: number;
    waveNum: number;
    scheduledTime: Date;
    conflictFlags: string[];
  }> = [];

  let waveIdx = 0; // 0-based (waveNum = waveIdx + 1)
  let overlapWarnings = 0;
  const overlapDetails: string[] = [];

  // Track exact player busy keys across waves to detect any impossible overlap
  while (remaining.length > 0) {
    const busyKeys = new Set<string>();
    const waveScheduled: string[] = [];
    let tableUsed = 0;
    const scheduledTime = getWaveStartTime(startMs, waveIdx);

    // Pass 1: Strict conflict-free & dependency-ready matches
    let i = 0;
    while (i < remaining.length && tableUsed < TABLES) {
      const m = remaining[i]!;
      const feeders = feedersByMatchId.get(m.id) ?? [];
      const feedersReady = feeders.every((fid) => {
        const fw = scheduledWaveById.get(fid);
        return fw !== undefined && fw < waveIdx + 1;
      });
      if (!feedersReady) {
        i++;
        continue;
      }

      const pKeys = getMatchParticipantKeys(m);
      const hasConflict = pKeys.some((k) => busyKeys.has(k));
      if (hasConflict) {
        i++;
        continue;
      }

      tableUsed++;
      for (const k of pKeys) busyKeys.add(k);
      scheduledWaveById.set(m.id, waveIdx + 1);
      waveScheduled.push(m.matchCode);
      updates.push({
        id: m.id,
        matchCode: m.matchCode,
        tableNo: tableUsed,
        waveNum: waveIdx + 1,
        scheduledTime,
        conflictFlags: [],
      });
      remaining.splice(i, 1);
    }

    // Safety valve if zero matches could be placed (only happens on circular/unresolved graph)
    if (tableUsed === 0) {
      const forced = remaining.shift()!;
      tableUsed++;
      const pKeys = getMatchParticipantKeys(forced);
      const overlap = pKeys.filter((k) => busyKeys.has(k));
      if (overlap.length > 0) {
        overlapWarnings++;
        overlapDetails.push(`${forced.matchCode} (wave ${waveIdx + 1}): ${overlap.join(", ")}`);
      }
      scheduledWaveById.set(forced.id, waveIdx + 1);
      updates.push({
        id: forced.id,
        matchCode: forced.matchCode,
        tableNo: tableUsed,
        waveNum: waveIdx + 1,
        scheduledTime,
        conflictFlags: overlap.length ? ["PLAYER_OVERLAP"] : ["FORCED_SCHEDULE"],
      });
    }

    waveIdx++;
    if (waveIdx > 500) throw new Error("Scheduler safety limit exceeded.");
  }

  // Persist schedule updates in batched bulk SQL UPDATE ... FROM (VALUES ...) — ~4 fast round-trips instead of 355!
  console.log(`Computed ${updates.length} match slots across ${waveIdx} waves. Writing to Supabase...`);
  const { default: postgres } = await import("postgres");
  const rawSql = postgres(url, { prepare: false, max: 1 });
  try {
    for (let i = 0; i < updates.length; i += 100) {
      const chunk = updates.slice(i, i + 100);
      const valuesSql = chunk
        .map((u) => {
          const flagsJson = JSON.stringify(u.conflictFlags).replace(/'/g, "''");
          return `('${u.id}'::uuid, ${u.tableNo}::int, ${u.waveNum}::int, '${u.scheduledTime.toISOString()}'::timestamptz, '${flagsJson}'::jsonb)`;
        })
        .join(", ");
      await rawSql.unsafe(
        `UPDATE public.matches AS m
         SET table_no = v.table_no,
             wave_num = v.wave_num,
             scheduled_time = v.scheduled_time,
             conflict_flags = v.conflict_flags,
             updated_at = NOW()
         FROM (VALUES ${valuesSql}) AS v(id, table_no, wave_num, scheduled_time, conflict_flags)
         WHERE m.id = v.id;`,
      );
    }
  } finally {
    await rawSql.end();
  }

  // Double-check actual DB-level overlap across ALL waves
  const waveBusyAudit = new Map<number, Set<string>>();
  const realOverlaps: string[] = [];
  for (const u of updates) {
    const m = byId.get(u.id)!;
    const pKeys = getMatchParticipantKeys(m);
    if (!waveBusyAudit.has(u.waveNum)) waveBusyAudit.set(u.waveNum, new Set());
    const seen = waveBusyAudit.get(u.waveNum)!;
    for (const k of pKeys) {
      if (seen.has(k)) {
        const readable = k.startsWith("player:")
          ? (playerById.get(k.slice(7))?.fullName ?? k)
          : k.slice(5);
        realOverlaps.push(`Wave ${u.waveNum}: ${readable} double-booked (${u.matchCode})`);
      }
      seen.add(k);
    }
  }

  // Verify every scheduled match fits strictly within 09:00-20:00 IST
  const dayStats = new Map<
    string,
    { waves: Set<number>; matches: number; firstStart: Date; lastStart: Date }
  >();
  const windowViolations: string[] = [];
  for (const u of updates) {
    const hm = getISTHourMinute(u.scheduledTime);
    if (hm.mins < SESSION_START_HOUR * 60 || hm.mins + MATCH_MINS > SESSION_END_HOUR * 60) {
      windowViolations.push(`${u.matchCode} at ${formatIST(u.scheduledTime)} IST`);
    }
    const existing = dayStats.get(hm.day);
    if (!existing) {
      dayStats.set(hm.day, {
        waves: new Set([u.waveNum]),
        matches: 1,
        firstStart: u.scheduledTime,
        lastStart: u.scheduledTime,
      });
    } else {
      existing.waves.add(u.waveNum);
      existing.matches++;
      if (u.scheduledTime < existing.firstStart) existing.firstStart = u.scheduledTime;
      if (u.scheduledTime > existing.lastStart) existing.lastStart = u.scheduledTime;
    }
  }
  const perDaySummary = [...dayStats.entries()].map(([day, st]) => ({
    day,
    waves: st.waves.size,
    matches: st.matches,
    firstStartIST: formatIST(st.firstStart),
    lastStartIST: formatIST(st.lastStart),
    lastFinishIST: formatIST(new Date(st.lastStart.getTime() + MATCH_MINS * 60_000)),
  }));

  // Record fresh audit log for windowed schedule
  await db
    .insert(scoreAuditLogs)
    .values({
      tournamentId: t.id,
      clientMutationId: "schedule-all-matches-v2-windowed",
      action: "MANUAL_ADVANCE",
      beforeState: null,
      afterState: {
        tables: TABLES,
        matchMins: MATCH_MINS,
        sessionWindowIST: "09:00-20:00",
        wavesPerDay: WAVES_PER_DAY,
        startIst: START_DATE_IST,
        matchesScheduled: updates.length,
        totalWaves: waveIdx,
        daysUsed: perDaySummary.length,
        overlapCount: realOverlaps.length,
        windowViolations: windowViolations.length,
      },
      reason: "Re-scheduled all matches with daily 09:00-20:00 IST session window",
    })
    .onConflictDoNothing();

  const lastTime = getWaveStartTime(startMs, waveIdx - 1);
  console.log(
    JSON.stringify(
      {
        matchesScheduled: updates.length,
        totalWaves: waveIdx,
        wavesPerDay: WAVES_PER_DAY,
        tablesPerWave: TABLES,
        matchMins: MATCH_MINS,
        sessionWindowIST: "09:00-20:00",
        firstSlotIST: formatIST(new Date(startMs)),
        lastSlotStartIST: formatIST(lastTime),
        lastSlotFinishIST: formatIST(new Date(lastTime.getTime() + MATCH_MINS * 60_000)),
        windowViolations: windowViolations.length,
        forcedFallbacks: overlapWarnings,
        concurrentPlayerOverlaps: realOverlaps.length,
        overlapDetails: realOverlaps.slice(0, 10),
        perDaySummary,
      },
      null,
      2,
    ),
  );

  // Show MS G1-G2 schedule
  console.log("\n=== SCHEDULED MEN'S OPEN SINGLES (G1 & G2) ===");
  const msG12 = updates
    .filter((u) => u.matchCode.startsWith("MENS-G1-") || u.matchCode.startsWith("MENS-G2-"))
    .sort((a, b) => a.matchCode.localeCompare(b.matchCode));
  for (const u of msG12) {
    console.log(
      `  ${u.matchCode.padEnd(11)} | Wave ${String(u.waveNum).padStart(2)} | Table ${u.tableNo} | ${formatIST(u.scheduledTime)} IST`,
    );
  }

  // -------------------------------------------------------------------------
  // 3) Re-export MS G1-G2 PDF + Full 2-per-A4 Print Packet PDF
  // -------------------------------------------------------------------------
  const liveData = await selectMatchesAndTiesFromDb(db, SLUG);
  const outDir = path.resolve(import.meta.dirname, "../../exports");
  mkdirSync(outDir, { recursive: true });

  const g1g2Matches = liveData.matches
    .filter(
      (m) =>
        m.categoryName === "Men's Open Singles" &&
        (m.id.startsWith("MENS-G1-") || m.id.startsWith("MENS-G2-")),
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const g1g2PdfBytes = await generateScoreSheetsPdf(t.name, "GROUPS_TO_KO", g1g2Matches, []);
  const g1g2Path = path.join(outDir, "ms-g1-g2-scoresheets-2perA4.pdf");
  writeFileSync(g1g2Path, g1g2PdfBytes);
  const g1g2Doc = await PDFDocument.load(g1g2PdfBytes);

  // Full print packet sorted chronologically by scheduledTime -> tableNo -> matchCode
  const allScheduled = liveData.matches
    .filter((m) => m.status !== "DIRECT_SEED" && m.status !== "BYE")
    .sort((a, b) => {
      const tA = a.scheduledTime ? new Date(a.scheduledTime).getTime() : Number.MAX_SAFE_INTEGER;
      const tB = b.scheduledTime ? new Date(b.scheduledTime).getTime() : Number.MAX_SAFE_INTEGER;
      if (tA !== tB) return tA - tB;
      if ((a.tableNo ?? 99) !== (b.tableNo ?? 99)) return (a.tableNo ?? 99) - (b.tableNo ?? 99);
      return a.id.localeCompare(b.id);
    });

  const fullPdfBytes = await generateScoreSheetsPdf(t.name, "GROUPS_TO_KO", allScheduled, []);
  const fullPath = path.join(outDir, "bdttc-2026-full-scoresheets-2perA4.pdf");
  writeFileSync(fullPath, fullPdfBytes);
  const fullDoc = await PDFDocument.load(fullPdfBytes);

  console.log("\n=== 3. EXPORTED 2-PER-A4 PDFs ===");
  console.log(
    JSON.stringify(
      {
        sampleG1G2: {
          outputPath: g1g2Path,
          matchesIncluded: g1g2Matches.length,
          pages: g1g2Doc.getPageCount(),
          bytes: g1g2PdfBytes.length,
        },
        fullPrintPacket: {
          outputPath: fullPath,
          matchesIncluded: allScheduled.length,
          pages: fullDoc.getPageCount(),
          bytes: fullPdfBytes.length,
        },
      },
      null,
      2,
    ),
  );

  console.log("\n=== 4. LIVE selectDashboardKPIsFromDb(db, 'bdttc-2026') ===");
  const kpis = await selectDashboardKPIsFromDb(db, SLUG);
  console.log(JSON.stringify(kpis, null, 2));

  process.exit(0);
}

main().catch((err) => {
  console.error("Scheduler failed:", err);
  process.exit(1);
});
