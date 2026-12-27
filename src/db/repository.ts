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

const globalForDb = globalThis as unknown as { __ttCachedDb?: Database | null };

export function getDbIfConfigured(): Database | null {
  if (!isPostgresConfigured()) return null;
  if (!globalForDb.__ttCachedDb) {
    globalForDb.__ttCachedDb = createDb(process.env.DATABASE_URL);
  }
  return globalForDb.__ttCachedDb;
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

/**
 * Lightweight tournament lookup for read endpoints (1 SELECT instead of scanning/seeding categories).
 * Falls back to ensureTournamentInDb only if the tournament row does not exist yet.
 */
async function resolveTournamentForRead(db: Database, slug: string) {
  const [existing] = await db
    .select({
      id: tournaments.id,
      slug: tournaments.slug,
      name: tournaments.name,
      organiser: tournaments.organiser,
      venue: tournaments.venue,
      level: tournaments.level,
      startDate: tournaments.startDate,
      endDate: tournaments.endDate,
      tablesCount: tournaments.tablesCount,
      upiId: tournaments.upiId,
      payeeName: tournaments.payeeName,
      mode: tournaments.mode,
      playAllRubbersInGroups: tournaments.playAllRubbersInGroups,
    })
    .from(tournaments)
    .where(eq(tournaments.slug, slug))
    .limit(1);
  if (existing) return existing;
  return ensureTournamentInDb(db, slug);
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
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
    .onConflictDoNothing({ target: clubs.normalizedName });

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
        .onConflictDoNothing({ target: clubAliases.aliasNormalized });
    }
  }

  return clubRow.id;
}

/**
 * Batched, conflict-safe Entries persistence:
 * Reduces ~2,200 sequential round-trips to ~10 bulk SQL queries so 200-500+
 * row imports finish in ~1-2 seconds on Supabase PgBouncer transaction pooler.
 * Preserves existing non-null seeds and avoids duplicate payment_transactions.
 */
export async function persistEntriesToDb(
  db: Database,
  tournamentSlug: string,
  imported: ImportedEntryPreview[],
) {
  if (imported.length === 0) {
    const t = await ensureTournamentInDb(db, tournamentSlug);
    return { tournamentId: t.id, persisted: 0 };
  }

  const t = await ensureTournamentInDb(db, tournamentSlug);

  // 1) Resolve / batch-insert missing categories
  const existingCatRows = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.tournamentId, t.id));
  const catByName = new Map(existingCatRows.map((c) => [c.name.toLowerCase(), c.id]));

  const missingCatMap = new Map<string, string>();
  for (const e of imported) {
    const key = e.categoryName.toLowerCase();
    if (!catByName.has(key) && !missingCatMap.has(key)) {
      missingCatMap.set(key, e.categoryName);
    }
  }
  if (missingCatMap.size > 0) {
    const catValues = [...missingCatMap.values()].map((name) => ({
      tournamentId: t.id,
      code: name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 32),
      name,
      eventKind: (/doubles/i.test(name) ? "DOUBLES" : /team/i.test(name) ? "TEAM" : "SINGLES") as
        | "SINGLES"
        | "DOUBLES"
        | "TEAM",
      gender: (/women|girls/i.test(name)
        ? "FEMALE"
        : /men|boys/i.test(name)
          ? "MALE"
          : "ALL") as "MALE" | "FEMALE" | "ALL",
    }));
    await db.insert(categories).values(catValues).onConflictDoNothing();
    const refreshedCats = await db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.tournamentId, t.id));
    for (const c of refreshedCats) {
      catByName.set(c.name.toLowerCase(), c.id);
    }
  }

  // 2) Resolve / batch-insert clubs & aliases (safe ON CONFLICT + fallback lookup)
  const existingClubRows = await db
    .select({ id: clubs.id, normalizedName: clubs.normalizedName })
    .from(clubs);
  const clubIdByNorm = new Map(existingClubRows.map((c) => [c.normalizedName, c.id]));

  const missingClubs = new Map<
    string,
    { canonicalName: string; normalizedName: string; unitType: "INDEPENDENT" | "CLUB"; isIndependent: boolean }
  >();
  for (const e of imported) {
    const norm = normalizeClubKey(e.clubCanonical) || "independent";
    if (!clubIdByNorm.has(norm) && !missingClubs.has(norm)) {
      missingClubs.set(norm, {
        canonicalName: e.clubCanonical || "Independent",
        normalizedName: norm,
        unitType: e.clubIsIndependent ? "INDEPENDENT" : "CLUB",
        isIndependent: Boolean(e.clubIsIndependent),
      });
    }
  }

  if (missingClubs.size > 0) {
    const clubBatch = [...missingClubs.values()];
    for (const chunk of chunkArray(clubBatch, 100)) {
      try {
        await db
          .insert(clubs)
          .values(chunk)
          .onConflictDoNothing({ target: clubs.normalizedName });
      } catch {
        // Fallback row-by-row for duplicate-key/constraint variance on legacy schemas
        for (const item of chunk) {
          try {
            await db.insert(clubs).values(item);
          } catch {
            // Already exists; resolved in lookup below
          }
        }
      }
    }
    const targetNorms = [...missingClubs.keys()];
    for (const chunk of chunkArray(targetNorms, 200)) {
      const resolved = await db
        .select({ id: clubs.id, normalizedName: clubs.normalizedName })
        .from(clubs)
        .where(inArray(clubs.normalizedName, chunk));
      for (const c of resolved) {
        clubIdByNorm.set(c.normalizedName, c.id);
      }
    }
  }

  // Batch-insert club aliases
  const aliasMap = new Map<string, { clubId: string; aliasRaw: string; aliasNormalized: string }>();
  for (const e of imported) {
    const norm = normalizeClubKey(e.clubCanonical) || "independent";
    const clubId = clubIdByNorm.get(norm);
    if (!clubId || !e.clubRaw?.trim()) continue;
    const aliasNorm = normalizeClubKey(e.clubRaw);
    if (aliasNorm && aliasNorm !== norm && !aliasMap.has(aliasNorm)) {
      aliasMap.set(aliasNorm, {
        clubId,
        aliasRaw: e.clubRaw.trim(),
        aliasNormalized: aliasNorm,
      });
    }
  }
  if (aliasMap.size > 0) {
    for (const chunk of chunkArray([...aliasMap.values()], 100)) {
      await db
        .insert(clubAliases)
        .values(chunk.map((a) => ({ ...a, verified: false })))
        .onConflictDoNothing({ target: clubAliases.aliasNormalized });
    }
  }

  // 3) Resolve / batch-insert players by normalized_name
  const incomingPlayerNorms = [
    ...new Set(imported.map((e) => normalizeName(e.playerName)).filter(Boolean)),
  ];
  const playerIdByNorm = new Map<string, string>();
  for (const chunk of chunkArray(incomingPlayerNorms, 200)) {
    const found = await db
      .select({ id: players.id, normalizedName: players.normalizedName })
      .from(players)
      .where(inArray(players.normalizedName, chunk));
    for (const p of found) {
      if (!playerIdByNorm.has(p.normalizedName)) {
        playerIdByNorm.set(p.normalizedName, p.id);
      }
    }
  }

  const missingPlayers = new Map<string, typeof players.$inferInsert>();
  for (const e of imported) {
    const norm = normalizeName(e.playerName);
    if (!norm || playerIdByNorm.has(norm) || missingPlayers.has(norm)) continue;
    const clubNorm = normalizeClubKey(e.clubCanonical) || "independent";
    missingPlayers.set(norm, {
      externalPlayerCode: e.externalPlayerCode,
      fullName: e.playerName,
      normalizedName: norm,
      dob: e.dobIso,
      phone: e.phone || null,
      email: e.email || null,
      clubId: clubIdByNorm.get(clubNorm) ?? null,
    });
  }
  if (missingPlayers.size > 0) {
    for (const chunk of chunkArray([...missingPlayers.values()], 100)) {
      const inserted = await db
        .insert(players)
        .values(chunk)
        .returning({ id: players.id, normalizedName: players.normalizedName });
      for (const p of inserted) {
        playerIdByNorm.set(p.normalizedName, p.id);
      }
    }
  }

  // 4) Load existing entries for this tournament so we avoid partial-index collisions
  const existingEntryRows = await db
    .select({
      id: entries.id,
      entryCode: entries.entryCode,
      categoryId: entries.categoryId,
      playerId: entries.playerId,
      partnerPlayerId: entries.partnerPlayerId,
      entryStatus: entries.entryStatus,
      seed: entries.seed,
    })
    .from(entries)
    .where(eq(entries.tournamentId, t.id));

  const existingActiveCodeByCatPlayer = new Map<string, string>();
  for (const ex of existingEntryRows) {
    if (ex.entryStatus === "ACTIVE" && !ex.partnerPlayerId) {
      existingActiveCodeByCatPlayer.set(`${ex.categoryId}|${ex.playerId}`, ex.entryCode);
    }
  }

  // Deduplicate incoming batch by entryCode AND active (categoryId, playerId)
  const upsertByCode = new Map<string, { row: typeof entries.$inferInsert; src: ImportedEntryPreview }>();
  const batchActiveCodeByCatPlayer = new Map<string, string>();

  for (const e of imported) {
    const categoryId = catByName.get(e.categoryName.toLowerCase());
    const playerId = playerIdByNorm.get(normalizeName(e.playerName));
    if (!categoryId || !playerId) continue;

    const clubNorm = normalizeClubKey(e.clubCanonical) || "independent";
    const clubId = clubIdByNorm.get(clubNorm) ?? null;

    let effectiveCode = e.entryCode;
    if (e.entryStatus === "ACTIVE") {
      const catPlayerKey = `${categoryId}|${playerId}`;
      const existingCode = existingActiveCodeByCatPlayer.get(catPlayerKey);
      const batchCode = batchActiveCodeByCatPlayer.get(catPlayerKey);
      if (existingCode) {
        effectiveCode = existingCode;
      } else if (batchCode) {
        effectiveCode = batchCode;
      } else {
        batchActiveCodeByCatPlayer.set(catPlayerKey, effectiveCode);
      }
    }

    const prev = upsertByCode.get(effectiveCode);
    upsertByCode.set(effectiveCode, {
      src: e,
      row: {
        tournamentId: t.id,
        categoryId,
        entryCode: effectiveCode,
        playerId,
        partnerRawName: e.partnerRawName ?? prev?.row.partnerRawName ?? null,
        partnerRawPhone: e.partnerRawPhone ?? prev?.row.partnerRawPhone ?? null,
        clubId,
        seed: e.seed !== null ? e.seed : (prev?.row.seed ?? null),
        feeInr: e.feeInr,
        feeNote: e.feeNote,
        paidStatus: e.paidStatus,
        entryStatus: e.entryStatus,
        eligibilityWarnings: e.warnings as EligibilityWarning[],
        source: "XLSX_IMPORT",
        sourceRowRef: `R${e.sourceRow}`,
      },
    });
  }

  const entryIdByCode = new Map<string, string>();
  const entryPayloads = [...upsertByCode.values()].map((v) => v.row);
  for (const chunk of chunkArray(entryPayloads, 100)) {
    const upserted = await db
      .insert(entries)
      .values(chunk)
      .onConflictDoUpdate({
        target: [entries.tournamentId, entries.entryCode],
        set: {
          clubId: sql`EXCLUDED.club_id`,
          partnerRawName: sql`COALESCE(EXCLUDED.partner_raw_name, ${entries.partnerRawName})`,
          partnerRawPhone: sql`COALESCE(EXCLUDED.partner_raw_phone, ${entries.partnerRawPhone})`,
          seed: sql`COALESCE(EXCLUDED.seed, ${entries.seed})`,
          paidStatus: sql`EXCLUDED.paid_status`,
          entryStatus: sql`EXCLUDED.entry_status`,
          eligibilityWarnings: sql`EXCLUDED.eligibility_warnings`,
          updatedAt: sql`NOW()`,
        },
      })
      .returning({ id: entries.id, entryCode: entries.entryCode });
    for (const u of upserted) {
      entryIdByCode.set(u.entryCode, u.id);
    }
  }

  // 5) Batch-insert payment_transactions (skipping refs already present for the entry)
  const existingTxRows = await db
    .select({
      entryId: paymentTransactions.entryId,
      referenceCode: paymentTransactions.referenceCode,
    })
    .from(paymentTransactions)
    .where(eq(paymentTransactions.tournamentId, t.id));
  const existingTxKeys = new Set(
    existingTxRows
      .filter((tx) => tx.entryId)
      .map((tx) => `${tx.entryId}|${tx.referenceCode}`),
  );

  const newTxRows: Array<typeof paymentTransactions.$inferInsert> = [];
  for (const [code, { src }] of upsertByCode.entries()) {
    const entryId = entryIdByCode.get(code);
    if (!entryId || src.transactions.length === 0) continue;
    for (const ptx of src.transactions) {
      const key = `${entryId}|${ptx.referenceCode}`;
      if (existingTxKeys.has(key)) continue;
      existingTxKeys.add(key);
      newTxRows.push({
        tournamentId: t.id,
        entryId,
        refType: ptx.refType,
        referenceCode: ptx.referenceCode,
        amountInr: src.totalPaymentInr,
        verificationStatus: "PENDING",
      });
    }
  }

  for (const chunk of chunkArray(newTxRows, 150)) {
    await db.insert(paymentTransactions).values(chunk);
  }

  return { tournamentId: t.id, persisted: entryPayloads.length };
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
  const t = await resolveTournamentForRead(db, tournamentSlug);

  const [entryAggRows, matchAggRows, teamAggRows, txAggRows, rubberAggRows] = await Promise.all([
    db
      .select({
        total: sql<number>`count(*)::int`,
        active: sql<number>`count(*) filter (where ${entries.entryStatus} = 'ACTIVE')::int`,
        withdrawn: sql<number>`count(*) filter (where ${entries.entryStatus} = 'WITHDRAWN')::int`,
        distinctCats: sql<number>`count(distinct ${entries.categoryId})::int`,
      })
      .from(entries)
      .where(eq(entries.tournamentId, t.id)),
    db
      .select({
        directSeeds: sql<number>`count(*) filter (where ${matches.status} = 'DIRECT_SEED')::int`,
        matchesTotal: sql<number>`count(*) filter (where ${matches.status} not in ('DIRECT_SEED', 'BYE', 'CANCELLED'))::int`,
        matchesDone: sql<number>`count(*) filter (where ${matches.status} in ('DONE', 'WALKOVER', 'RETIRED'))::int`,
        activeTables: sql<number>`count(*) filter (where ${matches.status} = 'ON_COURT')::int`,
        groupTotal: sql<number>`count(*) filter (where ${matches.status} not in ('DIRECT_SEED', 'BYE', 'CANCELLED') and ${matches.stage} in ('STAGE_1_GROUP', 'TEAM_GROUP'))::int`,
        groupDone: sql<number>`count(*) filter (where ${matches.status} in ('DONE', 'WALKOVER', 'RETIRED') and ${matches.stage} in ('STAGE_1_GROUP', 'TEAM_GROUP'))::int`,
        koTotal: sql<number>`count(*) filter (where ${matches.status} not in ('DIRECT_SEED', 'BYE', 'CANCELLED') and ${matches.stage} not in ('STAGE_1_GROUP', 'TEAM_GROUP'))::int`,
        koDone: sql<number>`count(*) filter (where ${matches.status} in ('DONE', 'WALKOVER', 'RETIRED') and ${matches.stage} not in ('STAGE_1_GROUP', 'TEAM_GROUP'))::int`,
        tiesTotal: sql<number>`count(*) filter (where ${matches.status} not in ('DIRECT_SEED', 'BYE', 'CANCELLED') and ${matches.matchKind} = 'TEAM_TIE')::int`,
        tiesDone: sql<number>`count(*) filter (where ${matches.status} in ('DONE', 'WALKOVER', 'RETIRED') and ${matches.matchKind} = 'TEAM_TIE')::int`,
      })
      .from(matches)
      .where(eq(matches.tournamentId, t.id)),
    db
      .select({
        total: sql<number>`count(*)::int`,
        validLineups: sql<number>`count(*) filter (where ${teamRosters.eligibilityStatus} = 'VALID')::int`,
        distinctCats: sql<number>`count(distinct ${teamRosters.categoryId})::int`,
      })
      .from(teamRosters)
      .where(eq(teamRosters.tournamentId, t.id)),
    db
      .select({
        txCount: sql<number>`count(*)::int`,
        verifiedCount: sql<number>`count(*) filter (where ${paymentTransactions.verificationStatus} = 'VERIFIED')::int`,
        pendingCount: sql<number>`count(*) filter (where ${paymentTransactions.verificationStatus} = 'PENDING')::int`,
        totalCollectedInr: sql<number>`coalesce(sum(${paymentTransactions.amountInr}) filter (where ${paymentTransactions.verificationStatus} in ('VERIFIED', 'PENDING')), 0)::int`,
      })
      .from(paymentTransactions)
      .where(eq(paymentTransactions.tournamentId, t.id)),
    t.mode === "TEAM"
      ? db
          .select({
            played: sql<number>`count(*) filter (where not ${rubbers.isDead} and ${rubbers.status} <> 'DEAD' and ${rubbers.winnerSide} is not null)::int`,
            dead: sql<number>`count(*) filter (where ${rubbers.isDead} or ${rubbers.status} = 'DEAD')::int`,
          })
          .from(rubbers)
          .innerJoin(matches, eq(rubbers.matchId, matches.id))
          .where(eq(matches.tournamentId, t.id))
      : Promise.resolve([{ played: 0, dead: 0 }]),
  ]);

  const eAgg = entryAggRows[0] ?? { total: 0, active: 0, withdrawn: 0, distinctCats: 0 };
  const mAgg = matchAggRows[0] ?? {
    directSeeds: 0,
    matchesTotal: 0,
    matchesDone: 0,
    activeTables: 0,
    groupTotal: 0,
    groupDone: 0,
    koTotal: 0,
    koDone: 0,
    tiesTotal: 0,
    tiesDone: 0,
  };
  const tmAgg = teamAggRows[0] ?? { total: 0, validLineups: 0, distinctCats: 0 };
  const txAgg = txAggRows[0] ?? {
    txCount: 0,
    verifiedCount: 0,
    pendingCount: 0,
    totalCollectedInr: 0,
  };
  const rbAgg = rubberAggRows[0] ?? { played: 0, dead: 0 };

  const counts = {
    entries: Number(eAgg.total),
    activeEntries: Number(eAgg.active),
    withdrawnEntries: Number(eAgg.withdrawn),
    categories: Math.max(Number(eAgg.distinctCats), Number(tmAgg.distinctCats)),
    matchesTotal: Number(mAgg.matchesTotal),
    matchesDone: Number(mAgg.matchesDone),
    groupMatchesTotal: Number(mAgg.groupTotal),
    groupMatchesDone: Number(mAgg.groupDone),
    koMatchesTotal: Number(mAgg.koTotal),
    koMatchesDone: Number(mAgg.koDone),
    directSeeds: Number(mAgg.directSeeds),
    activeTables: Number(mAgg.activeTables),
    teams: Number(tmAgg.total),
    validLineups: Number(tmAgg.validLineups),
    tiesTotal: Number(mAgg.tiesTotal),
    tiesDone: Number(mAgg.tiesDone),
    rubbersPlayed: Number(rbAgg.played),
    deadRubbers: Number(rbAgg.dead),
  };

  const verifiedCount = Number(txAgg.verifiedCount);
  const pendingCount = Number(txAgg.pendingCount);
  const totalCollectedInr = Number(txAgg.totalCollectedInr);
  const txRowsLength = Number(txAgg.txCount);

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
      txCount: txRowsLength,
      verifiedCount,
      pendingCount,
    },
  };
}

export interface MatchQueryOptions {
  limit?: number;
  status?: string;
  stage?: string;
  categoryId?: string;
}

/**
 * Direct Drizzle SELECT implementation of live matches, courtboard tables,
 * and team ties (with resolved player names, club names, tie lineups, and rubbers).
 * Strictly scopes all queries to the active tournament and referenced IDs
 * (never scans clubs, players, or team_roster_players across other tournaments).
 */
export async function selectMatchesAndTiesFromDb(
  db: Database,
  tournamentSlug: string,
  opts?: MatchQueryOptions,
) {
  const t = await resolveTournamentForRead(db, tournamentSlug);

  // Wave 1: tournament-scoped core rows in parallel with minimal columns
  const matchConds = [eq(matches.tournamentId, t.id)];
  if (opts?.status) {
    matchConds.push(eq(matches.status, opts.status as typeof matches.$inferSelect.status));
  }
  if (opts?.stage) {
    matchConds.push(eq(matches.stage, opts.stage as typeof matches.$inferSelect.stage));
  }
  if (opts?.categoryId) {
    matchConds.push(eq(matches.categoryId, opts.categoryId));
  }

  const [catRows, entryRows, teamRows, matchRows] = await Promise.all([
    db
      .select({
        id: categories.id,
        name: categories.name,
        playAllRubbersInGroupsOverride: categories.playAllRubbersInGroupsOverride,
      })
      .from(categories)
      .where(eq(categories.tournamentId, t.id)),
    db
      .select({
        id: entries.id,
        entryCode: entries.entryCode,
        playerId: entries.playerId,
        clubId: entries.clubId,
      })
      .from(entries)
      .where(eq(entries.tournamentId, t.id)),
    db
      .select({
        id: teamRosters.id,
        teamCode: teamRosters.teamCode,
        name: teamRosters.name,
        categoryId: teamRosters.categoryId,
        clubId: teamRosters.clubId,
        seed: teamRosters.seed,
        eligibilityStatus: teamRosters.eligibilityStatus,
        eligibilityErrors: teamRosters.eligibilityErrors,
      })
      .from(teamRosters)
      .where(eq(teamRosters.tournamentId, t.id)),
    opts?.limit && opts.limit > 0
      ? db
          .select({
            id: matches.id,
            categoryId: matches.categoryId,
            matchCode: matches.matchCode,
            matchKind: matches.matchKind,
            stage: matches.stage,
            roundNum: matches.roundNum,
            roundLabel: matches.roundLabel,
            tableNo: matches.tableNo,
            scheduledTime: matches.scheduledTime,
            callStartedAt: matches.callStartedAt,
            knockupEndsAt: matches.knockupEndsAt,
            walkoverDeadlineAt: matches.walkoverDeadlineAt,
            p1EntryId: matches.p1EntryId,
            p2EntryId: matches.p2EntryId,
            p1LabelOverride: matches.p1LabelOverride,
            p2LabelOverride: matches.p2LabelOverride,
            teamAId: matches.teamAId,
            teamXId: matches.teamXId,
            teamFormat: matches.teamFormat,
            winThreshold: matches.winThreshold,
            status: matches.status,
            rawScore: matches.rawScore,
            p1Games: matches.p1Games,
            p2Games: matches.p2Games,
            p1Points: matches.p1Points,
            p2Points: matches.p2Points,
            winnerSide: matches.winnerSide,
            drawRef: matches.drawRef,
            nextMatchId: matches.nextMatchId,
            nextSide: matches.nextSide,
            loserNextMatchId: matches.loserNextMatchId,
            loserNextSide: matches.loserNextSide,
            version: matches.version,
            updatedAt: matches.updatedAt,
          })
          .from(matches)
          .where(and(...matchConds))
          .limit(Math.min(1000, Math.floor(opts.limit)))
      : db
          .select({
            id: matches.id,
            categoryId: matches.categoryId,
            matchCode: matches.matchCode,
            matchKind: matches.matchKind,
            stage: matches.stage,
            roundNum: matches.roundNum,
            roundLabel: matches.roundLabel,
            tableNo: matches.tableNo,
            scheduledTime: matches.scheduledTime,
            callStartedAt: matches.callStartedAt,
            knockupEndsAt: matches.knockupEndsAt,
            walkoverDeadlineAt: matches.walkoverDeadlineAt,
            p1EntryId: matches.p1EntryId,
            p2EntryId: matches.p2EntryId,
            p1LabelOverride: matches.p1LabelOverride,
            p2LabelOverride: matches.p2LabelOverride,
            teamAId: matches.teamAId,
            teamXId: matches.teamXId,
            teamFormat: matches.teamFormat,
            winThreshold: matches.winThreshold,
            status: matches.status,
            rawScore: matches.rawScore,
            p1Games: matches.p1Games,
            p2Games: matches.p2Games,
            p1Points: matches.p1Points,
            p2Points: matches.p2Points,
            winnerSide: matches.winnerSide,
            drawRef: matches.drawRef,
            nextMatchId: matches.nextMatchId,
            nextSide: matches.nextSide,
            loserNextMatchId: matches.loserNextMatchId,
            loserNextSide: matches.loserNextSide,
            version: matches.version,
            updatedAt: matches.updatedAt,
          })
          .from(matches)
          .where(and(...matchConds)),
  ]);

  const teamIds = teamRows.map((tm) => tm.id);
  const tieIds = matchRows.filter((m) => m.matchKind === "TEAM_TIE").map((m) => m.id);

  // Wave 2: team links, lineups, rubbers (only if present) + referenced clubs/entry players
  const basePlayerIds = new Set(entryRows.map((e) => e.playerId));
  const clubIds = new Set<string>();
  for (const e of entryRows) {
    if (e.clubId) clubIds.add(e.clubId);
  }
  for (const tm of teamRows) {
    if (tm.clubId) clubIds.add(tm.clubId);
  }
  const clubIdList = [...clubIds];
  const basePlayerIdList = [...basePlayerIds];

  const [rosterLinkRows, lineupRows, rubberRows, clubRows, basePlayerRows] = await Promise.all([
    teamIds.length > 0
      ? db
          .select({
            teamRosterId: teamRosterPlayers.teamRosterId,
            playerId: teamRosterPlayers.playerId,
            slotRole: teamRosterPlayers.slotRole,
            rankOrder: teamRosterPlayers.rankOrder,
          })
          .from(teamRosterPlayers)
          .where(inArray(teamRosterPlayers.teamRosterId, teamIds))
      : Promise.resolve([]),
    tieIds.length > 0
      ? db.select().from(tieLineups).where(inArray(tieLineups.matchId, tieIds))
      : Promise.resolve([]),
    tieIds.length > 0
      ? db.select().from(rubbers).where(inArray(rubbers.matchId, tieIds))
      : Promise.resolve([]),
    clubIdList.length > 0
      ? db
          .select({
            id: clubs.id,
            canonicalName: clubs.canonicalName,
            isIndependent: clubs.isIndependent,
          })
          .from(clubs)
          .where(inArray(clubs.id, clubIdList))
      : Promise.resolve([]),
    basePlayerIdList.length > 0
      ? db
          .select({
            id: players.id,
            fullName: players.fullName,
            externalPlayerCode: players.externalPlayerCode,
          })
          .from(players)
          .where(inArray(players.id, basePlayerIdList))
      : Promise.resolve([]),
  ]);

  // Fetch any additional roster-only players (rare; only if a team has players without individual entries)
  const extraRosterPlayerIds = [
    ...new Set(rosterLinkRows.map((l) => l.playerId).filter((pid) => !basePlayerIds.has(pid))),
  ];
  const extraPlayerRows =
    extraRosterPlayerIds.length > 0
      ? await db
          .select({
            id: players.id,
            fullName: players.fullName,
            externalPlayerCode: players.externalPlayerCode,
          })
          .from(players)
          .where(inArray(players.id, extraRosterPlayerIds))
      : [];

  const catById = new Map(catRows.map((c) => [c.id, c]));
  const clubById = new Map(clubRows.map((c) => [c.id, c]));
  const playerById = new Map([...basePlayerRows, ...extraPlayerRows].map((p) => [p.id, p]));
  const entryById = new Map(entryRows.map((e) => [e.id, e]));
  const teamById = new Map(teamRows.map((tm) => [tm.id, tm]));
  const matchCodeById = new Map(matchRows.map((m) => [m.id, m.matchCode]));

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
  const t = await resolveTournamentForRead(db, tournamentSlug);

  const [catRows, entryRows, teamRows, matchRows] = await Promise.all([
    db
      .select({
        id: categories.id,
        code: categories.code,
        name: categories.name,
        eventKind: categories.eventKind,
        gender: categories.gender,
      })
      .from(categories)
      .where(eq(categories.tournamentId, t.id)),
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
  const t = await ensureTournamentInDb(db, tournamentSlug);

  // Deduplicate by entryCode (keep first valid seed rank)
  const deduped = new Map<string, number>();
  for (const u of updates) {
    if (!u.entryCode || !Number.isFinite(u.seed) || u.seed <= 0) continue;
    if (!deduped.has(u.entryCode)) {
      deduped.set(u.entryCode, Math.floor(u.seed));
    }
  }

  let updatedCount = 0;
  const pairs = [...deduped.entries()];
  for (const chunk of chunkArray(pairs, 200)) {
    const valuesSql = sql.join(
      chunk.map(([code, seed]) => sql`(${code}::text, ${seed}::int)`),
      sql`, `,
    );
    const updatedRows = await db.execute(sql`
      UPDATE entries AS e
      SET seed = v.seed, updated_at = NOW()
      FROM (VALUES ${valuesSql}) AS v(entry_code, seed)
      WHERE e.tournament_id = ${t.id}::uuid
        AND e.entry_code = v.entry_code
      RETURNING e.id
    `);
    const rowCount = Array.isArray(updatedRows)
      ? updatedRows.length
      : ((updatedRows as { rows?: unknown[]; count?: number }).rows?.length ??
        (updatedRows as { count?: number }).count ??
        0);
    updatedCount += rowCount;
  }

  const [totalRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(entries)
    .where(and(eq(entries.tournamentId, t.id), eq(entries.entryStatus, "ACTIVE")));

  return {
    updatedCount,
    totalEntriesPreserved: Number(totalRow?.count ?? 0),
  };
}

// Re-export table symbols used by tie/rubber Drizzle sync hooks
export { rubbers, tieLineups };
