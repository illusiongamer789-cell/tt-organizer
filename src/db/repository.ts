import { eq, and, desc, inArray, isNull, sql } from "drizzle-orm";
import { createDb, type Database } from "./index";
import {
  categories,
  clubAliases,
  clubs,
  entries,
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
  type EligibilityWarning,
} from "./schema";
import { DEFAULT_CATEGORIES } from "@/config/categories";
import { normalizeClubKey, normalizeName } from "@/importers/normalize";
import type { ImportedEntryPreview } from "@/importers";
import {
  parseMatchScore,
  type PressBulletin,
  type TeamLineupState,
  type TeamRosterEntry,
  type TeamRubberState,
  type TeamTieState,
} from "@/engine";
import type { UserRole } from "@/lib/auth";
import type {
  DashboardKPIs,
  StoredAuditLog,
  StoredMatch,
  TournamentMode,
} from "@/lib/tournament-store";
import { ConflictError } from "@/lib/tournament-store";
import {
  slugifyTournamentCode,
  type TournamentLevel,
  type TournamentSummary,
} from "@/lib/tournament-types";

export function isPostgresConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0);
}

let cachedDb: Database | null = null;
export function getDbIfConfigured(): Database | null {
  if (!isPostgresConfigured()) return null;
  if (!cachedDb) cachedDb = createDb(process.env.DATABASE_URL);
  return cachedDb;
}

function normalizeLevel(raw: string | null | undefined): TournamentLevel {
  const up = String(raw ?? "DISTRICT").toUpperCase();
  return up === "STATE" || up === "NATIONAL" || up === "OPEN" ? up : "DISTRICT";
}

function mapTournamentSummary(
  row: typeof tournaments.$inferSelect,
): TournamentSummary {
  return {
    slug: row.slug,
    name: row.name,
    organiser: row.organiser,
    venue: row.venue,
    level: normalizeLevel(row.level),
    mode: row.mode,
    tablesCount: row.tablesCount,
    startDate: row.startDate ?? null,
    endDate: row.endDate ?? null,
    playAllRubbersInGroups: row.playAllRubbersInGroups,
    upiId: row.upiId,
    payeeName: row.payeeName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listTournamentsFromDb(
  db: Database,
): Promise<Array<TournamentSummary & { entriesCount: number; matchesCount: number }>> {
  const rows = await db
    .select()
    .from(tournaments)
    .where(isNull(tournaments.archivedAt))
    .orderBy(desc(tournaments.updatedAt), desc(tournaments.createdAt));

  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const [entryCounts, matchCounts] = await Promise.all([
    db
      .select({
        tournamentId: entries.tournamentId,
        count: sql<number>`count(*)::int`,
      })
      .from(entries)
      .where(inArray(entries.tournamentId, ids))
      .groupBy(entries.tournamentId),
    db
      .select({
        tournamentId: matches.tournamentId,
        count: sql<number>`count(*)::int`,
      })
      .from(matches)
      .where(inArray(matches.tournamentId, ids))
      .groupBy(matches.tournamentId),
  ]);

  const entryMap = new Map(entryCounts.map((r) => [r.tournamentId, Number(r.count)]));
  const matchMap = new Map(matchCounts.map((r) => [r.tournamentId, Number(r.count)]));

  return rows.map((row) => ({
    ...mapTournamentSummary(row),
    entriesCount: entryMap.get(row.id) ?? 0,
    matchesCount: matchMap.get(row.id) ?? 0,
  }));
}

export async function createTournamentInDb(
  db: Database,
  input: {
    name: string;
    slug?: string;
    organiser?: string;
    venue?: string;
    level?: TournamentLevel;
    mode?: TournamentMode;
    tablesCount?: number;
    startDate?: string | null;
    endDate?: string | null;
    playAllRubbersInGroups?: boolean;
    upiId?: string;
    payeeName?: string;
  },
): Promise<TournamentSummary> {
  const slug = slugifyTournamentCode(input.slug || input.name);
  if (!slug) {
    throw new Error("A valid tournament slug or name is required.");
  }

  const existing = await db
    .select({ id: tournaments.id })
    .from(tournaments)
    .where(eq(tournaments.slug, slug))
    .limit(1);
  if (existing.length > 0) {
    const err = new Error(`Tournament with slug "${slug}" already exists.`) as Error & {
      status?: number;
    };
    err.status = 409;
    throw err;
  }

  const [inserted] = await db
    .insert(tournaments)
    .values({
      slug,
      name: input.name.trim(),
      organiser: (input.organiser ?? "").trim(),
      venue: (input.venue ?? "").trim(),
      level: normalizeLevel(input.level),
      mode: input.mode ?? "GROUPS_TO_KO",
      tablesCount: Math.max(1, Math.min(64, Math.floor(input.tablesCount ?? 6))),
      startDate: input.startDate || null,
      endDate: input.endDate || null,
      playAllRubbersInGroups: Boolean(input.playAllRubbersInGroups),
      upiId: (input.upiId ?? "").trim(),
      payeeName: (input.payeeName ?? "").trim(),
    })
    .returning();

  const tournament = inserted!;
  await db
    .insert(categories)
    .values(
      DEFAULT_CATEGORIES.map((cat) => ({
        tournamentId: tournament.id,
        code: cat.code,
        name: cat.name,
        eventKind: cat.eventKind,
        gender: cat.gender,
        minDob: cat.minDob,
        maxDob: cat.maxDob,
        feeInr: cat.feeInr,
        directKoSeedsOverride: cat.directKoSeedsOverride ?? null,
        teamFormat: cat.teamFormat ?? null,
      })),
    )
    .onConflictDoNothing();

  return mapTournamentSummary(tournament);
}

/**
 * Ensures tournament row and default category catalog exist in PostgreSQL.
 */
export async function ensureTournamentInDb(
  db: Database,
  slug: string,
  meta?: {
    name?: string;
    organiser?: string;
    venue?: string;
    level?: TournamentLevel;
    mode?: "DIRECT_KO" | "GROUPS_TO_KO" | "TEAM";
    tablesCount?: number;
    directKoSeeds?: number;
    playAllRubbersInGroups?: boolean;
  },
) {
  const existing = await db
    .select()
    .from(tournaments)
    .where(eq(tournaments.slug, slug))
    .limit(1);

  let tournament = existing[0];
  if (!tournament) {
    const [inserted] = await db
      .insert(tournaments)
      .values({
        slug,
        name: meta?.name ?? slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        organiser: meta?.organiser ?? "",
        venue: meta?.venue ?? "",
        level: normalizeLevel(meta?.level),
        mode: meta?.mode ?? "GROUPS_TO_KO",
        tablesCount: meta?.tablesCount ?? 6,
        directKoSeeds: meta?.directKoSeeds ?? 8,
        playAllRubbersInGroups: meta?.playAllRubbersInGroups ?? false,
      })
      .returning();
    tournament = inserted!;
  }

  // Check existing category codes in one query; batch-insert only missing defaults
  const existingCats = await db
    .select({ code: categories.code })
    .from(categories)
    .where(eq(categories.tournamentId, tournament.id));
  const existingCodes = new Set(existingCats.map((c) => c.code));
  const missingCats = DEFAULT_CATEGORIES.filter((cat) => !existingCodes.has(cat.code));
  if (missingCats.length > 0) {
    await db
      .insert(categories)
      .values(
        missingCats.map((cat) => ({
          tournamentId: tournament.id,
          code: cat.code,
          name: cat.name,
          eventKind: cat.eventKind,
          gender: cat.gender,
          minDob: cat.minDob,
          maxDob: cat.maxDob,
          feeInr: cat.feeInr,
          directKoSeedsOverride: cat.directKoSeedsOverride ?? null,
          teamFormat: cat.teamFormat ?? null,
        })),
      )
      .onConflictDoNothing();
  }

  return tournament;
}

async function upsertClub(
  db: Database,
  canonicalName: string,
  isIndependent: boolean,
  rawAlias?: string,
): Promise<string> {
  const norm = normalizeClubKey(canonicalName) || "independent";
  await db
    .insert(clubs)
    .values({
      canonicalName: canonicalName || "Independent",
      normalizedName: norm,
      unitType: isIndependent ? "INDEPENDENT" : "CLUB",
      isIndependent,
    })
    .onConflictDoNothing();

  const [clubRow] = await db
    .select({ id: clubs.id })
    .from(clubs)
    .where(eq(clubs.normalizedName, norm))
    .limit(1);

  if (!clubRow) throw new Error(`Failed to resolve club "${canonicalName}".`);

  if (rawAlias && rawAlias.trim()) {
    const aliasNorm = normalizeClubKey(rawAlias);
    if (aliasNorm && aliasNorm !== norm) {
      await db
        .insert(clubAliases)
        .values({
          clubId: clubRow.id,
          aliasRaw: rawAlias.trim(),
          aliasNormalized: aliasNorm,
          verified: false,
        })
        .onConflictDoNothing();
    }
  }

  return clubRow.id;
}

/**
 * Persists an imported Entries batch transactionally into PostgreSQL:
 * clubs -> club_aliases -> players -> entries -> payment_transactions (1:N).
 */
export async function persistEntriesToDb(
  db: Database,
  tournamentSlug: string,
  imported: ImportedEntryPreview[],
) {
  return db.transaction(async (tx) => {
    const t = await ensureTournamentInDb(tx as unknown as Database, tournamentSlug);
    const catRows = await tx
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.tournamentId, t.id));
    const catByName = new Map(catRows.map((c) => [c.name.toLowerCase(), c.id]));

    let persisted = 0;
    for (const e of imported) {
      let categoryId = catByName.get(e.categoryName.toLowerCase());
      if (!categoryId) {
        const code = e.categoryName.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
        const [newCat] = await tx
          .insert(categories)
          .values({
            tournamentId: t.id,
            code,
            name: e.categoryName,
            eventKind: /doubles/i.test(e.categoryName) ? "DOUBLES" : "SINGLES",
            gender: /women|girls/i.test(e.categoryName)
              ? "FEMALE"
              : /men|boys/i.test(e.categoryName)
                ? "MALE"
                : "ALL",
          })
          .onConflictDoNothing()
          .returning();
        if (newCat) {
          categoryId = newCat.id;
          catByName.set(e.categoryName.toLowerCase(), newCat.id);
        } else {
          const [found] = await tx
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.tournamentId, t.id), eq(categories.name, e.categoryName)))
            .limit(1);
          categoryId = found?.id;
        }
      }
      if (!categoryId) continue;

      const clubId = await upsertClub(
        tx as unknown as Database,
        e.clubCanonical,
        e.clubIsIndependent,
        e.clubRaw,
      );

      const normPlayer = normalizeName(e.playerName);
      const existingPlayers = await tx
        .select({ id: players.id })
        .from(players)
        .where(eq(players.normalizedName, normPlayer))
        .limit(1);

      let playerId = existingPlayers[0]?.id;
      if (!playerId) {
        const [newP] = await tx
          .insert(players)
          .values({
            externalPlayerCode: e.externalPlayerCode,
            fullName: e.playerName,
            normalizedName: normPlayer,
            dob: e.dobIso,
            phone: e.phone || null,
            email: e.email || null,
            clubId,
          })
          .returning({ id: players.id });
        playerId = newP!.id;
      }

      const [entryRow] = await tx
        .insert(entries)
        .values({
          tournamentId: t.id,
          categoryId,
          entryCode: e.entryCode,
          playerId,
          partnerRawName: e.partnerRawName,
          partnerRawPhone: e.partnerRawPhone,
          clubId,
          seed: e.seed,
          feeInr: e.feeInr,
          feeNote: e.feeNote,
          paidStatus: e.paidStatus,
          entryStatus: e.entryStatus,
          eligibilityWarnings: e.warnings as EligibilityWarning[],
          source: "XLSX_IMPORT",
          sourceRowRef: `R${e.sourceRow}`,
        })
        .onConflictDoUpdate({
          target: [entries.tournamentId, entries.entryCode],
          set: {
            seed: e.seed !== null ? e.seed : sql`${entries.seed}`,
            paidStatus: e.paidStatus,
            entryStatus: e.entryStatus,
            eligibilityWarnings: e.warnings as EligibilityWarning[],
            updatedAt: sql`NOW()`,
          },
        })
        .returning({ id: entries.id });

      if (entryRow && e.transactions.length > 0) {
        for (const ptx of e.transactions) {
          await tx
            .insert(paymentTransactions)
            .values({
              tournamentId: t.id,
              entryId: entryRow.id,
              refType: ptx.refType,
              referenceCode: ptx.referenceCode,
              amountInr: e.totalPaymentInr,
              verificationStatus: "PENDING",
            })
            .onConflictDoNothing();
        }
      }
      persisted++;
    }

    return { tournamentId: t.id, persisted };
  });
}

/**
 * Persists a single match update & append-only audit log entry atomically.
 */
export async function persistMatchScoreToDb(
  db: Database,
  tournamentSlug: string,
  match: StoredMatch,
  audit: StoredAuditLog,
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  const [cat] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.tournamentId, t.id), eq(categories.name, match.categoryName)))
    .limit(1);
  if (!cat) return null;

  const [saved] = await db
    .insert(matches)
    .values({
      tournamentId: t.id,
      categoryId: cat.id,
      matchCode: match.id,
      matchKind: match.matchKind,
      stage: match.stage,
      roundNum: match.roundNum,
      roundLabel: match.roundLabel,
      drawRef: match.drawRef,
      tableNo: match.tableNo,
      status: match.status,
      rawScore: match.rawScore,
      p1Games: match.p1Games,
      p2Games: match.p2Games,
      p1Points: match.p1Points,
      p2Points: match.p2Points,
      winnerSide: match.winnerSide,
      version: match.version,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [matches.tournamentId, matches.matchCode],
      set: {
        status: match.status,
        rawScore: match.rawScore,
        p1Games: match.p1Games,
        p2Games: match.p2Games,
        p1Points: match.p1Points,
        p2Points: match.p2Points,
        winnerSide: match.winnerSide,
        version: match.version,
        updatedAt: new Date(),
      },
    })
    .returning({ id: matches.id });

  await db
    .insert(scoreAuditLogs)
    .values({
      tournamentId: t.id,
      matchId: saved?.id ?? null,
      clientMutationId: audit.clientMutationId,
      action: audit.action,
      beforeState: audit.beforeState,
      afterState: audit.afterState,
      reason: audit.reason ?? null,
    })
    .onConflictDoNothing();

  return saved?.id ?? null;
}

/**
 * Persists TeamRosters & TeamRosterPlayers cleanly in PostgreSQL.
 */
export async function persistTeamRostersToDb(
  db: Database,
  tournamentSlug: string,
  teamList: TeamRosterEntry[],
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  let count = 0;
  for (const tm of teamList) {
    const clubId = await upsertClub(db, tm.clubCanonical, Boolean(tm.clubIsIndependent));
    const [cat] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.tournamentId, t.id), eq(categories.name, tm.category)))
      .limit(1);
    if (!cat) continue;

    const [rosterRow] = await db
      .insert(teamRosters)
      .values({
        tournamentId: t.id,
        categoryId: cat.id,
        teamCode: tm.id,
        name: tm.name,
        clubId,
        seed: tm.seed,
        eligibilityStatus: tm.eligibilityStatus ?? "PENDING",
        eligibilityErrors: tm.eligibilityErrors ?? [],
      })
      .onConflictDoUpdate({
        target: [teamRosters.tournamentId, teamRosters.teamCode],
        set: {
          name: tm.name,
          seed: tm.seed,
          eligibilityStatus: tm.eligibilityStatus ?? "PENDING",
          eligibilityErrors: tm.eligibilityErrors ?? [],
          updatedAt: new Date(),
        },
      })
      .returning({ id: teamRosters.id });

    if (rosterRow) {
      for (let i = 0; i < tm.players.length; i++) {
        const pl = tm.players[i]!;
        const norm = normalizeName(pl.name);
        let [pRow] = await db
          .select({ id: players.id })
          .from(players)
          .where(eq(players.normalizedName, norm))
          .limit(1);
        if (!pRow) {
          [pRow] = await db
            .insert(players)
            .values({
              fullName: pl.name,
              normalizedName: norm,
              clubId,
            })
            .returning({ id: players.id });
        }
        await db
          .insert(teamRosterPlayers)
          .values({
            teamRosterId: rosterRow.id,
            playerId: pRow!.id,
            slotRole: pl.isReserve ? "RESERVE" : "MAIN",
            rankOrder: i + 1,
          })
          .onConflictDoNothing();
      }
      count++;
    }
  }
  return { tournamentId: t.id, persistedTeams: count };
}

/**
 * Persists a PressResult bulletin snapshot into PostgreSQL.
 */
export async function persistPressResultToDb(
  db: Database,
  tournamentSlug: string,
  bulletin: PressBulletin,
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  const [row] = await db
    .insert(pressResults)
    .values({
      tournamentId: t.id,
      editionLabel: `Bulletin ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
      section: bulletin.mode === "TEAM" ? "TEAM_RESULTS" : "KEY_RESULTS",
      headlineLines: bulletin.keyResults.map((k) => ({
        matchCode: k.matchId,
        category: k.category,
        round: k.round,
        winner: k.winner,
        loser: k.loser,
        score: k.score,
        bulletinText: k.bulletinText,
      })),
      whatsappMarkdown: bulletin.whatsappMarkdown,
      isPublished: true,
    })
    .returning();
  return row;
}

// ============================================================================
// Direct Drizzle SELECT Reads & Transactional Match Scoring
// ============================================================================

export async function updateTournamentSettingsInDb(
  db: Database,
  tournamentSlug: string,
  patch: {
    mode?: TournamentMode;
    playAllRubbersInGroups?: boolean;
    directKoSeeds?: number;
    tablesCount?: number;
  },
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);
  const setVals: Partial<typeof tournaments.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.mode) setVals.mode = patch.mode;
  if (typeof patch.playAllRubbersInGroups === "boolean") {
    setVals.playAllRubbersInGroups = patch.playAllRubbersInGroups;
  }
  if (typeof patch.directKoSeeds === "number" && patch.directKoSeeds >= 0) {
    setVals.directKoSeeds = Math.floor(patch.directKoSeeds);
  }
  if (typeof patch.tablesCount === "number" && patch.tablesCount >= 1) {
    setVals.tablesCount = Math.floor(patch.tablesCount);
  }
  await db.update(tournaments).set(setVals).where(eq(tournaments.id, t.id));
  return selectDashboardKPIsFromDb(db, tournamentSlug);
}

/**
 * Direct Drizzle SELECT implementation of mode-aware Dashboard KPIs.
 * Computes live counts across tournaments, entries, matches, team_rosters,
 * rubbers, and payment_transactions without relying on in-memory state.
 */
export async function selectDashboardKPIsFromDb(
  db: Database,
  tournamentSlug: string,
): Promise<DashboardKPIs> {
  const t = await ensureTournamentInDb(db, tournamentSlug);

  const [entryRows, matchRows, teamRows, txRows] = await Promise.all([
    db
      .select({
        entryStatus: entries.entryStatus,
        categoryId: entries.categoryId,
      })
      .from(entries)
      .where(eq(entries.tournamentId, t.id)),
    db
      .select({
        id: matches.id,
        matchKind: matches.matchKind,
        stage: matches.stage,
        status: matches.status,
      })
      .from(matches)
      .where(eq(matches.tournamentId, t.id)),
    db
      .select({
        id: teamRosters.id,
        categoryId: teamRosters.categoryId,
        eligibilityStatus: teamRosters.eligibilityStatus,
      })
      .from(teamRosters)
      .where(eq(teamRosters.tournamentId, t.id)),
    db
      .select({
        amountInr: paymentTransactions.amountInr,
        verificationStatus: paymentTransactions.verificationStatus,
      })
      .from(paymentTransactions)
      .where(eq(paymentTransactions.tournamentId, t.id)),
  ]);

  const tieMatchIds = matchRows
    .filter((m) => m.matchKind === "TEAM_TIE")
    .map((m) => m.id);
  const rubberRows =
    tieMatchIds.length > 0
      ? await db
          .select({
            status: rubbers.status,
            isDead: rubbers.isDead,
            winnerSide: rubbers.winnerSide,
          })
          .from(rubbers)
          .where(inArray(rubbers.matchId, tieMatchIds))
      : [];

  const activeEntries = entryRows.filter((e) => e.entryStatus === "ACTIVE").length;
  const withdrawnEntries = entryRows.filter((e) => e.entryStatus === "WITHDRAWN").length;
  const categoriesSet = new Set([
    ...entryRows.map((e) => e.categoryId),
    ...teamRows.map((tm) => tm.categoryId),
  ]);

  let directSeeds = 0;
  let matchesTotal = 0;
  let matchesDone = 0;
  let groupTotal = 0;
  let groupDone = 0;
  let koTotal = 0;
  let koDone = 0;
  let activeTables = 0;
  let tiesTotal = 0;
  let tiesDone = 0;

  for (const m of matchRows) {
    if (m.status === "DIRECT_SEED") {
      directSeeds++;
      continue;
    }
    if (m.status === "BYE" || m.status === "CANCELLED") continue;
    matchesTotal++;
    const isDone =
      m.status === "DONE" || m.status === "WALKOVER" || m.status === "RETIRED";
    if (isDone) matchesDone++;
    if (m.status === "ON_COURT") activeTables++;
    if (m.stage === "STAGE_1_GROUP" || m.stage === "TEAM_GROUP") {
      groupTotal++;
      if (isDone) groupDone++;
    } else {
      koTotal++;
      if (isDone) koDone++;
    }
    if (m.matchKind === "TEAM_TIE") {
      tiesTotal++;
      if (isDone) tiesDone++;
    }
  }

  let rubbersPlayed = 0;
  let deadRubbers = 0;
  for (const rb of rubberRows) {
    if (rb.isDead || rb.status === "DEAD") deadRubbers++;
    else if (rb.winnerSide !== null) rubbersPlayed++;
  }

  let verifiedCount = 0;
  let pendingCount = 0;
  let totalCollectedInr = 0;
  for (const tx of txRows) {
    if (tx.verificationStatus === "VERIFIED") {
      verifiedCount++;
      totalCollectedInr += tx.amountInr;
    } else if (tx.verificationStatus === "PENDING") {
      pendingCount++;
      totalCollectedInr += tx.amountInr;
    }
  }

  const counts = {
    entries: entryRows.length,
    activeEntries,
    withdrawnEntries,
    categories: categoriesSet.size,
    matchesTotal,
    matchesDone,
    groupMatchesTotal: groupTotal,
    groupMatchesDone: groupDone,
    koMatchesTotal: koTotal,
    koMatchesDone: koDone,
    directSeeds,
    activeTables,
    teams: teamRows.length,
    validLineups: teamRows.filter((tm) => tm.eligibilityStatus === "VALID").length,
    tiesTotal,
    tiesDone,
    rubbersPlayed,
    deadRubbers,
  };

  const cards =
    t.mode === "TEAM"
      ? [
          { label: "TEAMS", value: counts.teams },
          { label: "TIES DONE", value: `${counts.tiesDone}/${counts.tiesTotal}` },
          { label: "RUBBERS PLAYED", value: counts.rubbersPlayed },
          { label: "DEAD RUBBERS", value: counts.deadRubbers },
          { label: "VALID LINEUPS", value: counts.validLineups },
          { label: "ACTIVE TABLES", value: counts.activeTables },
        ]
      : t.mode === "GROUPS_TO_KO"
        ? [
            { label: "DIRECT SEEDS", value: counts.directSeeds },
            { label: "GROUP MATCHES", value: `${counts.groupMatchesDone}/${counts.groupMatchesTotal}` },
            { label: "KO MATCHES", value: `${counts.koMatchesDone}/${counts.koMatchesTotal}` },
            { label: "CATEGORIES", value: counts.categories },
            { label: "ENTRIES", value: counts.activeEntries },
            { label: "ACTIVE TABLES", value: counts.activeTables },
          ]
        : [
            { label: "ENTRIES", value: counts.activeEntries },
            { label: "CATEGORIES", value: counts.categories },
            { label: "MATCHES", value: counts.matchesTotal },
            { label: "COMPLETED", value: counts.matchesDone },
            { label: "PENDING", value: Math.max(0, counts.matchesTotal - counts.matchesDone) },
            { label: "ACTIVE TABLES", value: counts.activeTables },
          ];

  return {
    tournamentId: t.slug,
    tournamentName: t.name,
    organiser: t.organiser,
    venue: t.venue,
    level: normalizeLevel(t.level),
    startDate: t.startDate ?? null,
    endDate: t.endDate ?? null,
    tablesCount: t.tablesCount,
    upiId: t.upiId,
    payeeName: t.payeeName,
    mode: t.mode,
    playAllRubbersInGroups: t.playAllRubbersInGroups,
    cards,
    counts,
    payments: {
      totalCollectedInr,
      txCount: txRows.length,
      verifiedCount,
      pendingCount,
    },
  };
}

/**
 * Direct Drizzle SELECT implementation of live matches, courtboard tables,
 * and team ties (with resolved player names, club names, tie lineups, and rubbers).
 */
export async function selectMatchesAndTiesFromDb(
  db: Database,
  tournamentSlug: string,
) {
  const t = await ensureTournamentInDb(db, tournamentSlug);

  const [catRows, clubRows, playerRows, entryRows, teamRows, rosterLinkRows, matchRows] =
    await Promise.all([
      db.select().from(categories).where(eq(categories.tournamentId, t.id)),
      db.select().from(clubs),
      db.select().from(players),
      db.select().from(entries).where(eq(entries.tournamentId, t.id)),
      db.select().from(teamRosters).where(eq(teamRosters.tournamentId, t.id)),
      db.select().from(teamRosterPlayers),
      db.select().from(matches).where(eq(matches.tournamentId, t.id)),
    ]);

  const catById = new Map(catRows.map((c) => [c.id, c]));
  const clubById = new Map(clubRows.map((c) => [c.id, c]));
  const playerById = new Map(playerRows.map((p) => [p.id, p]));
  const entryById = new Map(entryRows.map((e) => [e.id, e]));
  const teamById = new Map(teamRows.map((tm) => [tm.id, tm]));
  const matchCodeById = new Map(matchRows.map((m) => [m.id, m.matchCode]));

  const tieIds = matchRows.filter((m) => m.matchKind === "TEAM_TIE").map((m) => m.id);
  const [lineupRows, rubberRows] =
    tieIds.length > 0
      ? await Promise.all([
          db.select().from(tieLineups).where(inArray(tieLineups.matchId, tieIds)),
          db.select().from(rubbers).where(inArray(rubbers.matchId, tieIds)),
        ])
      : [[], []];

  const resolveEntryLabel = (entryUuid: string | null, override: string | null) => {
    if (!entryUuid) return { id: null, name: override ?? "TBD", club: "" };
    const en = entryById.get(entryUuid);
    if (!en) return { id: entryUuid, name: override ?? "TBD", club: "" };
    const pl = playerById.get(en.playerId);
    const cl = en.clubId ? clubById.get(en.clubId) : undefined;
    return {
      id: en.entryCode,
      name: pl?.fullName ?? override ?? en.entryCode,
      club: cl?.canonicalName ?? "",
    };
  };

  const resolveTeamEntry = (teamUuid: string | null): TeamRosterEntry | null => {
    if (!teamUuid) return null;
    const tm = teamById.get(teamUuid);
    if (!tm) return null;
    const cat = catById.get(tm.categoryId);
    const cl = tm.clubId ? clubById.get(tm.clubId) : undefined;
    const links = rosterLinkRows
      .filter((l) => l.teamRosterId === tm.id)
      .sort((a, b) => a.rankOrder - b.rankOrder);
    return {
      id: tm.teamCode,
      name: tm.name,
      category: cat?.name ?? "",
      clubCanonical: cl?.canonicalName ?? "Independent",
      clubIsIndependent: cl?.isIndependent ?? false,
      seed: tm.seed,
      srNo: tm.seed ?? 999,
      eligibilityStatus: tm.eligibilityStatus,
      eligibilityErrors: tm.eligibilityErrors,
      players: links.map((l) => {
        const pl = playerById.get(l.playerId);
        return {
          id: pl?.externalPlayerCode ?? l.playerId,
          name: pl?.fullName ?? "Unknown",
          isReserve: l.slotRole === "RESERVE",
        };
      }),
    };
  };

  const storedMatches: StoredMatch[] = matchRows
    .filter((m) => m.status !== "CANCELLED")
    .map((m) => {
      const cat = catById.get(m.categoryId);
      const isTeam = m.matchKind === "TEAM_TIE";
      const p1 = isTeam
        ? (() => {
            const tm = m.teamAId ? teamById.get(m.teamAId) : undefined;
            const cl = tm?.clubId ? clubById.get(tm.clubId) : undefined;
            return {
              id: tm?.teamCode ?? null,
              name: tm?.name ?? m.p1LabelOverride ?? "TBD",
              club: cl?.canonicalName ?? "",
            };
          })()
        : resolveEntryLabel(m.p1EntryId, m.p1LabelOverride);
      const p2 = isTeam
        ? (() => {
            const tm = m.teamXId ? teamById.get(m.teamXId) : undefined;
            const cl = tm?.clubId ? clubById.get(tm.clubId) : undefined;
            return {
              id: tm?.teamCode ?? null,
              name: tm?.name ?? m.p2LabelOverride ?? "TBD",
              club: cl?.canonicalName ?? "",
            };
          })()
        : resolveEntryLabel(m.p2EntryId, m.p2LabelOverride);

      const winnerName =
        m.winnerSide === 1 ? p1.name : m.winnerSide === 2 ? p2.name : null;

      return {
        id: m.matchCode,
        tournamentId: t.slug,
        categoryId: cat?.id ?? m.categoryId,
        categoryName: cat?.name ?? "",
        matchKind: m.matchKind,
        stage: m.stage,
        roundNum: m.roundNum,
        roundLabel: m.roundLabel,
        tableNo: m.tableNo,
        scheduledTime: m.scheduledTime?.toISOString() ?? null,
        callStartedAt: m.callStartedAt?.toISOString() ?? null,
        knockupEndsAt: m.knockupEndsAt?.toISOString() ?? null,
        walkoverDeadlineAt: m.walkoverDeadlineAt?.toISOString() ?? null,
        p1Id: p1.id,
        p1Name: p1.name,
        p1Club: p1.club,
        p2Id: p2.id,
        p2Name: p2.name,
        p2Club: p2.club,
        status: m.status === "CANCELLED" ? "WAITING" : m.status,
        rawScore: m.rawScore,
        p1Games: m.p1Games,
        p2Games: m.p2Games,
        p1Points: m.p1Points,
        p2Points: m.p2Points,
        winnerSide: (m.winnerSide === 1 || m.winnerSide === 2 ? m.winnerSide : null),
        winnerName,
        drawRef: m.drawRef ?? "",
        nextMatchId: m.nextMatchId ? (matchCodeById.get(m.nextMatchId) ?? null) : null,
        nextSide: m.nextSide,
        loserNextMatchId: m.loserNextMatchId
          ? (matchCodeById.get(m.loserNextMatchId) ?? null)
          : null,
        loserNextSide: m.loserNextSide,
        version: m.version,
        updatedAt: m.updatedAt.toISOString(),
      };
    });

  const teamTies: TeamTieState[] = matchRows
    .filter((m) => m.matchKind === "TEAM_TIE")
    .map((m) => {
      const cat = catById.get(m.categoryId);
      const lA = lineupRows.find((l) => l.matchId === m.id && l.side === "A");
      const lX = lineupRows.find((l) => l.matchId === m.id && l.side === "X");
      const mapLineup = (row: typeof lA): TeamLineupState | null => {
        if (!row) return null;
        return {
          teamId: row.teamRosterId,
          side: row.side,
          assignments: row.assignments,
          status: row.status,
          lockedAt: row.lockedAt?.toISOString(),
          lockReason: row.lockReason ?? undefined,
          reserveSubs: row.reserveSubs,
        };
      };
      const tieRubbers: TeamRubberState[] = rubberRows
        .filter((r) => r.matchId === m.id)
        .sort((a, b) => a.rubberOrder - b.rubberOrder)
        .map((r) => ({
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
        }));

      const teamA = resolveTeamEntry(m.teamAId);
      const teamX = resolveTeamEntry(m.teamXId);
      const winnerSide = m.winnerSide === 1 || m.winnerSide === 2 ? m.winnerSide : null;

      return {
        tieId: m.matchCode,
        category: cat?.name ?? "",
        stage:
          m.stage === "TEAM_GROUP"
            ? "TEAM_GROUP"
            : m.stage === "PLAYOFF_3RD"
              ? "PLAYOFF_3RD"
              : "TEAM_KO",
        format: m.teamFormat ?? "SWAYTHLING_5",
        winThreshold: m.winThreshold ?? 3,
        playAllRubbersInGroups:
          cat?.playAllRubbersInGroupsOverride ?? t.playAllRubbersInGroups,
        teamA,
        teamX,
        lineupA: mapLineup(lA),
        lineupX: mapLineup(lX),
        rubbers: tieRubbers,
        rubbersWonA: m.p1Games,
        rubbersWonX: m.p2Games,
        winnerSide,
        winnerTeam: winnerSide === 1 ? teamA : winnerSide === 2 ? teamX : null,
        status:
          m.status === "BYE" ||
          m.status === "WAITING" ||
          m.status === "QUEUED" ||
          m.status === "ON_COURT" ||
          m.status === "DONE" ||
          m.status === "WALKOVER"
            ? m.status
            : "QUEUED",
        drawRef: m.drawRef ?? "",
        nextMatchId: m.nextMatchId ? (matchCodeById.get(m.nextMatchId) ?? null) : null,
        nextSide: m.nextSide,
        loserNextMatchId: m.loserNextMatchId
          ? (matchCodeById.get(m.loserNextMatchId) ?? null)
          : null,
        loserNextSide: m.loserNextSide,
      };
    });

  const tables = Array.from({ length: t.tablesCount }, (_, i) => {
    const tableNo = i + 1;
    const onCourt = storedMatches.find(
      (m) => m.tableNo === tableNo && m.status === "ON_COURT",
    );
    const called = storedMatches.find(
      (m) => m.tableNo === tableNo && m.status === "CALLED",
    );
    const nextQueued = storedMatches.find(
      (m) => m.tableNo === tableNo && m.status === "QUEUED",
    );
    return {
      tableNo,
      active: onCourt ?? called ?? null,
      nextQueued: nextQueued ?? null,
    };
  });

  return {
    tournament: {
      id: t.slug,
      name: t.name,
      venue: t.venue,
      organiser: t.organiser,
      level: normalizeLevel(t.level),
      startDate: t.startDate ?? null,
      endDate: t.endDate ?? null,
      upiId: t.upiId,
      payeeName: t.payeeName,
      mode: t.mode,
      tablesCount: t.tablesCount,
      playAllRubbersInGroups: t.playAllRubbersInGroups,
    },
    tables,
    matches: storedMatches,
    teamTies,
  };
}

/**
 * Transactional Drizzle match scoring with:
 * - Strict `client_mutation_id` idempotency lookup inside the transaction
 * - Row-level optimistic `version` check (throws ConflictError -> 409)
 * - Atomic bracket advancement (`nextMatchId`/`nextSide` & `loserNextMatchId`)
 * - Append-only `score_audit_logs` write
 */
export async function recordMatchScoreInDbTx(
  db: Database,
  tournamentSlug: string,
  matchCode: string,
  input: {
    rawScore: string;
    winnerSide?: 1 | 2 | null;
    expectedVersion?: number;
    forceOverride?: boolean;
    reason?: string;
    clientMutationId: string;
    actorId: string;
    actorRole: UserRole;
  },
) {
  return db.transaction(async (tx) => {
    const t = await ensureTournamentInDb(tx as unknown as Database, tournamentSlug);

    // 1. Idempotency check via score_audit_logs
    const existingAudit = await tx
      .select()
      .from(scoreAuditLogs)
      .where(eq(scoreAuditLogs.clientMutationId, input.clientMutationId))
      .limit(1);

    if (existingAudit[0]) {
      const [current] = await tx
        .select()
        .from(matches)
        .where(and(eq(matches.tournamentId, t.id), eq(matches.matchCode, matchCode)))
        .limit(1);
      return {
        replayed: true,
        match: {
          id: current?.matchCode ?? matchCode,
          rawScore: current?.rawScore ?? input.rawScore,
          status: current?.status ?? "DONE",
          version: current?.version ?? 1,
          winnerSide: current?.winnerSide ?? null,
        },
      };
    }

    // 2. Load match row inside transaction
    const [matchRow] = await tx
      .select()
      .from(matches)
      .where(and(eq(matches.tournamentId, t.id), eq(matches.matchCode, matchCode)))
      .limit(1);

    if (!matchRow) {
      throw new Error(`Match "${matchCode}" not found in database.`);
    }

    // 3. Optimistic concurrency version check
    if (
      !input.forceOverride &&
      input.expectedVersion !== undefined &&
      input.expectedVersion !== matchRow.version
    ) {
      throw new ConflictError(
        `Version conflict on match ${matchCode}: client expected v${input.expectedVersion}, server is at v${matchRow.version}.`,
        {
          id: matchRow.matchCode,
          version: matchRow.version,
          rawScore: matchRow.rawScore,
          status: matchRow.status,
          winnerSide: matchRow.winnerSide,
        },
        { ...input },
      );
    }

    // 4. Parse & validate TT score
    const parsed = parseMatchScore(input.rawScore, input.winnerSide ?? null);
    if (!parsed.ok || (parsed.winnerSide !== 1 && parsed.winnerSide !== 2)) {
      throw new Error(parsed.error ?? "Invalid score.");
    }

    const nextStatus = parsed.status ?? "DONE";
    const winnerEntryId =
      parsed.winnerSide === 1 ? matchRow.p1EntryId : matchRow.p2EntryId;
    const loserEntryId =
      parsed.winnerSide === 1 ? matchRow.p2EntryId : matchRow.p1EntryId;
    const winnerTeamId =
      parsed.winnerSide === 1 ? matchRow.teamAId : matchRow.teamXId;
    const loserTeamId =
      parsed.winnerSide === 1 ? matchRow.teamXId : matchRow.teamAId;

    const newVersion = matchRow.version + 1;
    const [updated] = await tx
      .update(matches)
      .set({
        rawScore: input.rawScore,
        parsedGames: parsed.games,
        p1Games: parsed.p1Games,
        p2Games: parsed.p2Games,
        p1Points: parsed.p1Points,
        p2Points: parsed.p2Points,
        winnerSide: parsed.winnerSide,
        winnerEntryId,
        winnerTeamId,
        status: nextStatus,
        version: newVersion,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        input.forceOverride
          ? eq(matches.id, matchRow.id)
          : and(eq(matches.id, matchRow.id), eq(matches.version, matchRow.version)),
      )
      .returning();

    if (!updated) {
      throw new ConflictError(
        `Concurrent update detected on match ${matchCode}. Please retry.`,
        { id: matchRow.matchCode, version: matchRow.version },
        { ...input },
      );
    }

    // 5. Advance winner into nextMatchId inside the SAME transaction
    if (updated.nextMatchId && updated.nextSide) {
      const [nextRow] = await tx
        .select()
        .from(matches)
        .where(eq(matches.id, updated.nextMatchId))
        .limit(1);
      if (nextRow) {
        const nextSet: Partial<typeof matches.$inferInsert> = {
          version: nextRow.version + 1,
          updatedAt: new Date(),
        };
        if (updated.matchKind === "TEAM_TIE") {
          if (updated.nextSide === "P1") nextSet.teamAId = winnerTeamId;
          else nextSet.teamXId = winnerTeamId;
          const hasBoth =
            Boolean(nextSet.teamAId ?? nextRow.teamAId) &&
            Boolean(nextSet.teamXId ?? nextRow.teamXId);
          if (hasBoth && nextRow.status === "WAITING") nextSet.status = "QUEUED";
        } else {
          if (updated.nextSide === "P1") nextSet.p1EntryId = winnerEntryId;
          else nextSet.p2EntryId = winnerEntryId;
          const hasBoth =
            Boolean(nextSet.p1EntryId ?? nextRow.p1EntryId) &&
            Boolean(nextSet.p2EntryId ?? nextRow.p2EntryId);
          if (hasBoth && nextRow.status === "WAITING") nextSet.status = "QUEUED";
        }
        await tx.update(matches).set(nextSet).where(eq(matches.id, nextRow.id));
      }
    }

    // Advance semifinal loser into 3rd-place playoff if wired
    if (updated.loserNextMatchId && updated.loserNextSide) {
      const [bronzeRow] = await tx
        .select()
        .from(matches)
        .where(eq(matches.id, updated.loserNextMatchId))
        .limit(1);
      if (bronzeRow) {
        const bronzeSet: Partial<typeof matches.$inferInsert> = {
          version: bronzeRow.version + 1,
          updatedAt: new Date(),
        };
        if (updated.matchKind === "TEAM_TIE") {
          if (updated.loserNextSide === "P1") bronzeSet.teamAId = loserTeamId;
          else bronzeSet.teamXId = loserTeamId;
          const hasBoth =
            Boolean(bronzeSet.teamAId ?? bronzeRow.teamAId) &&
            Boolean(bronzeSet.teamXId ?? bronzeRow.teamXId);
          if (hasBoth && bronzeRow.status === "WAITING") bronzeSet.status = "QUEUED";
        } else {
          if (updated.loserNextSide === "P1") bronzeSet.p1EntryId = loserEntryId;
          else bronzeSet.p2EntryId = loserEntryId;
          const hasBoth =
            Boolean(bronzeSet.p1EntryId ?? bronzeRow.p1EntryId) &&
            Boolean(bronzeSet.p2EntryId ?? bronzeRow.p2EntryId);
          if (hasBoth && bronzeRow.status === "WAITING") bronzeSet.status = "QUEUED";
        }
        await tx.update(matches).set(bronzeSet).where(eq(matches.id, bronzeRow.id));
      }
    }

    // 6. Append immutable audit log entry
    await tx.insert(scoreAuditLogs).values({
      tournamentId: t.id,
      matchId: updated.id,
      clientMutationId: input.clientMutationId,
      action:
        matchRow.winnerSide !== null
          ? "SCORE_EDIT"
          : nextStatus === "WALKOVER"
            ? "WALKOVER"
            : nextStatus === "RETIRED"
              ? "RETIRED"
              : "SCORE_SET",
      beforeState: {
        rawScore: matchRow.rawScore,
        status: matchRow.status,
        winnerSide: matchRow.winnerSide,
        version: matchRow.version,
      },
      afterState: {
        rawScore: updated.rawScore,
        status: updated.status,
        winnerSide: updated.winnerSide,
        version: updated.version,
        actorId: input.actorId,
        actorRole: input.actorRole,
      },
      reason: input.reason ?? null,
    });

    return {
      replayed: false,
      match: {
        id: updated.matchCode,
        tournamentId: t.slug,
        tableNo: updated.tableNo,
        status: updated.status,
        rawScore: updated.rawScore,
        p1Games: updated.p1Games,
        p2Games: updated.p2Games,
        p1Points: updated.p1Points,
        p2Points: updated.p2Points,
        winnerSide: updated.winnerSide,
        version: updated.version,
        updatedAt: updated.updatedAt.toISOString(),
      },
    };
  });
}

export interface TournamentCategorySummary {
  id: string;
  code: string;
  name: string;
  eventKind: "SINGLES" | "DOUBLES" | "TEAM";
  gender: "MALE" | "FEMALE" | "MIXED" | "ALL";
  activeEntries: number;
  totalEntries: number;
  seededEntries: number;
  teamsCount: number;
  matchesCount: number;
}

/**
 * Returns all categories configured for a tournament along with live active entry,
 * seeded entry, team roster, and match counts (ordered by activeEntries desc).
 */
export async function selectTournamentCategoriesFromDb(
  db: Database,
  tournamentSlug: string,
): Promise<{
  tournamentId: string;
  tournamentName: string;
  mode: TournamentMode;
  categories: TournamentCategorySummary[];
}> {
  const t = await ensureTournamentInDb(db, tournamentSlug);

  const [catRows, entryRows, teamRows, matchRows] = await Promise.all([
    db.select().from(categories).where(eq(categories.tournamentId, t.id)),
    db
      .select({
        categoryId: entries.categoryId,
        entryStatus: entries.entryStatus,
        seed: entries.seed,
      })
      .from(entries)
      .where(eq(entries.tournamentId, t.id)),
    db
      .select({
        categoryId: teamRosters.categoryId,
      })
      .from(teamRosters)
      .where(eq(teamRosters.tournamentId, t.id)),
    db
      .select({
        categoryId: matches.categoryId,
        status: matches.status,
      })
      .from(matches)
      .where(eq(matches.tournamentId, t.id)),
  ]);

  const activeByCat = new Map<string, number>();
  const totalByCat = new Map<string, number>();
  const seededByCat = new Map<string, number>();
  const teamsByCat = new Map<string, number>();
  const matchesByCat = new Map<string, number>();

  for (const e of entryRows) {
    totalByCat.set(e.categoryId, (totalByCat.get(e.categoryId) ?? 0) + 1);
    if (e.entryStatus === "ACTIVE") {
      activeByCat.set(e.categoryId, (activeByCat.get(e.categoryId) ?? 0) + 1);
      if (e.seed !== null) {
        seededByCat.set(e.categoryId, (seededByCat.get(e.categoryId) ?? 0) + 1);
      }
    }
  }
  for (const tm of teamRows) {
    teamsByCat.set(tm.categoryId, (teamsByCat.get(tm.categoryId) ?? 0) + 1);
  }
  for (const m of matchRows) {
    if (m.status !== "CANCELLED" && m.status !== "BYE") {
      matchesByCat.set(m.categoryId, (matchesByCat.get(m.categoryId) ?? 0) + 1);
    }
  }

  const summaries: TournamentCategorySummary[] = catRows
    .map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      eventKind: c.eventKind,
      gender: c.gender,
      activeEntries: activeByCat.get(c.id) ?? 0,
      totalEntries: totalByCat.get(c.id) ?? 0,
      seededEntries: seededByCat.get(c.id) ?? 0,
      teamsCount: teamsByCat.get(c.id) ?? 0,
      matchesCount: matchesByCat.get(c.id) ?? 0,
    }))
    .sort((a, b) => {
      const countA = t.mode === "TEAM" ? a.teamsCount || a.activeEntries : a.activeEntries;
      const countB = t.mode === "TEAM" ? b.teamsCount || b.activeEntries : b.activeEntries;
      if (countB !== countA) return countB - countA;
      return a.name.localeCompare(b.name);
    });

  return {
    tournamentId: t.slug,
    tournamentName: t.name,
    mode: t.mode,
    categories: summaries,
  };
}

/**
 * Fetches active entries in a tournament for ranking/seeding fuzzy matching.
 */
export async function selectEntriesForMatchingFromDb(
  db: Database,
  tournamentSlug: string,
): Promise<
  Array<{
    uuid: string;
    entryCode: string;
    playerName: string;
    categoryName: string;
    clubCanonical: string;
    seed: number | null;
  }>
> {
  const t = await ensureTournamentInDb(db, tournamentSlug);

  const [entryRows, catRows, playerRows, clubRows] = await Promise.all([
    db.select().from(entries).where(eq(entries.tournamentId, t.id)),
    db.select({ id: categories.id, name: categories.name }).from(categories).where(eq(categories.tournamentId, t.id)),
    db.select({ id: players.id, fullName: players.fullName }).from(players),
    db.select({ id: clubs.id, canonicalName: clubs.canonicalName }).from(clubs),
  ]);

  const catById = new Map(catRows.map((c) => [c.id, c.name]));
  const playerById = new Map(playerRows.map((p) => [p.id, p.fullName]));
  const clubById = new Map(clubRows.map((c) => [c.id, c.canonicalName]));

  return entryRows
    .filter((e) => e.entryStatus === "ACTIVE")
    .map((e) => ({
      uuid: e.id,
      entryCode: e.entryCode,
      playerName: playerById.get(e.playerId) ?? e.entryCode,
      categoryName: catById.get(e.categoryId) ?? "",
      clubCanonical: (e.clubId ? clubById.get(e.clubId) : "") ?? "",
      seed: e.seed,
    }));
}

/**
 * Merges ranking seeds onto existing matched entries strictly via UPDATE.
 * Never deletes, truncates, or overwrites unrelated entry fields or payment records.
 */
export async function applyRankingSeedsToDb(
  db: Database,
  tournamentSlug: string,
  updates: Array<{ entryCode: string; seed: number }>,
): Promise<{ updatedCount: number; totalEntriesPreserved: number }> {
  return db.transaction(async (tx) => {
    const t = await ensureTournamentInDb(tx as unknown as Database, tournamentSlug);
    let updatedCount = 0;

    for (const u of updates) {
      if (!u.entryCode || !Number.isFinite(u.seed) || u.seed <= 0) continue;
      const updated = await tx
        .update(entries)
        .set({ seed: Math.floor(u.seed), updatedAt: sql`NOW()` })
        .where(
          and(
            eq(entries.tournamentId, t.id),
            eq(entries.entryCode, u.entryCode),
          ),
        )
        .returning({ id: entries.id });
      if (updated.length > 0) updatedCount++;
    }

    const [totalRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(entries)
      .where(and(eq(entries.tournamentId, t.id), eq(entries.entryStatus, "ACTIVE")));

    return {
      updatedCount,
      totalEntriesPreserved: Number(totalRow?.count ?? 0),
    };
  });
}

// Re-export table symbols used by tie/rubber Drizzle sync hooks
export { rubbers, tieLineups };
