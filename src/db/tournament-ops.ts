import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./index";
import {
  categories,
  clubAliases,
  clubs,
  draws,
  drawSlots,
  entries,
  groupMembers,
  groups,
  matches,
  paymentTransactions,
  players,
  pressResults,
  rubbers,
  scoreAuditLogs,
  teamRosterPlayers,
  teamRosters,
  tieLineups,
  tournaments,
} from "./schema";
import { ensureTournamentInDb } from "./repository";
import { DEFAULT_CATEGORIES } from "@/config/categories";
import {
  buildDirectTeamKO,
  buildKnockoutBracket,
  computeGroupStandings,
  computeStage2DrawSize,
  computeTeamGroupStandings,
  distributeIntoGroups,
  generateRoundRobinPairings,
  generateTeamStage1Groups,
  lockTieLineups,
  nextPow2,
  parseMatchScore,
  partitionDirectKoSeeds,
  placeDirectKoSeeds,
  placeStage2Qualifiers,
  promoteTeamGroupsToKO,
  repairBracketLinks,
  scoreTeamRubber,
  submitTieLineup,
  substituteReservePlayer,
  type BracketMatchNode,
  type GroupBucket,
  type SeedableParticipant,
  type Stage2Qualifier,
  type TeamLineupState,
  type TeamRosterEntry,
  type TeamRubberState,
  type TeamTieState,
} from "@/engine";
import { normalizeClubKey, normalizeName } from "@/importers/normalize";
import type { UserRole } from "@/lib/auth";
import { ConflictError } from "@/lib/tournament-store";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function httpError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

function prefixOf(categoryName: string): string {
  return categoryName.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase() || "CAT";
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function resolveCategoryInDb(db: Database, tournamentId: string, categoryRef: string) {
  const ref = categoryRef.trim();
  const rows = await db
    .select()
    .from(categories)
    .where(eq(categories.tournamentId, tournamentId));
  const found =
    rows.find((c) => UUID_RE.test(ref) && c.id === ref) ??
    rows.find((c) => c.code.toLowerCase() === ref.toLowerCase()) ??
    rows.find((c) => c.name.toLowerCase() === ref.toLowerCase()) ??
    rows.find(
      (c) =>
        DEFAULT_CATEGORIES.find(
          (d) =>
            (d.id.toLowerCase() === ref.toLowerCase() || d.code.toLowerCase() === ref.toLowerCase()) &&
            d.name.toLowerCase() === c.name.toLowerCase(),
        ) !== undefined,
    );
  if (!found) {
    throw httpError(`Category "${categoryRef}" not found in tournament.`, 404);
  }
  return found;
}

function roundCountForDraw(drawSize: number): number {
  return Math.max(1, Math.round(Math.log2(Math.max(2, drawSize))));
}

function onlyValidUuids(ids: string[]): string[] {
  return ids.filter((id) => UUID_RE.test(id));
}

// ============================================================================
// 1. Public Registration (Transactional Postgres Persistence)
// ============================================================================

export async function registerPublicPlayerInDb(
  db: Database,
  tournamentSlug: string,
  payload: {
    name: string;
    club: string;
    phone: string;
    email?: string;
    gender: "MALE" | "FEMALE";
    dob: string;
    utr: string;
    categoryIds: string[];
    partnerName?: string;
    partnerPhone?: string;
    referenceDate?: string;
  },
) {
  const name = payload.name.replace(/\s+/g, " ").trim();
  const phone = payload.phone.replace(/\D/g, "");
  const utr = payload.utr.trim();

  if (!name) throw httpError("Player full name is required.", 400);
  if (phone.length < 10) throw httpError("Valid 10-digit WhatsApp/mobile number is required.", 400);
  if (payload.gender !== "MALE" && payload.gender !== "FEMALE") {
    throw httpError("Gender must be MALE or FEMALE.", 400);
  }
  if (!payload.dob || !/^\d{4}-\d{2}-\d{2}$/.test(payload.dob)) {
    throw httpError("Valid Date of Birth (YYYY-MM-DD) is required.", 400);
  }
  if (!utr) throw httpError("UPI UTR / Payment Reference Number is required.", 400);
  if (!Array.isArray(payload.categoryIds) || payload.categoryIds.length === 0) {
    throw httpError("Select at least one category.", 400);
  }

  const refDate = payload.referenceDate ?? new Date().toISOString().slice(0, 10);
  if (payload.dob > refDate) {
    throw httpError(`Date of Birth (${payload.dob}) cannot be in the future.`, 400);
  }

  return db.transaction(async (tx) => {
    const dbTx = tx as unknown as Database;
    const t = await ensureTournamentInDb(dbTx, tournamentSlug);
    const catRows = await tx
      .select()
      .from(categories)
      .where(eq(categories.tournamentId, t.id));

    const resolvedCats = payload.categoryIds.map((rawId) => {
      const cfg = DEFAULT_CATEGORIES.find(
        (c) => c.id === rawId || c.code === rawId || c.name.toLowerCase() === rawId.toLowerCase(),
      );
      const dbCat =
        catRows.find((c) => UUID_RE.test(rawId) && c.id === rawId) ??
        catRows.find((c) => c.code.toLowerCase() === rawId.toLowerCase()) ??
        catRows.find((c) => c.name.toLowerCase() === rawId.toLowerCase()) ??
        (cfg ? catRows.find((c) => c.code === cfg.code || c.name === cfg.name) : undefined);
      if (!dbCat) {
        throw httpError(`Unknown category "${rawId}".`, 400);
      }
      if (dbCat.gender !== "ALL" && dbCat.gender !== "MIXED" && dbCat.gender !== payload.gender) {
        throw httpError(`${dbCat.name} is restricted to ${dbCat.gender} players.`, 400);
      }
      if (dbCat.minDob && payload.dob < dbCat.minDob) {
        throw httpError(
          `Player is over-age for ${dbCat.name} (DOB must be on/after ${dbCat.minDob}).`,
          400,
        );
      }
      if (dbCat.maxDob && payload.dob > dbCat.maxDob) {
        throw httpError(
          `Player is under-age for veteran ${dbCat.name} (DOB must be on/before ${dbCat.maxDob}).`,
          400,
        );
      }
      if (dbCat.eventKind === "DOUBLES" && !payload.partnerName?.trim()) {
        throw httpError(`${dbCat.name} requires a Doubles Partner Name.`, 400);
      }
      return dbCat;
    });

    // Upsert club
    const clubLabel = payload.club.trim() || "Independent";
    const clubNorm = normalizeClubKey(clubLabel) || "independent";
    const isIndependent = clubNorm === "independent";
    await tx
      .insert(clubs)
      .values({
        canonicalName: clubLabel,
        normalizedName: clubNorm,
        unitType: isIndependent ? "INDEPENDENT" : "CLUB",
        isIndependent,
      })
      .onConflictDoNothing({ target: clubs.normalizedName });
    const [clubRow] = await tx
      .select({ id: clubs.id })
      .from(clubs)
      .where(eq(clubs.normalizedName, clubNorm))
      .limit(1);
    if (!clubRow) throw httpError("Failed to persist club record.", 500);
    if (payload.club.trim() && normalizeClubKey(payload.club) !== clubNorm) {
      await tx
        .insert(clubAliases)
        .values({
          clubId: clubRow.id,
          aliasRaw: payload.club.trim(),
          aliasNormalized: normalizeClubKey(payload.club),
          verified: false,
        })
        .onConflictDoNothing({ target: clubAliases.aliasNormalized });
    }

    // Resolve or insert player
    const playerNorm = normalizeName(name);
    const existingPlayers = await tx
      .select({ id: players.id })
      .from(players)
      .where(eq(players.normalizedName, playerNorm))
      .limit(1);
    let playerId = existingPlayers[0]?.id;
    if (!playerId) {
      const [insertedPlayer] = await tx
        .insert(players)
        .values({
          fullName: name,
          normalizedName: playerNorm,
          gender: payload.gender,
          dob: payload.dob,
          phone,
          email: payload.email?.trim() || null,
          clubId: clubRow.id,
        })
        .returning({ id: players.id });
      playerId = insertedPlayer!.id;
    }

    // Check duplicates in selected categories
    const activeEntriesForPlayer = await tx
      .select({ categoryId: entries.categoryId })
      .from(entries)
      .where(
        and(
          eq(entries.tournamentId, t.id),
          eq(entries.playerId, playerId),
          eq(entries.entryStatus, "ACTIVE"),
        ),
      );
    const alreadyCats = new Set(activeEntriesForPlayer.map((e) => e.categoryId));

    const countRows = await tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(entries)
      .where(eq(entries.tournamentId, t.id));
    let nextSeq = Number(countRows[0]?.cnt ?? 0) + 1;
    let totalFeeInr = 0;
    const created: Array<{
      entryCode: string;
      playerName: string;
      categoryName: string;
      feeInr: number;
      paidStatus: string;
    }> = [];

    for (const cat of resolvedCats) {
      if (alreadyCats.has(cat.id)) {
        throw httpError(`${name} is already registered in ${cat.name}.`, 409);
      }
      alreadyCats.add(cat.id);
      const entryCode = `E-${String(nextSeq++).padStart(3, "0")}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
      const [insertedEntry] = await tx
        .insert(entries)
        .values({
          tournamentId: t.id,
          categoryId: cat.id,
          entryCode,
          playerId,
          partnerRawName: cat.eventKind === "DOUBLES" ? (payload.partnerName?.trim() ?? null) : null,
          partnerRawPhone:
            cat.eventKind === "DOUBLES" ? (payload.partnerPhone?.replace(/\D/g, "") ?? null) : null,
          clubId: clubRow.id,
          feeInr: cat.feeInr,
          paidStatus: "PENDING",
          entryStatus: "ACTIVE",
          source: "PUBLIC_FORM",
        })
        .returning({ id: entries.id, entryCode: entries.entryCode });

      await tx.insert(paymentTransactions).values({
        tournamentId: t.id,
        entryId: insertedEntry!.id,
        refType: /^\d{12}$/.test(utr) ? "UPI_UTR" : "OTHER",
        referenceCode: utr,
        amountInr: cat.feeInr,
        verificationStatus: "PENDING",
      });

      totalFeeInr += cat.feeInr;
      created.push({
        entryCode: insertedEntry!.entryCode,
        playerName: name,
        categoryName: cat.name,
        feeInr: cat.feeInr,
        paidStatus: "PENDING",
      });
    }

    const upiUri = t.upiId
      ? `upi://pay?pa=${encodeURIComponent(t.upiId)}&pn=${encodeURIComponent(t.payeeName || t.name)}&am=${totalFeeInr}&cu=INR&tn=${encodeURIComponent(created.map((e) => e.entryCode).join(","))}`
      : "";

    return {
      count: created.length,
      totalFeeInr,
      entries: created,
      upiPaymentUri: upiUri,
    };
  });
}

// ============================================================================
// 2. Group Standings Recomputation Helper
// ============================================================================

export async function recomputeGroupStandingsInDb(
  db: Database,
  tournamentId: string,
  categoryId: string,
  groupId?: string,
) {
  const targetGroups = await db
    .select()
    .from(groups)
    .where(
      groupId
        ? eq(groups.id, groupId)
        : and(eq(groups.tournamentId, tournamentId), eq(groups.categoryId, categoryId)),
    );
  if (targetGroups.length === 0) return;

  const gIds = targetGroups.map((g) => g.id);
  const [memberRows, grpMatchRows] = await Promise.all([
    db.select().from(groupMembers).where(inArray(groupMembers.groupId, gIds)),
    db.select().from(matches).where(inArray(matches.groupId, gIds)),
  ]);

  const now = new Date();
  for (const grp of targetGroups) {
    const members = memberRows
      .filter((m) => m.groupId === grp.id)
      .sort((a, b) => a.drawOrder - b.drawOrder);
    const gMatches = grpMatchRows.filter((m) => m.groupId === grp.id && m.winnerSide !== null);

    if (grp.stage === "TEAM_GROUP") {
      const participants: TeamRosterEntry[] = members
        .filter((m) => m.teamRosterId)
        .map((m, idx) => ({
          id: m.teamRosterId!,
          name: m.teamRosterId!,
          category: "",
          clubCanonical: "",
          seed: m.seedInGroup,
          srNo: idx + 1,
          players: [],
        }));
      const fakeTies: TeamTieState[] = gMatches
        .filter((m) => m.teamAId && m.teamXId && (m.winnerSide === 1 || m.winnerSide === 2))
        .map((m) => ({
          tieId: m.matchCode,
          category: "",
          stage: "TEAM_GROUP",
          format: m.teamFormat ?? "SWAYTHLING_5",
          winThreshold: m.winThreshold ?? 3,
          playAllRubbersInGroups: false,
          teamA: participants.find((p) => p.id === m.teamAId) ?? null,
          teamX: participants.find((p) => p.id === m.teamXId) ?? null,
          lineupA: null,
          lineupX: null,
          rubbers: [],
          rubbersWonA: m.p1Games,
          rubbersWonX: m.p2Games,
          winnerSide: m.winnerSide as 1 | 2,
          winnerTeam: null,
          status: m.status === "WALKOVER" ? "WALKOVER" : "DONE",
          drawRef: m.drawRef ?? "",
          nextMatchId: null,
          nextSide: null,
          loserNextMatchId: null,
          loserNextSide: null,
        }));
      const { standingsByGroup } = computeTeamGroupStandings(
        [{ groupNum: grp.groupNum, groupLetter: grp.groupLetter, players: participants, sameClubCollisions: 0 }],
        fakeTies,
        grp.qualifiersCount,
      );
      const stList = standingsByGroup[0] ?? [];
      for (const st of stList) {
        const mem = members.find((m) => m.teamRosterId === st.participant.id);
        if (!mem) continue;
        await db
          .update(groupMembers)
          .set({
            played: st.played,
            won: st.won,
            lost: st.lost,
            rubbersFor: st.rubbersFor,
            rubbersAgainst: st.rubbersAgainst,
            rubberDiff: st.rubbersFor - st.rubbersAgainst,
            gamesFor: st.gamesFor,
            gamesAgainst: st.gamesAgainst,
            pointsFor: st.pointsFor,
            pointsAgainst: st.pointsAgainst,
            standingsPts: st.standingsPts,
            position: st.position,
            qualTag: st.qualTag,
            recomputedAt: now,
          })
          .where(eq(groupMembers.id, mem.id));
      }
      continue;
    }

    const participants: SeedableParticipant[] = members
      .filter((m) => m.entryId)
      .map((m, idx) => ({
        id: m.entryId!,
        name: m.entryId!,
        clubCanonical: "",
        seed: m.seedInGroup,
        srNo: idx + 1,
      }));
    const scored = gMatches
      .filter((m) => m.p1EntryId && m.p2EntryId && (m.winnerSide === 1 || m.winnerSide === 2))
      .map((m) => ({
        p1Id: m.p1EntryId!,
        p2Id: m.p2EntryId!,
        winnerSide: m.winnerSide as 1 | 2,
        status: (m.status === "WALKOVER" ? "WALKOVER" : "DONE") as "WALKOVER" | "DONE",
        p1Games: m.p1Games,
        p2Games: m.p2Games,
        p1Points: m.p1Points,
        p2Points: m.p2Points,
      }));
    const standings = computeGroupStandings(participants, scored, {
      qualifiersCount: grp.qualifiersCount,
    });
    for (const st of standings) {
      const mem = members.find((m) => m.entryId === st.participant.id);
      if (!mem) continue;
      await db
        .update(groupMembers)
        .set({
          played: st.played,
          won: st.won,
          lost: st.lost,
          gamesFor: st.gamesFor,
          gamesAgainst: st.gamesAgainst,
          gameRatio: String(Number.isFinite(st.gameRatio) ? Math.min(9999, st.gameRatio).toFixed(4) : "0"),
          pointsFor: st.pointsFor,
          pointsAgainst: st.pointsAgainst,
          pointsRatio: String(Number.isFinite(st.pointsRatio) ? Math.min(9999, st.pointsRatio).toFixed(4) : "0"),
          standingsPts: st.standingsPts,
          position: st.position,
          qualTag: st.qualTag,
          tiebreakNote: st.tiebreakNote ?? null,
          recomputedAt: now,
        })
        .where(eq(groupMembers.id, mem.id));
    }
  }
}

// ============================================================================
// 3. Groups Generation, KO Draw Generation & Draw Link Repair (Postgres)
// ============================================================================

export async function generateGroupsInDb(
  db: Database,
  tournamentSlug: string,
  categoryRef: string,
  opts: {
    groupSize?: number;
    qualifiersPerGroup?: number;
    directKoSeeds?: number;
    playAllRubbersInGroups?: boolean;
  } = {},
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  const cat = await resolveCategoryInDb(db, t.id, categoryRef);
  const prefix = prefixOf(cat.name);

  if (typeof opts.playAllRubbersInGroups === "boolean") {
    await db
      .update(categories)
      .set({ playAllRubbersInGroupsOverride: opts.playAllRubbersInGroups })
      .where(eq(categories.id, cat.id));
  }
  const playAllInGroups =
    opts.playAllRubbersInGroups ?? cat.playAllRubbersInGroupsOverride ?? t.playAllRubbersInGroups;

  // TEAM category groups
  if (t.mode === "TEAM" || cat.eventKind === "TEAM") {
    const teamRows = await db
      .select()
      .from(teamRosters)
      .where(and(eq(teamRosters.tournamentId, t.id), eq(teamRosters.categoryId, cat.id)));
    if (teamRows.length < 2) {
      throw httpError(`Team category "${cat.name}" needs at least 2 teams.`, 400);
    }
    const clubRows = await db.select({ id: clubs.id, canonicalName: clubs.canonicalName, isIndependent: clubs.isIndependent }).from(clubs);
    const clubById = new Map(clubRows.map((c) => [c.id, c]));

    const teamEntries: TeamRosterEntry[] = teamRows.map((tm, i) => {
      const cl = tm.clubId ? clubById.get(tm.clubId) : undefined;
      return {
        id: tm.id,
        name: tm.name,
        category: cat.name,
        clubCanonical: cl?.canonicalName ?? "Independent",
        clubIsIndependent: cl?.isIndependent ?? false,
        seed: tm.seed,
        srNo: i + 1,
        players: [],
      };
    });

    const genMap = generateTeamStage1Groups(teamEntries, {
      [cat.name]: {
        groupSize: opts.groupSize ?? 4,
        directKoSeeds: opts.directKoSeeds ?? t.directKoSeeds,
        snakeSeeding: t.snakeSeeding,
        separateSameUnit: t.separateSameUnitInGroups,
        playAllRubbersInGroups: playAllInGroups,
      },
    });
    const gen = genMap.get(cat.name);

    if (!gen || gen.fallbackToDirectKo) {
      const drawRes = await generateDrawInDb(db, tournamentSlug, cat.id, { forceDirectKo: true });
      return {
        categoryName: cat.name,
        fallbackToDirectKo: true,
        fallbackReason: "Too few teams for group stage; switched to Direct KO.",
        groupsCount: 0,
        matchesCreated: drawRes.matchesCreated,
      };
    }

    return db.transaction(async (tx) => {
      // Idempotent reset of TEAM_GROUP records for this category
      await tx
        .delete(matches)
        .where(and(eq(matches.tournamentId, t.id), eq(matches.categoryId, cat.id), eq(matches.stage, "TEAM_GROUP")));
      await tx
        .delete(groups)
        .where(and(eq(groups.tournamentId, t.id), eq(groups.categoryId, cat.id), eq(groups.stage, "TEAM_GROUP")));

      const grpIdByNum = new Map<number, string>();
      for (const grp of gen.groups) {
        const [gRow] = await tx
          .insert(groups)
          .values({
            tournamentId: t.id,
            categoryId: cat.id,
            stage: "TEAM_GROUP",
            groupNum: grp.groupNum,
            groupLetter: grp.groupLetter,
            targetSize: opts.groupSize ?? 4,
            qualifiersCount: opts.qualifiersPerGroup ?? 2,
            status: "OPEN",
          })
          .returning({ id: groups.id });
        grpIdByNum.set(grp.groupNum, gRow!.id);

        if (grp.players.length > 0) {
          await tx.insert(groupMembers).values(
            grp.players.map((pl, idx) => ({
              groupId: gRow!.id,
              teamRosterId: pl.id,
              seedInGroup: pl.seed,
              drawOrder: idx + 1,
            })),
          );
        }
      }

      let created = 0;
      for (const tie of gen.ties) {
        const grpMatch = tie.drawRef.match(/G(\d+)/i);
        const grpNum = grpMatch ? Number(grpMatch[1]) : 1;
        const [mRow] = await tx
          .insert(matches)
          .values({
            tournamentId: t.id,
            categoryId: cat.id,
            matchCode: tie.tieId,
            matchKind: "TEAM_TIE",
            stage: "TEAM_GROUP",
            groupId: grpIdByNum.get(grpNum) ?? null,
            roundNum: 1,
            roundLabel: `Team Group ${grpNum}`,
            tableNo: (created % t.tablesCount) + 1,
            teamAId: tie.teamA?.id ?? null,
            teamXId: tie.teamX?.id ?? null,
            teamFormat: tie.format,
            winThreshold: tie.winThreshold,
            status: "QUEUED",
            drawRef: tie.drawRef,
            version: 1,
          })
          .returning({ id: matches.id });

        if (tie.rubbers.length > 0) {
          await tx.insert(rubbers).values(
            tie.rubbers.map((rb) => ({
              matchId: mRow!.id,
              rubberCode: rb.code,
              rubberOrder: rb.order,
              rubberType: rb.type,
              pairingLabel: rb.label,
              teamAPlayerIds: onlyValidUuids(rb.teamAPlayerIds),
              teamXPlayerIds: onlyValidUuids(rb.teamXPlayerIds),
              status: "WAITING" as const,
            })),
          );
        }
        created++;
      }

      return {
        categoryName: cat.name,
        fallbackToDirectKo: false,
        groupsCount: gen.groups.length,
        directSeedsCount: gen.directSeeds.length,
        matchesCreated: created,
      };
    });
  }

  // INDIVIDUAL category groups
  const activeEntryRows = await db
    .select({
      id: entries.id,
      entryCode: entries.entryCode,
      seed: entries.seed,
      playerId: entries.playerId,
      clubId: entries.clubId,
    })
    .from(entries)
    .where(
      and(
        eq(entries.tournamentId, t.id),
        eq(entries.categoryId, cat.id),
        eq(entries.entryStatus, "ACTIVE"),
      ),
    );

  if (activeEntryRows.length < 2) {
    throw httpError(`Category "${cat.name}" needs at least 2 active entries.`, 400);
  }

  const pIds = [...new Set(activeEntryRows.map((e) => e.playerId))];
  const cIds = [...new Set(activeEntryRows.map((e) => e.clubId).filter((x): x is string => Boolean(x)))];
  const [pRows, cRows] = await Promise.all([
    db.select({ id: players.id, fullName: players.fullName }).from(players).where(inArray(players.id, pIds)),
    cIds.length > 0
      ? db.select({ id: clubs.id, canonicalName: clubs.canonicalName, isIndependent: clubs.isIndependent }).from(clubs).where(inArray(clubs.id, cIds))
      : Promise.resolve([]),
  ]);
  const pById = new Map(pRows.map((p) => [p.id, p.fullName]));
  const cById = new Map(cRows.map((c) => [c.id, c]));

  const participants: SeedableParticipant[] = activeEntryRows.map((e, idx) => {
    const cl = e.clubId ? cById.get(e.clubId) : undefined;
    return {
      id: e.id,
      name: pById.get(e.playerId) ?? e.entryCode,
      clubCanonical: cl?.canonicalName ?? "Independent",
      clubIsIndependent: cl?.isIndependent ?? false,
      seed: e.seed,
      srNo: idx + 1,
    };
  });

  const seedTarget = opts.directKoSeeds ?? cat.directKoSeedsOverride ?? t.directKoSeeds;
  const partition = partitionDirectKoSeeds(participants, seedTarget);

  if (partition.useDirectKoFallback) {
    const drawRes = await generateDrawInDb(db, tournamentSlug, cat.id, { forceDirectKo: true });
    return {
      categoryName: cat.name,
      fallbackToDirectKo: true,
      fallbackReason: partition.fallbackReason,
      groupsCount: 0,
      directSeedsCount: 0,
      matchesCreated: drawRes.matchesCreated,
    };
  }

  const groupBuckets = distributeIntoGroups(partition.groupPool, {
    groupSize: opts.groupSize ?? t.defaultGroupSize ?? 4,
    snakeSeeding: t.snakeSeeding,
    separateSameUnit: t.separateSameUnitInGroups,
  });

  return db.transaction(async (tx) => {
    // Idempotent reset for this category's Stage 1 groups & direct seed markers
    await tx
      .delete(matches)
      .where(
        and(
          eq(matches.tournamentId, t.id),
          eq(matches.categoryId, cat.id),
          inArray(matches.stage, ["STAGE_1_GROUP"]),
        ),
      );
    await tx
      .delete(matches)
      .where(
        and(
          eq(matches.tournamentId, t.id),
          eq(matches.categoryId, cat.id),
          eq(matches.status, "DIRECT_SEED"),
        ),
      );
    await tx
      .delete(groups)
      .where(and(eq(groups.tournamentId, t.id), eq(groups.categoryId, cat.id), eq(groups.stage, "STAGE_1_GROUP")));

    // Insert DIRECT_SEED rows so KPIs and Draws viewer show bypassed seeds clearly
    if (partition.directSeeds.length > 0) {
      await tx.insert(matches).values(
        partition.directSeeds.map((ds) => ({
          tournamentId: t.id,
          categoryId: cat.id,
          matchCode: `${prefix}-DS-${ds.seed}`,
          matchKind: "INDIVIDUAL" as const,
          stage: "STAGE_2_KO" as const,
          roundNum: 0,
          roundLabel: `Direct Seed #${ds.seed}`,
          p1EntryId: ds.id,
          p2LabelOverride: "BYE → Stage 2 KO",
          status: "DIRECT_SEED" as const,
          version: 1,
        })),
      );
    }

    const matchPayloads: Array<typeof matches.$inferInsert> = [];
    let created = 0;
    for (const grp of groupBuckets) {
      const [gRow] = await tx
        .insert(groups)
        .values({
          tournamentId: t.id,
          categoryId: cat.id,
          stage: "STAGE_1_GROUP",
          groupNum: grp.groupNum,
          groupLetter: grp.groupLetter,
          targetSize: opts.groupSize ?? t.defaultGroupSize ?? 4,
          qualifiersCount: opts.qualifiersPerGroup ?? t.defaultQualifiersPerGroup ?? 1,
          status: "OPEN",
        })
        .returning({ id: groups.id });

      if (grp.players.length > 0) {
        await tx.insert(groupMembers).values(
          grp.players.map((pl, idx) => ({
            groupId: gRow!.id,
            entryId: pl.id,
            seedInGroup: pl.seed,
            drawOrder: idx + 1,
          })),
        );
      }

      const pairings = generateRoundRobinPairings(grp.players);
      pairings.forEach(([p1, p2], idx) => {
        matchPayloads.push({
          tournamentId: t.id,
          categoryId: cat.id,
          matchCode: `${prefix}-G${grp.groupNum}-M${idx + 1}`,
          matchKind: "INDIVIDUAL",
          stage: "STAGE_1_GROUP",
          groupId: gRow!.id,
          roundNum: 1,
          roundLabel: `Group ${grp.groupNum}`,
          matchInRound: idx + 1,
          tableNo: (created % t.tablesCount) + 1,
          p1EntryId: p1.id,
          p2EntryId: p2.id,
          status: "QUEUED",
          drawRef: `${prefix}:G${grp.groupNum}:M${idx + 1}`,
          version: 1,
        });
        created++;
      });
    }

    for (const chunk of chunkArray(matchPayloads, 100)) {
      await tx.insert(matches).values(chunk);
    }

    return {
      categoryName: cat.name,
      fallbackToDirectKo: false,
      directSeedsCount: partition.directSeeds.length,
      groupsCount: groupBuckets.length,
      matchesCreated: created,
    };
  });
}

async function persistBracketGraphTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  params: {
    tournamentId: string;
    categoryId: string;
    stage: "DIRECT_KO" | "STAGE_2_KO" | "TEAM_KO";
    drawSize: number;
    playThirdPlace: boolean;
    directSeedCount: number;
    tablesCount: number;
    nodes: BracketMatchNode[];
    matchKind: "INDIVIDUAL" | "TEAM_TIE";
    teamTies?: TeamTieState[];
  },
) {
  const { tournamentId, categoryId, stage, drawSize, playThirdPlace, directSeedCount, tablesCount, nodes, matchKind, teamTies } = params;

  // Idempotent reset of existing KO draw & non-direct-seed matches for this category+stage
  await tx
    .delete(matches)
    .where(
      and(
        eq(matches.tournamentId, tournamentId),
        eq(matches.categoryId, categoryId),
        inArray(matches.stage, playThirdPlace ? [stage, "PLAYOFF_3RD"] : [stage]),
        sql`${matches.status} <> 'DIRECT_SEED'`,
      ),
    );
  await tx
    .delete(draws)
    .where(and(eq(draws.tournamentId, tournamentId), eq(draws.categoryId, categoryId), eq(draws.stage, stage)));

  const [drawRow] = await tx
    .insert(draws)
    .values({
      tournamentId,
      categoryId,
      stage,
      drawSize,
      displayLabel: `KO-${drawSize}`,
      roundsCount: roundCountForDraw(drawSize),
      hasThirdPlaceMatch: playThirdPlace,
      directKoSeedCount: directSeedCount,
      status: "PUBLISHED",
    })
    .returning({ id: draws.id });

  const tieByCode = new Map((teamTies ?? []).map((tie) => [tie.tieId, tie]));

  // Insert matches first without nextMatchId FK, then wire FK links
  const uuidByMatchCode = new Map<string, string>();
  let tableCursor = 0;

  for (const node of nodes) {
    const tie = tieByCode.get(node.matchId);
    const p1Id = node.p1?.id && UUID_RE.test(node.p1.id) ? node.p1.id : null;
    const p2Id = node.p2?.id && UUID_RE.test(node.p2.id) ? node.p2.id : null;
    const winnerUuid =
      node.winnerSide === 1 ? p1Id : node.winnerSide === 2 ? p2Id : null;
    const [mRow] = await tx
      .insert(matches)
      .values({
        tournamentId,
        categoryId,
        matchCode: node.matchId,
        matchKind,
        stage: node.stage,
        drawId: drawRow!.id,
        roundNum: node.roundNum,
        roundLabel: node.roundLabel,
        matchInRound: node.matchInRound,
        drawRef: node.drawRef,
        p1EntryId: matchKind === "INDIVIDUAL" ? p1Id : null,
        p2EntryId: matchKind === "INDIVIDUAL" ? p2Id : null,
        teamAId: matchKind === "TEAM_TIE" ? p1Id : null,
        teamXId: matchKind === "TEAM_TIE" ? p2Id : null,
        p1LabelOverride: !p1Id ? (node.p1?.name ?? (node.roundNum === 1 ? "BYE" : "TBD")) : null,
        p2LabelOverride: !p2Id ? (node.p2?.name ?? (node.roundNum === 1 ? "BYE" : "TBD")) : null,
        teamFormat: matchKind === "TEAM_TIE" ? (tie?.format ?? "SWAYTHLING_5") : null,
        winThreshold: matchKind === "TEAM_TIE" ? (tie?.winThreshold ?? 3) : null,
        tableNo: node.status === "BYE" ? null : (tableCursor++ % tablesCount) + 1,
        status: node.status,
        rawScore: node.rawScore,
        winnerSide: node.winnerSide,
        winnerEntryId: matchKind === "INDIVIDUAL" ? winnerUuid : null,
        winnerTeamId: matchKind === "TEAM_TIE" ? winnerUuid : null,
        version: 1,
      })
      .returning({ id: matches.id });
    uuidByMatchCode.set(node.matchId, mRow!.id);

    if (matchKind === "TEAM_TIE" && tie && tie.rubbers.length > 0) {
      await tx.insert(rubbers).values(
        tie.rubbers.map((rb) => ({
          matchId: mRow!.id,
          rubberCode: rb.code,
          rubberOrder: rb.order,
          rubberType: rb.type,
          pairingLabel: rb.label,
          teamAPlayerIds: onlyValidUuids(rb.teamAPlayerIds),
          teamXPlayerIds: onlyValidUuids(rb.teamXPlayerIds),
          status: "WAITING" as const,
        })),
      );
    }
  }

  // Wire nextMatchId / loserNextMatchId FK links
  for (const node of nodes) {
    const id = uuidByMatchCode.get(node.matchId);
    if (!id) continue;
    const nextUuid = node.nextMatchId ? (uuidByMatchCode.get(node.nextMatchId) ?? null) : null;
    const loserUuid = node.loserNextMatchId
      ? (uuidByMatchCode.get(node.loserNextMatchId) ?? null)
      : null;
    if (nextUuid || loserUuid) {
      await tx
        .update(matches)
        .set({
          nextMatchId: nextUuid,
          nextSide: node.nextSide,
          loserNextMatchId: loserUuid,
          loserNextSide: node.loserNextSide,
        })
        .where(eq(matches.id, id));
    }
  }

  return drawRow!.id;
}

export async function generateDrawInDb(
  db: Database,
  tournamentSlug: string,
  categoryRef: string,
  opts: {
    forceDirectKo?: boolean;
    qualifiersPerGroup?: number;
    playThirdPlace?: boolean;
  } = {},
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  const cat = await resolveCategoryInDb(db, t.id, categoryRef);
  const prefix = prefixOf(cat.name);

  // TEAM KO path
  if (t.mode === "TEAM" || cat.eventKind === "TEAM") {
    const teamGroupsRows = await db
      .select()
      .from(groups)
      .where(and(eq(groups.tournamentId, t.id), eq(groups.categoryId, cat.id), eq(groups.stage, "TEAM_GROUP")));
    const teamRows = await db
      .select()
      .from(teamRosters)
      .where(and(eq(teamRosters.tournamentId, t.id), eq(teamRosters.categoryId, cat.id)));
    const clubRows = await db.select({ id: clubs.id, canonicalName: clubs.canonicalName, isIndependent: clubs.isIndependent }).from(clubs);
    const clubById = new Map(clubRows.map((c) => [c.id, c]));
    const mapTeam = (tm: typeof teamRows[number], idx: number): TeamRosterEntry => {
      const cl = tm.clubId ? clubById.get(tm.clubId) : undefined;
      return {
        id: tm.id,
        name: tm.name,
        category: cat.name,
        clubCanonical: cl?.canonicalName ?? "Independent",
        clubIsIndependent: cl?.isIndependent ?? false,
        seed: tm.seed,
        srNo: idx + 1,
        players: [],
      };
    };
    const teamById = new Map(teamRows.map((tm, i) => [tm.id, mapTeam(tm, i)]));

    if (teamGroupsRows.length > 0 && !opts.forceDirectKo) {
      await recomputeGroupStandingsInDb(db, t.id, cat.id);
      const gmRows = await db
        .select()
        .from(groupMembers)
        .where(inArray(groupMembers.groupId, teamGroupsRows.map((g) => g.id)));
      const qualifiersByGroup: Array<Stage2Qualifier<TeamRosterEntry>[]> = teamGroupsRows
        .sort((a, b) => a.groupNum - b.groupNum)
        .map((grp) =>
          gmRows
            .filter((m) => m.groupId === grp.id && m.teamRosterId && m.position !== null && m.position <= (opts.qualifiersPerGroup ?? grp.qualifiersCount))
            .sort((a, b) => (a.position ?? 99) - (b.position ?? 99))
            .map((m) => ({
              participant: teamById.get(m.teamRosterId!)!,
              groupNum: grp.groupNum,
              groupLetter: grp.groupLetter,
              groupPos: m.position ?? 1,
            }))
            .filter((q) => Boolean(q.participant)),
        );
      const ko = promoteTeamGroupsToKO(cat.name, qualifiersByGroup, [], {
        playThirdPlace: opts.playThirdPlace ?? false,
      });
      await db.transaction((tx) =>
        persistBracketGraphTx(tx, {
          tournamentId: t.id,
          categoryId: cat.id,
          stage: "TEAM_KO",
          drawSize: ko.drawSize,
          playThirdPlace: opts.playThirdPlace ?? false,
          directSeedCount: 0,
          tablesCount: t.tablesCount,
          nodes: ko.bracketNodes,
          matchKind: "TEAM_TIE",
          teamTies: ko.ties,
        }),
      );
      return { categoryName: cat.name, stage: "TEAM_KO", drawSize: ko.drawSize, matchesCreated: ko.ties.length };
    }

    if (teamRows.length < 2) {
      throw httpError(`Team category "${cat.name}" needs at least 2 teams.`, 400);
    }
    const ko = buildDirectTeamKO(cat.name, teamRows.map(mapTeam), {
      playThirdPlace: opts.playThirdPlace ?? false,
    });
    await db.transaction((tx) =>
      persistBracketGraphTx(tx, {
        tournamentId: t.id,
        categoryId: cat.id,
        stage: "TEAM_KO",
        drawSize: ko.drawSize,
        playThirdPlace: opts.playThirdPlace ?? false,
        directSeedCount: 0,
        tablesCount: t.tablesCount,
        nodes: ko.bracketNodes,
        matchKind: "TEAM_TIE",
        teamTies: ko.ties,
      }),
    );
    return { categoryName: cat.name, stage: "TEAM_KO", drawSize: ko.drawSize, matchesCreated: ko.ties.length };
  }

  // INDIVIDUAL Stage 2 KO promotion if Stage 1 groups exist
  const stage1Groups = await db
    .select()
    .from(groups)
    .where(and(eq(groups.tournamentId, t.id), eq(groups.categoryId, cat.id), eq(groups.stage, "STAGE_1_GROUP")));

  const entryRows = await db
    .select({
      id: entries.id,
      entryCode: entries.entryCode,
      seed: entries.seed,
      playerId: entries.playerId,
      clubId: entries.clubId,
    })
    .from(entries)
    .where(
      and(eq(entries.tournamentId, t.id), eq(entries.categoryId, cat.id), eq(entries.entryStatus, "ACTIVE")),
    );

  const pIds = [...new Set(entryRows.map((e) => e.playerId))];
  const cIds = [...new Set(entryRows.map((e) => e.clubId).filter((x): x is string => Boolean(x)))];
  const [pRows, cRows] = await Promise.all([
    pIds.length > 0 ? db.select({ id: players.id, fullName: players.fullName }).from(players).where(inArray(players.id, pIds)) : Promise.resolve([]),
    cIds.length > 0 ? db.select({ id: clubs.id, canonicalName: clubs.canonicalName, isIndependent: clubs.isIndependent }).from(clubs).where(inArray(clubs.id, cIds)) : Promise.resolve([]),
  ]);
  const pById = new Map(pRows.map((p) => [p.id, p.fullName]));
  const cById = new Map(cRows.map((c) => [c.id, c]));
  const participantById = new Map<string, SeedableParticipant>(
    entryRows.map((e, idx) => {
      const cl = e.clubId ? cById.get(e.clubId) : undefined;
      return [
        e.id,
        {
          id: e.id,
          name: pById.get(e.playerId) ?? e.entryCode,
          clubCanonical: cl?.canonicalName ?? "Independent",
          clubIsIndependent: cl?.isIndependent ?? false,
          seed: e.seed,
          srNo: idx + 1,
        },
      ];
    }),
  );

  if (stage1Groups.length > 0 && !opts.forceDirectKo) {
    await recomputeGroupStandingsInDb(db, t.id, cat.id);
    const [gmRows, dsMatchRows] = await Promise.all([
      db.select().from(groupMembers).where(inArray(groupMembers.groupId, stage1Groups.map((g) => g.id))),
      db.select().from(matches).where(and(eq(matches.tournamentId, t.id), eq(matches.categoryId, cat.id), eq(matches.status, "DIRECT_SEED"))),
    ]);

    const qualsPerGroup = opts.qualifiersPerGroup ?? stage1Groups[0]?.qualifiersCount ?? 1;
    const qualifiersByGroup: Array<Stage2Qualifier<SeedableParticipant>[]> = stage1Groups
      .sort((a, b) => a.groupNum - b.groupNum)
      .map((grp) => {
        const members = gmRows
          .filter((m) => m.groupId === grp.id && m.entryId)
          .sort((a, b) => (a.position ?? a.drawOrder) - (b.position ?? b.drawOrder));
        return members.slice(0, qualsPerGroup).map((m, i) => ({
          participant: participantById.get(m.entryId!)!,
          groupNum: grp.groupNum,
          groupLetter: grp.groupLetter,
          groupPos: m.position ?? i + 1,
        })).filter((q) => Boolean(q.participant));
      });

    const directSeeds = dsMatchRows
      .map((m) => (m.p1EntryId ? participantById.get(m.p1EntryId) : undefined))
      .filter((p): p is SeedableParticipant => Boolean(p))
      .sort((a, b) => (a.seed ?? 999) - (b.seed ?? 999));

    const totalQuals = qualifiersByGroup.reduce((s, g) => s + g.length, 0);
    const drawSize = computeStage2DrawSize(
      directSeeds.length,
      totalQuals,
      cat.directKoSeedsOverride ?? t.directKoSeeds,
      t.autoSizeKoToSeeds,
    );
    const slots = placeStage2Qualifiers(qualifiersByGroup, drawSize, directSeeds, {
      snakeSeeding: t.snakeSeeding,
    });
    const bracket = buildKnockoutBracket(slots, {
      category: cat.name,
      catPrefix: prefix,
      stage: "STAGE_2_KO",
      playThirdPlace: opts.playThirdPlace ?? false,
    });
    await db.transaction((tx) =>
      persistBracketGraphTx(tx, {
        tournamentId: t.id,
        categoryId: cat.id,
        stage: "STAGE_2_KO",
        drawSize,
        playThirdPlace: opts.playThirdPlace ?? false,
        directSeedCount: directSeeds.length,
        tablesCount: t.tablesCount,
        nodes: bracket,
        matchKind: "INDIVIDUAL",
      }),
    );
    return { categoryName: cat.name, stage: "STAGE_2_KO", drawSize, matchesCreated: bracket.length };
  }

  // Direct KO
  const participants = [...participantById.values()];
  if (participants.length < 2) {
    throw httpError(`Category "${cat.name}" needs at least 2 active entries.`, 400);
  }
  const drawSize = nextPow2(participants.length);
  const slots = placeDirectKoSeeds(participants, drawSize);
  const bracket = buildKnockoutBracket(slots, {
    category: cat.name,
    catPrefix: prefix,
    stage: "DIRECT_KO",
    playThirdPlace: opts.playThirdPlace ?? false,
  });
  await db.transaction((tx) =>
    persistBracketGraphTx(tx, {
      tournamentId: t.id,
      categoryId: cat.id,
      stage: "DIRECT_KO",
      drawSize,
      playThirdPlace: opts.playThirdPlace ?? false,
      directSeedCount: 0,
      tablesCount: t.tablesCount,
      nodes: bracket,
      matchKind: "INDIVIDUAL",
    }),
  );
  return { categoryName: cat.name, stage: "DIRECT_KO", drawSize, matchesCreated: bracket.length };
}

export async function repairDrawsInDb(
  db: Database,
  tournamentSlug: string,
  categoryRef: string,
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  const cat = await resolveCategoryInDb(db, t.id, categoryRef);

  const koRows = await db
    .select()
    .from(matches)
    .where(
      and(
        eq(matches.tournamentId, t.id),
        eq(matches.categoryId, cat.id),
        inArray(matches.stage, ["DIRECT_KO", "STAGE_2_KO", "TEAM_KO", "PLAYOFF_3RD"]),
        sql`${matches.status} <> 'DIRECT_SEED'`,
      ),
    );
  if (koRows.length === 0) {
    throw httpError(`No knockout bracket found for "${cat.name}".`, 404);
  }

  const byCode = new Map(koRows.map((m) => [m.matchCode, m]));
  const byId = new Map(koRows.map((m) => [m.id, m]));
  const nodes: BracketMatchNode[] = koRows.map((m) => ({
    matchId: m.matchCode,
    category: cat.name,
    stage: m.stage === "PLAYOFF_3RD" ? "PLAYOFF_3RD" : m.stage === "DIRECT_KO" ? "DIRECT_KO" : m.stage === "TEAM_KO" ? "TEAM_KO" : "STAGE_2_KO",
    roundNum: m.roundNum,
    roundLabel: m.roundLabel,
    matchInRound: m.matchInRound,
    drawRef: m.drawRef ?? "",
    nextMatchId: m.nextMatchId ? (byId.get(m.nextMatchId)?.matchCode ?? null) : null,
    nextSide: m.nextSide,
    loserNextMatchId: m.loserNextMatchId ? (byId.get(m.loserNextMatchId)?.matchCode ?? null) : null,
    loserNextSide: m.loserNextSide,
    p1: m.p1EntryId || m.teamAId ? { id: m.p1EntryId ?? m.teamAId!, name: "", clubCanonical: "", seed: null, srNo: 1 } : null,
    p2: m.p2EntryId || m.teamXId ? { id: m.p2EntryId ?? m.teamXId!, name: "", clubCanonical: "", seed: null, srNo: 1 } : null,
    status: m.status === "BYE" || m.status === "DONE" || m.status === "WALKOVER" || m.status === "QUEUED" ? m.status : "WAITING",
    rawScore: m.rawScore,
    winnerSide: m.winnerSide === 1 || m.winnerSide === 2 ? m.winnerSide : null,
    winner: null,
  }));

  const repairedCount = repairBracketLinks(nodes);
  let propagatedCount = 0;

  await db.transaction(async (tx) => {
    for (const node of nodes) {
      const row = byCode.get(node.matchId);
      if (!row) continue;
      const nextUuid = node.nextMatchId ? (byCode.get(node.nextMatchId)?.id ?? null) : null;
      const loserUuid = node.loserNextMatchId ? (byCode.get(node.loserNextMatchId)?.id ?? null) : null;
      if (nextUuid !== row.nextMatchId || node.nextSide !== row.nextSide || loserUuid !== row.loserNextMatchId) {
        await tx
          .update(matches)
          .set({
            nextMatchId: nextUuid,
            nextSide: node.nextSide,
            loserNextMatchId: loserUuid,
            loserNextSide: node.loserNextSide,
            updatedAt: new Date(),
          })
          .where(eq(matches.id, row.id));
      }

      // Advance completed winners whose downstream slot is still empty
      if (row.winnerSide && nextUuid && node.nextSide) {
        const nextRow = byId.get(nextUuid);
        if (!nextRow) continue;
        if (row.matchKind === "TEAM_TIE") {
          const wTeam = row.winnerSide === 1 ? row.teamAId : row.teamXId;
          const field = node.nextSide === "P1" ? "teamAId" : "teamXId";
          if (wTeam && nextRow[field] !== wTeam) {
            await tx.update(matches).set({ [field]: wTeam, updatedAt: new Date() }).where(eq(matches.id, nextRow.id));
            propagatedCount++;
          }
        } else {
          const wEntry = row.winnerSide === 1 ? row.p1EntryId : row.p2EntryId;
          const field = node.nextSide === "P1" ? "p1EntryId" : "p2EntryId";
          if (wEntry && nextRow[field] !== wEntry) {
            await tx.update(matches).set({ [field]: wEntry, updatedAt: new Date() }).where(eq(matches.id, nextRow.id));
            propagatedCount++;
          }
        }
      }
    }
  });

  return { categoryName: cat.name, repairedLinks: repairedCount, propagatedWinners: propagatedCount };
}

// ============================================================================
// 4. Match Status/Timers, Team Lineup Locks & Rubber Scoring (Postgres)
// ============================================================================

export async function updateMatchStatusInDb(
  db: Database,
  tournamentSlug: string,
  matchCode: string,
  input: {
    status?: "QUEUED" | "CALLED" | "ON_COURT" | "WALKOVER";
    tableNo?: number | null;
    startKnockupMins?: number;
    startNoShowMins?: number;
    winnerSide?: 1 | 2;
  },
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  const [row] = await db
    .select()
    .from(matches)
    .where(and(eq(matches.tournamentId, t.id), eq(matches.matchCode, matchCode)))
    .limit(1);
  if (!row) throw httpError(`Match "${matchCode}" not found.`, 404);

  const now = new Date();
  const patch: Partial<typeof matches.$inferInsert> = {
    version: row.version + 1,
    updatedAt: now,
  };
  if (input.status) patch.status = input.status;
  if (input.tableNo !== undefined) patch.tableNo = input.tableNo;

  if (input.status === "CALLED") {
    patch.callStartedAt = now;
    patch.walkoverDeadlineAt = new Date(now.getTime() + (input.startNoShowMins ?? 5) * 60_000);
  }
  if (input.status === "ON_COURT") {
    patch.knockupEndsAt = new Date(now.getTime() + (input.startKnockupMins ?? 3) * 60_000);
    patch.walkoverDeadlineAt = null;
  }
  if (input.status === "WALKOVER" && (input.winnerSide === 1 || input.winnerSide === 2)) {
    patch.winnerSide = input.winnerSide;
    patch.winnerEntryId = input.winnerSide === 1 ? row.p1EntryId : row.p2EntryId;
    patch.winnerTeamId = input.winnerSide === 1 ? row.teamAId : row.teamXId;
    patch.rawScore = "WO";
    patch.completedAt = now;
  }

  const [updated] = await db
    .update(matches)
    .set(patch)
    .where(eq(matches.id, row.id))
    .returning();

  // Advance WO winner downstream if wired
  if (updated?.status === "WALKOVER" && updated.nextMatchId && updated.nextSide) {
    const nextPatch: Partial<typeof matches.$inferInsert> = { updatedAt: now };
    if (updated.matchKind === "TEAM_TIE") {
      if (updated.nextSide === "P1") nextPatch.teamAId = updated.winnerTeamId;
      else nextPatch.teamXId = updated.winnerTeamId;
    } else {
      if (updated.nextSide === "P1") nextPatch.p1EntryId = updated.winnerEntryId;
      else nextPatch.p2EntryId = updated.winnerEntryId;
    }
    await db.update(matches).set(nextPatch).where(eq(matches.id, updated.nextMatchId));
  }

  return {
    id: updated!.matchCode,
    tournamentId: t.slug,
    status: updated!.status,
    tableNo: updated!.tableNo,
    callStartedAt: updated!.callStartedAt?.toISOString() ?? null,
    knockupEndsAt: updated!.knockupEndsAt?.toISOString() ?? null,
    walkoverDeadlineAt: updated!.walkoverDeadlineAt?.toISOString() ?? null,
    winnerSide: updated!.winnerSide,
    version: updated!.version,
    updatedAt: updated!.updatedAt.toISOString(),
  };
}

async function hydrateTeamTieFromDb(db: Database, tournamentId: string, tieCode: string) {
  const [m] = await db
    .select()
    .from(matches)
    .where(and(eq(matches.tournamentId, tournamentId), eq(matches.matchCode, tieCode), eq(matches.matchKind, "TEAM_TIE")))
    .limit(1);
  if (!m) throw httpError(`Team tie "${tieCode}" not found.`, 404);

  const [catRows, teamRows, lineupRows, rubberRows, tRow] = await Promise.all([
    db.select().from(categories).where(eq(categories.id, m.categoryId)).limit(1),
    m.teamAId || m.teamXId
      ? db.select().from(teamRosters).where(inArray(teamRosters.id, [m.teamAId, m.teamXId].filter((x): x is string => Boolean(x))))
      : Promise.resolve([]),
    db.select().from(tieLineups).where(eq(tieLineups.matchId, m.id)),
    db.select().from(rubbers).where(eq(rubbers.matchId, m.id)).orderBy(asc(rubbers.rubberOrder)),
    db.select({ playAllRubbersInGroups: tournaments.playAllRubbersInGroups }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1),
  ]);

  const links = teamRows.length > 0
    ? await db.select().from(teamRosterPlayers).where(inArray(teamRosterPlayers.teamRosterId, teamRows.map((x) => x.id)))
    : [];
  const pIds = [...new Set(links.map((l) => l.playerId))];
  const pRows = pIds.length > 0
    ? await db.select({ id: players.id, fullName: players.fullName }).from(players).where(inArray(players.id, pIds))
    : [];
  const pById = new Map(pRows.map((p) => [p.id, p.fullName]));

  const buildTeam = (id: string | null): TeamRosterEntry | null => {
    if (!id) return null;
    const tm = teamRows.find((r) => r.id === id);
    if (!tm) return null;
    return {
      id: tm.id,
      name: tm.name,
      category: catRows[0]?.name ?? "",
      clubCanonical: "",
      seed: tm.seed,
      srNo: tm.seed ?? 999,
      players: links
        .filter((l) => l.teamRosterId === tm.id)
        .sort((a, b) => a.rankOrder - b.rankOrder)
        .map((l) => ({ id: l.playerId, name: pById.get(l.playerId) ?? "Player", isReserve: l.slotRole === "RESERVE" })),
    };
  };

  const mapLineup = (row?: typeof lineupRows[number]): TeamLineupState | null =>
    row
      ? {
          teamId: row.teamRosterId,
          side: row.side,
          assignments: row.assignments,
          status: row.status,
          lockedAt: row.lockedAt?.toISOString(),
          lockReason: row.lockReason ?? undefined,
          reserveSubs: row.reserveSubs,
        }
      : null;

  const tie: TeamTieState = {
    tieId: m.matchCode,
    category: catRows[0]?.name ?? "",
    stage: m.stage === "TEAM_GROUP" ? "TEAM_GROUP" : m.stage === "PLAYOFF_3RD" ? "PLAYOFF_3RD" : "TEAM_KO",
    format: m.teamFormat ?? "SWAYTHLING_5",
    winThreshold: m.winThreshold ?? 3,
    playAllRubbersInGroups:
      catRows[0]?.playAllRubbersInGroupsOverride ?? tRow[0]?.playAllRubbersInGroups ?? false,
    teamA: buildTeam(m.teamAId),
    teamX: buildTeam(m.teamXId),
    lineupA: mapLineup(lineupRows.find((l) => l.side === "A")),
    lineupX: mapLineup(lineupRows.find((l) => l.side === "X")),
    rubbers: rubberRows.map((r) => ({
      code: r.rubberCode,
      order: r.rubberOrder,
      type: r.rubberType,
      label: r.pairingLabel,
      teamAPlayerIds: r.teamAPlayerIds,
      teamXPlayerIds: r.teamXPlayerIds,
      status: r.status,
      rawScore: r.rawScore,
      aGames: r.aGames,
      xGames: r.xGames,
      aPoints: r.aPoints,
      xPoints: r.xPoints,
      winnerSide: r.winnerSide === 1 || r.winnerSide === 2 ? r.winnerSide : null,
      isDead: r.isDead,
    })),
    rubbersWonA: m.p1Games,
    rubbersWonX: m.p2Games,
    winnerSide: m.winnerSide === 1 || m.winnerSide === 2 ? m.winnerSide : null,
    winnerTeam: null,
    status: m.status === "DONE" || m.status === "WALKOVER" || m.status === "ON_COURT" ? m.status : "QUEUED",
    drawRef: m.drawRef ?? "",
    nextMatchId: null,
    nextSide: m.nextSide,
    loserNextMatchId: null,
    loserNextSide: m.loserNextSide,
  };

  return { matchRow: m, tie, rubberRows };
}

export async function manageTieLineupInDb(
  db: Database,
  tournamentSlug: string,
  tieCode: string,
  action:
    | { type: "SUBMIT"; side: "A" | "X"; assignments: Record<string, string | string[]> }
    | { type: "LOCK"; reason?: "TIE_STARTED" | "REFEREE_OVERRIDE" | "MANUAL_LOCK" }
    | { type: "SUB"; side: "A" | "X"; slotKey: string; inPlayerId: string; reason: string; approvedBy: string; actorRole: UserRole },
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  const { matchRow, tie } = await hydrateTeamTieFromDb(db, t.id, tieCode);

  if (action.type === "SUBMIT") {
    submitTieLineup(tie, action.side, action.assignments);
  } else if (action.type === "LOCK") {
    lockTieLineups(tie, action.reason ?? "MANUAL_LOCK");
  } else {
    substituteReservePlayer(tie, action.side, action.slotKey, action.inPlayerId, {
      reason: action.reason,
      approvedBy: action.approvedBy,
      actorRole: action.actorRole === "CHIEF_REFEREE" || action.actorRole === "DIRECTOR" ? action.actorRole : "UMPIRE",
    });
  }

  await db.transaction(async (tx) => {
    for (const [side, lu] of [["A", tie.lineupA], ["X", tie.lineupX]] as const) {
      if (!lu) continue;
      const teamUuid = side === "A" ? matchRow.teamAId : matchRow.teamXId;
      if (!teamUuid) continue;
      await tx
        .insert(tieLineups)
        .values({
          matchId: matchRow.id,
          teamRosterId: teamUuid,
          side,
          assignments: lu.assignments,
          status: lu.status,
          lockedAt: lu.lockedAt ? new Date(lu.lockedAt) : null,
          lockReason: lu.lockReason ?? null,
          reserveSubs: lu.reserveSubs,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [tieLineups.matchId, tieLineups.side],
          set: {
            assignments: lu.assignments,
            status: lu.status,
            lockedAt: lu.lockedAt ? new Date(lu.lockedAt) : null,
            lockReason: lu.lockReason ?? null,
            reserveSubs: lu.reserveSubs,
            updatedAt: new Date(),
          },
        });
    }
    for (const rb of tie.rubbers) {
      await tx
        .update(rubbers)
        .set({
          teamAPlayerIds: onlyValidUuids(rb.teamAPlayerIds),
          teamXPlayerIds: onlyValidUuids(rb.teamXPlayerIds),
          updatedAt: new Date(),
        })
        .where(and(eq(rubbers.matchId, matchRow.id), eq(rubbers.rubberCode, rb.code)));
    }
    await tx.insert(scoreAuditLogs).values({
      tournamentId: t.id,
      matchId: matchRow.id,
      clientMutationId: `lineup-${tieCode}-${action.type}-${Date.now()}`,
      action: action.type === "SUB" ? "RESERVE_SUB" : "LINEUP_LOCK",
      reason: action.type === "SUB" ? action.reason : action.type === "LOCK" ? (action.reason ?? "MANUAL_LOCK") : undefined,
      afterState: { lineupA: tie.lineupA?.status, lineupX: tie.lineupX?.status },
    });
  });

  return tie;
}

export async function recordRubberScoreInDb(
  db: Database,
  tournamentSlug: string,
  rubberIdOrKey: string,
  input: {
    tieId?: string;
    rubberCode?: string;
    rawScore: string;
    winnerSide?: 1 | 2 | null;
    expectedVersion?: number;
    clientMutationId: string;
    actorId: string;
    actorRole: UserRole;
  },
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);

  // Idempotency check
  const existingAudit = await db
    .select()
    .from(scoreAuditLogs)
    .where(eq(scoreAuditLogs.clientMutationId, input.clientMutationId))
    .limit(1);
  if (existingAudit[0]) {
    return { replayed: true, result: existingAudit[0].afterState };
  }

  let tieCode = input.tieId;
  let rubberCode = input.rubberCode;
  if (!tieCode || !rubberCode) {
    const parts = rubberIdOrKey.split("::");
    tieCode = tieCode ?? parts[0];
    rubberCode = rubberCode ?? parts[1];
  }
  if (!tieCode || !rubberCode) {
    throw httpError("Provide tieId and rubberCode (or '<tieId>::<rubberCode>').", 400);
  }

  const { matchRow, tie, rubberRows } = await hydrateTeamTieFromDb(db, t.id, tieCode);
  const rbRow = rubberRows.find((r) => r.rubberCode === rubberCode);
  if (!rbRow) throw httpError(`Rubber "${rubberCode}" not found in tie "${tieCode}".`, 404);

  if (input.expectedVersion !== undefined && input.expectedVersion !== rbRow.version) {
    throw new ConflictError(
      `Version conflict on rubber ${tieCode}::${rubberCode}: expected v${input.expectedVersion}, server is v${rbRow.version}.`,
      { version: rbRow.version, rawScore: rbRow.rawScore, status: rbRow.status },
      { ...input },
    );
  }

  const result = scoreTeamRubber(tie, rubberCode, input.rawScore, input.winnerSide ?? null);

  await db.transaction(async (tx) => {
    for (const rb of tie.rubbers) {
      await tx
        .update(rubbers)
        .set({
          status: rb.status,
          rawScore: rb.rawScore,
          aGames: rb.aGames,
          xGames: rb.xGames,
          aPoints: rb.aPoints,
          xPoints: rb.xPoints,
          winnerSide: rb.winnerSide,
          isDead: rb.isDead,
          version: rb.code === rubberCode ? rbRow.version + 1 : undefined,
          completedAt: rb.winnerSide ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(and(eq(rubbers.matchId, matchRow.id), eq(rubbers.rubberCode, rb.code)));
    }

    const tieWinnerTeamId =
      tie.winnerSide === 1 ? matchRow.teamAId : tie.winnerSide === 2 ? matchRow.teamXId : null;
    await tx
      .update(matches)
      .set({
        p1Games: tie.rubbersWonA,
        p2Games: tie.rubbersWonX,
        winnerSide: tie.winnerSide,
        winnerTeamId: tieWinnerTeamId,
        status: tie.winnerSide ? "DONE" : "ON_COURT",
        rawScore: `${tie.rubbersWonA}-${tie.rubbersWonX}`,
        version: matchRow.version + 1,
        completedAt: tie.winnerSide ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(matches.id, matchRow.id));

    // Propagate clinched tie winner downstream in KO
    if (tie.winnerSide && matchRow.nextMatchId && matchRow.nextSide && tieWinnerTeamId) {
      const field = matchRow.nextSide === "P1" ? "teamAId" : "teamXId";
      await tx
        .update(matches)
        .set({ [field]: tieWinnerTeamId, updatedAt: new Date() })
        .where(eq(matches.id, matchRow.nextMatchId));
    }

    await tx.insert(scoreAuditLogs).values({
      tournamentId: t.id,
      matchId: matchRow.id,
      rubberId: rbRow.id,
      clientMutationId: input.clientMutationId,
      action: "SCORE_SET",
      afterState: result as unknown as Record<string, unknown>,
    });
  });

  if (tie.stage === "TEAM_GROUP" && matchRow.groupId) {
    await recomputeGroupStandingsInDb(db, t.id, matchRow.categoryId, matchRow.groupId);
  }

  return { replayed: false, result, tie };
}

// ============================================================================
// 5. Draws & Brackets Viewer Read Query (Powers GET /tournaments/[id]/draws)
// ============================================================================

export async function selectDrawsAndBracketsFromDb(
  db: Database,
  tournamentSlug: string,
  opts?: { category?: string },
) {
  const [t] = await db
    .select()
    .from(tournaments)
    .where(eq(tournaments.slug, tournamentSlug))
    .limit(1);
  if (!t) {
    throw httpError(`Tournament "${tournamentSlug}" not found.`, 404);
  }

  const [catRows, entryAgg, matchAgg] = await Promise.all([
    db
      .select({ id: categories.id, code: categories.code, name: categories.name, eventKind: categories.eventKind })
      .from(categories)
      .where(eq(categories.tournamentId, t.id)),
    db
      .select({
        categoryId: entries.categoryId,
        activeCount: sql<number>`count(*) filter (where ${entries.entryStatus} = 'ACTIVE')::int`,
        seededCount: sql<number>`count(*) filter (where ${entries.entryStatus} = 'ACTIVE' and ${entries.seed} is not null)::int`,
      })
      .from(entries)
      .where(eq(entries.tournamentId, t.id))
      .groupBy(entries.categoryId),
    db
      .select({
        categoryId: matches.categoryId,
        groupMatches: sql<number>`count(*) filter (where ${matches.stage} in ('STAGE_1_GROUP', 'TEAM_GROUP'))::int`,
        koMatches: sql<number>`count(*) filter (where ${matches.stage} in ('DIRECT_KO', 'STAGE_2_KO', 'TEAM_KO', 'PLAYOFF_3RD') and ${matches.status} <> 'DIRECT_SEED')::int`,
        directSeeds: sql<number>`count(*) filter (where ${matches.status} = 'DIRECT_SEED')::int`,
      })
      .from(matches)
      .where(eq(matches.tournamentId, t.id))
      .groupBy(matches.categoryId),
  ]);

  const entryAggByCat = new Map(entryAgg.map((e) => [e.categoryId, e]));
  const matchAggByCat = new Map(matchAgg.map((m) => [m.categoryId, m]));

  const categorySummaries = catRows
    .map((c) => {
      const ea = entryAggByCat.get(c.id);
      const ma = matchAggByCat.get(c.id);
      return {
        id: c.id,
        code: c.code,
        name: c.name,
        eventKind: c.eventKind,
        activeEntries: Number(ea?.activeCount ?? 0),
        seededEntries: Number(ea?.seededCount ?? 0),
        groupMatches: Number(ma?.groupMatches ?? 0),
        koMatches: Number(ma?.koMatches ?? 0),
        directSeeds: Number(ma?.directSeeds ?? 0),
      };
    })
    .sort((a, b) => b.groupMatches + b.koMatches - (a.groupMatches + a.koMatches) || b.activeEntries - a.activeEntries || a.name.localeCompare(b.name));

  const targetCat =
    (opts?.category
      ? categorySummaries.find(
          (c) =>
            c.id === opts.category ||
            c.code.toLowerCase() === opts.category!.toLowerCase() ||
            c.name.toLowerCase() === opts.category!.toLowerCase(),
        )
      : undefined) ??
    categorySummaries.find((c) => c.groupMatches > 0 || c.koMatches > 0) ??
    categorySummaries[0] ??
    null;

  if (!targetCat) {
    return {
      tournament: { slug: t.slug, name: t.name, mode: t.mode, venue: t.venue, tablesCount: t.tablesCount },
      categories: [],
      selectedCategory: null,
      directSeeds: [],
      groups: [],
      bracketRounds: [],
      teamTies: [],
    };
  }

  // Fetch category-scoped groups, members, entries, teams, matches in parallel
  const [groupRows, entryRows, teamRows, catMatches] = await Promise.all([
    db
      .select()
      .from(groups)
      .where(and(eq(groups.tournamentId, t.id), eq(groups.categoryId, targetCat.id)))
      .orderBy(asc(groups.groupNum)),
    db
      .select({
        id: entries.id,
        entryCode: entries.entryCode,
        playerId: entries.playerId,
        clubId: entries.clubId,
        seed: entries.seed,
      })
      .from(entries)
      .where(and(eq(entries.tournamentId, t.id), eq(entries.categoryId, targetCat.id))),
    db
      .select({
        id: teamRosters.id,
        teamCode: teamRosters.teamCode,
        name: teamRosters.name,
        clubId: teamRosters.clubId,
        seed: teamRosters.seed,
      })
      .from(teamRosters)
      .where(and(eq(teamRosters.tournamentId, t.id), eq(teamRosters.categoryId, targetCat.id))),
    db
      .select()
      .from(matches)
      .where(and(eq(matches.tournamentId, t.id), eq(matches.categoryId, targetCat.id)))
      .orderBy(asc(matches.roundNum), asc(matches.matchInRound), asc(matches.matchCode)),
  ]);

  const gIds = groupRows.map((g) => g.id);
  const pIds = [...new Set(entryRows.map((e) => e.playerId))];
  const cIds = [
    ...new Set([
      ...entryRows.map((e) => e.clubId),
      ...teamRows.map((tm) => tm.clubId),
    ].filter((x): x is string => Boolean(x))),
  ];
  const tieIds = catMatches.filter((m) => m.matchKind === "TEAM_TIE").map((m) => m.id);

  const [gmRows, pRows, cRows, rubberRows, lineupRows] = await Promise.all([
    gIds.length > 0 ? db.select().from(groupMembers).where(inArray(groupMembers.groupId, gIds)) : Promise.resolve([]),
    pIds.length > 0 ? db.select({ id: players.id, fullName: players.fullName }).from(players).where(inArray(players.id, pIds)) : Promise.resolve([]),
    cIds.length > 0 ? db.select({ id: clubs.id, canonicalName: clubs.canonicalName }).from(clubs).where(inArray(clubs.id, cIds)) : Promise.resolve([]),
    tieIds.length > 0 ? db.select().from(rubbers).where(inArray(rubbers.matchId, tieIds)).orderBy(asc(rubbers.rubberOrder)) : Promise.resolve([]),
    tieIds.length > 0 ? db.select().from(tieLineups).where(inArray(tieLineups.matchId, tieIds)) : Promise.resolve([]),
  ]);

  const pById = new Map(pRows.map((p) => [p.id, p.fullName]));
  const cById = new Map(cRows.map((c) => [c.id, c.canonicalName]));
  const eById = new Map(entryRows.map((e) => [e.id, e]));
  const tmById = new Map(teamRows.map((tm) => [tm.id, tm]));
  const matchCodeById = new Map(catMatches.map((m) => [m.id, m.matchCode]));

  const resolveSide = (m: typeof catMatches[number], side: 1 | 2) => {
    if (m.matchKind === "TEAM_TIE") {
      const tid = side === 1 ? m.teamAId : m.teamXId;
      const tm = tid ? tmById.get(tid) : undefined;
      return {
        name: tm?.name ?? (side === 1 ? m.p1LabelOverride : m.p2LabelOverride) ?? "TBD",
        club: tm?.clubId ? (cById.get(tm.clubId) ?? "") : "",
        seed: tm?.seed ?? null,
      };
    }
    const eid = side === 1 ? m.p1EntryId : m.p2EntryId;
    const en = eid ? eById.get(eid) : undefined;
    return {
      name: en ? (pById.get(en.playerId) ?? en.entryCode) : ((side === 1 ? m.p1LabelOverride : m.p2LabelOverride) ?? "TBD"),
      club: en?.clubId ? (cById.get(en.clubId) ?? "") : "",
      seed: en?.seed ?? null,
    };
  };

  const formatMatchCard = (m: typeof catMatches[number]) => {
    const p1 = resolveSide(m, 1);
    const p2 = resolveSide(m, 2);
    return {
      id: m.matchCode,
      stage: m.stage,
      roundNum: m.roundNum,
      roundLabel: m.roundLabel,
      drawRef: m.drawRef ?? "",
      tableNo: m.tableNo,
      scheduledTime: m.scheduledTime?.toISOString() ?? null,
      status: m.status,
      rawScore: m.rawScore,
      p1Name: p1.name,
      p1Club: p1.club,
      p1Seed: p1.seed,
      p2Name: p2.name,
      p2Club: p2.club,
      p2Seed: p2.seed,
      p1Games: m.p1Games,
      p2Games: m.p2Games,
      winnerSide: m.winnerSide,
      nextMatchId: m.nextMatchId ? (matchCodeById.get(m.nextMatchId) ?? null) : null,
      nextSide: m.nextSide,
    };
  };

  const directSeeds = catMatches
    .filter((m) => m.status === "DIRECT_SEED")
    .map((m) => {
      const p1 = resolveSide(m, 1);
      return {
        id: m.matchCode,
        name: p1.name,
        club: p1.club,
        seed: p1.seed,
      };
    })
    .sort((a, b) => (a.seed ?? 999) - (b.seed ?? 999));

  const groupViews = groupRows.map((g) => {
    const standings = gmRows
      .filter((m) => m.groupId === g.id)
      .sort((a, b) => (a.position ?? a.drawOrder) - (b.position ?? b.drawOrder))
      .map((m) => {
        const en = m.entryId ? eById.get(m.entryId) : undefined;
        const tm = m.teamRosterId ? tmById.get(m.teamRosterId) : undefined;
        const clubId = en?.clubId ?? tm?.clubId;
        return {
          name: en ? (pById.get(en.playerId) ?? en.entryCode) : (tm?.name ?? "TBD"),
          club: clubId ? (cById.get(clubId) ?? "") : "",
          seed: m.seedInGroup ?? en?.seed ?? tm?.seed ?? null,
          played: m.played,
          won: m.won,
          lost: m.lost,
          gamesFor: m.gamesFor,
          gamesAgainst: m.gamesAgainst,
          gameRatio: Number(m.gameRatio ?? 0),
          pointsFor: m.pointsFor,
          pointsAgainst: m.pointsAgainst,
          pointsRatio: Number(m.pointsRatio ?? 0),
          standingsPts: m.standingsPts,
          position: m.position ?? m.drawOrder,
          qualTag: m.qualTag,
        };
      });

    const gMatches = catMatches
      .filter((m) => m.groupId === g.id)
      .map(formatMatchCard);

    return {
      id: g.id,
      groupNum: g.groupNum,
      groupLetter: g.groupLetter,
      stage: g.stage,
      qualifiersCount: g.qualifiersCount,
      standings,
      matches: gMatches,
    };
  });

  const koMatches = catMatches
    .filter((m) => m.status !== "DIRECT_SEED" && (m.stage === "DIRECT_KO" || m.stage === "STAGE_2_KO" || m.stage === "TEAM_KO" || m.stage === "PLAYOFF_3RD"))
    .map(formatMatchCard);

  const roundsMap = new Map<string, { roundNum: number; roundLabel: string; matches: typeof koMatches }>();
  for (const m of koMatches) {
    const key = `${m.roundNum}|${m.roundLabel}`;
    if (!roundsMap.has(key)) {
      roundsMap.set(key, { roundNum: m.roundNum, roundLabel: m.roundLabel, matches: [] });
    }
    roundsMap.get(key)!.matches.push(m);
  }
  const bracketRounds = [...roundsMap.values()].sort((a, b) => a.roundNum - b.roundNum);

  const teamTies = catMatches
    .filter((m) => m.matchKind === "TEAM_TIE")
    .map((m) => {
      const p1 = resolveSide(m, 1);
      const p2 = resolveSide(m, 2);
      return {
        tieId: m.matchCode,
        stage: m.stage,
        roundLabel: m.roundLabel,
        teamAName: p1.name,
        teamXName: p2.name,
        score: `${m.p1Games}-${m.p2Games}`,
        status: m.status,
        tableNo: m.tableNo,
        lineupAStatus: lineupRows.find((l) => l.matchId === m.id && l.side === "A")?.status ?? "DRAFT",
        lineupXStatus: lineupRows.find((l) => l.matchId === m.id && l.side === "X")?.status ?? "DRAFT",
        rubbers: rubberRows
          .filter((r) => r.matchId === m.id)
          .map((r) => ({
            code: r.rubberCode,
            label: r.pairingLabel,
            rawScore: r.rawScore,
            status: r.isDead ? "DEAD" : r.status,
            isDead: r.isDead,
            winnerSide: r.winnerSide,
          })),
      };
    });

  return {
    tournament: {
      slug: t.slug,
      name: t.name,
      mode: t.mode,
      venue: t.venue,
      tablesCount: t.tablesCount,
    },
    categories: categorySummaries,
    selectedCategory: targetCat,
    directSeeds,
    groups: groupViews,
    bracketRounds,
    teamTies,
  };
}

// ============================================================================
// 6. Full Consistent DB Snapshot for Archive ZIP Export
// ============================================================================

export async function buildTournamentSnapshotFromDb(
  db: Database,
  tournamentSlug: string,
) {
  const [t] = await db
    .select()
    .from(tournaments)
    .where(eq(tournaments.slug, tournamentSlug))
    .limit(1);
  if (!t) throw httpError(`Tournament "${tournamentSlug}" not found.`, 404);

  const [catRows, entryRows, teamRows, groupRows, drawRows, matchRows, pressRows, auditRows, txRows] =
    await Promise.all([
      db.select().from(categories).where(eq(categories.tournamentId, t.id)),
      db.select().from(entries).where(eq(entries.tournamentId, t.id)),
      db.select().from(teamRosters).where(eq(teamRosters.tournamentId, t.id)),
      db.select().from(groups).where(eq(groups.tournamentId, t.id)),
      db.select().from(draws).where(eq(draws.tournamentId, t.id)),
      db.select().from(matches).where(eq(matches.tournamentId, t.id)),
      db.select().from(pressResults).where(eq(pressResults.tournamentId, t.id)),
      db.select().from(scoreAuditLogs).where(eq(scoreAuditLogs.tournamentId, t.id)),
      db.select().from(paymentTransactions).where(eq(paymentTransactions.tournamentId, t.id)),
    ]);

  const pIds = [...new Set(entryRows.map((e) => e.playerId))];
  const cIds = [...new Set([...entryRows.map((e) => e.clubId), ...teamRows.map((tm) => tm.clubId)].filter((x): x is string => Boolean(x)))];
  const mTieIds = matchRows.filter((m) => m.matchKind === "TEAM_TIE").map((m) => m.id);
  const gIds = groupRows.map((g) => g.id);

  const [pRows, cRows, gmRows, rbRows] = await Promise.all([
    pIds.length > 0 ? db.select().from(players).where(inArray(players.id, pIds)) : Promise.resolve([]),
    cIds.length > 0 ? db.select().from(clubs).where(inArray(clubs.id, cIds)) : Promise.resolve([]),
    gIds.length > 0 ? db.select().from(groupMembers).where(inArray(groupMembers.groupId, gIds)) : Promise.resolve([]),
    mTieIds.length > 0 ? db.select().from(rubbers).where(inArray(rubbers.matchId, mTieIds)) : Promise.resolve([]),
  ]);

  const catById = new Map(catRows.map((c) => [c.id, c.name]));
  const pById = new Map(pRows.map((p) => [p.id, p]));
  const cById = new Map(cRows.map((c) => [c.id, c.canonicalName]));
  const txByEntryId = new Map<string, string[]>();
  for (const tx of txRows) {
    if (!tx.entryId) continue;
    if (!txByEntryId.has(tx.entryId)) txByEntryId.set(tx.entryId, []);
    txByEntryId.get(tx.entryId)!.push(tx.referenceCode);
  }

  return {
    exportedAt: new Date().toISOString(),
    source: "supabase-postgres",
    tournament: t,
    categories: catRows,
    entries: entryRows.map((e) => ({
      entryCode: e.entryCode,
      playerName: pById.get(e.playerId)?.fullName ?? e.entryCode,
      categoryName: catById.get(e.categoryId) ?? "",
      clubCanonical: e.clubId ? (cById.get(e.clubId) ?? "Independent") : "Independent",
      seed: e.seed,
      phone: pById.get(e.playerId)?.phone ?? "",
      dobIso: pById.get(e.playerId)?.dob ?? null,
      feeInr: e.feeInr,
      paidStatus: e.paidStatus,
      entryStatus: e.entryStatus,
      txRefs: txByEntryId.get(e.id) ?? [],
      warnings: e.eligibilityWarnings,
    })),
    teams: teamRows.map((tm) => ({
      teamCode: tm.teamCode,
      name: tm.name,
      category: catById.get(tm.categoryId) ?? "",
      clubCanonical: tm.clubId ? (cById.get(tm.clubId) ?? "Independent") : "Independent",
      seed: tm.seed,
      eligibilityStatus: tm.eligibilityStatus,
    })),
    groups: groupRows,
    groupMembers: gmRows,
    draws: drawRows,
    matches: matchRows.map((m) => ({
      matchCode: m.matchCode,
      category: catById.get(m.categoryId) ?? "",
      stage: m.stage,
      roundLabel: m.roundLabel,
      tableNo: m.tableNo,
      status: m.status,
      rawScore: m.rawScore,
      p1Games: m.p1Games,
      p2Games: m.p2Games,
      winnerSide: m.winnerSide,
      drawRef: m.drawRef,
      version: m.version,
    })),
    rubbers: rbRows,
    pressResults: pressRows,
    auditLogs: auditRows,
  };
}
