import { readFileSync } from "node:fs";
import { eq, and } from "drizzle-orm";
import { createDb } from "./index";
import {
  categories,
  clubAliases,
  clubs,
  entries,
  paymentTransactions,
  players,
  scoreAuditLogs,
} from "./schema";
import { ensureTournamentInDb, selectDashboardKPIsFromDb } from "./repository";
import { previewEntriesImport } from "../importers/entries-importer";
import { previewRankingImport } from "../importers/ranking-importer";
import { normalizeClubKey, normalizeName } from "../importers/normalize";
import { partitionDirectKoSeeds } from "../engine/seeding";
import type { SeedableParticipant } from "../engine/types";

const ENTRIES_XLSX = "/home/antigravity/upload/Entries - BDTTC-2026 (2).xlsx";
const RANKING_XLSX = "/home/antigravity/upload/Ranking 2026-27 TTAB.xlsx";
const SLUG = "bdttc-2026";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not set.");

  const db = createDb(url);
  const t = await ensureTournamentInDb(db, SLUG);

  console.log("1) Parsing Entries & Ranking workbooks...");
  const ep = previewEntriesImport(readFileSync(ENTRIES_XLSX), { referenceDate: "2026-09-11" });
  console.log(`   Entries parsed: ${ep.playerRowsCount} players -> ${ep.totalEntriesGenerated} entries (${ep.activeEntriesCount} active, ${ep.withdrawnPlayersCount} withdrawn), ${ep.totalTransactionsSplit} tx refs.`);

  // Load categories map
  const catRows = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.tournamentId, t.id));
  const catByName = new Map(catRows.map((c) => [c.name.toLowerCase(), c.id]));

  // Pre-seed clubs & club_aliases in cached maps
  console.log("2) Upserting clubs & club_aliases...");
  const clubCache = new Map<string, string>();
  const existingClubs = await db.select().from(clubs);
  for (const c of existingClubs) clubCache.set(c.normalizedName, c.id);

  const uniqueClubs = new Map<string, { canonical: string; isInd: boolean; rawAliases: Set<string> }>();
  for (const e of ep.entries) {
    const key = normalizeClubKey(e.clubCanonical) || "independent";
    if (!uniqueClubs.has(key)) {
      uniqueClubs.set(key, {
        canonical: e.clubCanonical || "Independent",
        isInd: e.clubIsIndependent,
        rawAliases: new Set(),
      });
    }
    if (e.clubRaw && normalizeClubKey(e.clubRaw) !== key) {
      uniqueClubs.get(key)!.rawAliases.add(e.clubRaw.trim());
    }
  }

  for (const [norm, info] of uniqueClubs.entries()) {
    if (!clubCache.has(norm)) {
      const [row] = await db
        .insert(clubs)
        .values({
          canonicalName: info.canonical,
          normalizedName: norm,
          unitType: info.isInd ? "INDEPENDENT" : "CLUB",
          isIndependent: info.isInd,
        })
        .onConflictDoNothing()
        .returning({ id: clubs.id });
      if (row) {
        clubCache.set(norm, row.id);
      } else {
        const [found] = await db
          .select({ id: clubs.id })
          .from(clubs)
          .where(eq(clubs.normalizedName, norm))
          .limit(1);
        if (found) clubCache.set(norm, found.id);
      }
    }
    const clubId = clubCache.get(norm)!;
    for (const rawAlias of info.rawAliases) {
      const aliasNorm = normalizeClubKey(rawAlias);
      if (!aliasNorm || aliasNorm === norm) continue;
      await db
        .insert(clubAliases)
        .values({
          clubId,
          aliasRaw: rawAlias,
          aliasNormalized: aliasNorm,
          verified: false,
        })
        .onConflictDoNothing();
    }
  }

  // Also persist detected fuzzy club alias candidates (case/prefix variants) as unverified club_aliases
  for (const sug of ep.clubAliasSuggestions) {
    const canonKey = normalizeClubKey(sug.suggestedCanonical);
    const aliasNorm = normalizeClubKey(sug.raw);
    const clubId = clubCache.get(canonKey);
    if (clubId && aliasNorm && aliasNorm !== canonKey) {
      await db
        .insert(clubAliases)
        .values({
          clubId,
          aliasRaw: sug.raw,
          aliasNormalized: aliasNorm,
          verified: false,
        })
        .onConflictDoNothing();
    }
  }

  // Upsert unique players
  console.log("3) Upserting players...");
  const playerCache = new Map<string, string>();
  const existingPlayers = await db.select({ id: players.id, normalizedName: players.normalizedName }).from(players);
  for (const p of existingPlayers) playerCache.set(p.normalizedName, p.id);

  for (const e of ep.entries) {
    const pNorm = normalizeName(e.playerName);
    if (playerCache.has(pNorm)) continue;
    const clubId = clubCache.get(normalizeClubKey(e.clubCanonical) || "independent") ?? null;
    const [inserted] = await db
      .insert(players)
      .values({
        externalPlayerCode: e.externalPlayerCode,
        fullName: e.playerName,
        normalizedName: pNorm,
        dob: e.dobIso,
        phone: e.phone || null,
        email: e.email || null,
        clubId,
      })
      .returning({ id: players.id });
    if (inserted) playerCache.set(pNorm, inserted.id);
  }

  // Upsert entries
  console.log("4) Upserting entries & payment_transactions...");
  const entryIdByCode = new Map<string, string>();
  const existingEntries = await db
    .select({ id: entries.id, entryCode: entries.entryCode })
    .from(entries)
    .where(eq(entries.tournamentId, t.id));
  for (const ex of existingEntries) entryIdByCode.set(ex.entryCode, ex.id);

  // Batch insert missing entries in chunks of 50
  const newEntriesToInsert = [];
  for (const e of ep.entries) {
    if (entryIdByCode.has(e.entryCode)) continue;
    const categoryId = catByName.get(e.categoryName.toLowerCase());
    const playerId = playerCache.get(normalizeName(e.playerName));
    const clubId = clubCache.get(normalizeClubKey(e.clubCanonical) || "independent") ?? null;
    if (!categoryId || !playerId) continue;
    newEntriesToInsert.push({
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
      eligibilityWarnings: e.warnings,
      source: "XLSX_IMPORT" as const,
      sourceRowRef: `R${e.sourceRow}`,
    });
  }

  for (let i = 0; i < newEntriesToInsert.length; i += 50) {
    const chunk = newEntriesToInsert.slice(i, i + 50);
    const inserted = await db
      .insert(entries)
      .values(chunk)
      .onConflictDoNothing()
      .returning({ id: entries.id, entryCode: entries.entryCode });
    for (const row of inserted) entryIdByCode.set(row.entryCode, row.id);
  }

  // Insert payment_transactions once per unique player (avoiding 3x duplication across multi-event players!)
  const existingTx = await db
    .select({ referenceCode: paymentTransactions.referenceCode })
    .from(paymentTransactions)
    .where(eq(paymentTransactions.tournamentId, t.id));
  const seenTxPlayers = new Set<string>();
  const txToInsert: Array<typeof paymentTransactions.$inferInsert> = [];
  if (existingTx.length === 0) {
    for (const e of ep.entries) {
      const pNorm = normalizeName(e.playerName);
      if (seenTxPlayers.has(pNorm)) continue;
      seenTxPlayers.add(pNorm);
      const entryId = entryIdByCode.get(e.entryCode);
      if (!entryId || e.transactions.length === 0) continue;
      e.transactions.forEach((ptx, idx) => {
        txToInsert.push({
          tournamentId: t.id,
          entryId,
          refType: ptx.refType,
          referenceCode: ptx.referenceCode,
          // Put player's total payment on primary ref so SUM(amount_inr) is exact
          amountInr: idx === 0 ? e.totalPaymentInr : 0,
          verificationStatus: "PENDING" as const,
        });
      });
    }
    for (let i = 0; i < txToInsert.length; i += 50) {
      await db.insert(paymentTransactions).values(txToInsert.slice(i, i + 50));
    }
  }

  // 5) Parse Ranking sheet and update matched entries' seeds in Supabase
  console.log("5) Matching Ranking 2026-27 TTAB.xlsx and applying seeds...");
  const rp = previewRankingImport(readFileSync(RANKING_XLSX), {
    existingEntries: ep.entries.map((e) => ({
      id: e.entryCode,
      playerName: e.playerName,
      categoryName: e.categoryName,
      clubCanonical: e.clubCanonical,
    })),
    fuzzyThreshold: 0.78,
  });

  let seedsApplied = 0;
  let msExact = 0;
  let msFuzzy = 0;
  let msUnmatched = 0;

  for (const row of rp.rows) {
    if (row.categoryName === "Men's Open Singles") {
      if (row.matchStatus === "EXACT") msExact++;
      else if (row.matchStatus === "FUZZY") msFuzzy++;
      else msUnmatched++;
    }
    if (
      (row.matchStatus === "EXACT" || row.matchStatus === "FUZZY") &&
      row.matchedEntry?.id &&
      row.rank !== null
    ) {
      const entryUuid = entryIdByCode.get(row.matchedEntry.id);
      if (!entryUuid) continue;
      await db
        .update(entries)
        .set({
          seed: row.rank,
          rankingPoints: String(row.totalPoints),
          sourceRankTie: row.isTiedRank,
          updatedAt: new Date(),
        })
        .where(eq(entries.id, entryUuid));
      seedsApplied++;
    }
  }

  await db
    .insert(scoreAuditLogs)
    .values({
      tournamentId: t.id,
      clientMutationId: `live-import-bdttc-2026-v1`,
      action: "IMPORT_COMMIT",
      beforeState: null,
      afterState: {
        entriesImported: ep.totalEntriesGenerated,
        transactionsInserted: txToInsert.length,
        rankingRowsParsed: rp.totalRowsImported,
        seedsApplied,
        colBMismatchesCaught: rp.colBMismatchCount,
      },
      reason: "Initial live import of BDTTC-2026 Entries + Ranking XLSX",
    })
    .onConflictDoNothing();

  // 6) Final sanity checks from live Supabase
  console.log("\n=== 1. LIVE SUPABASE ROW COUNTS ===");
  const [cClubs, cAliases, cPlayers, cEntries, cTx] = await Promise.all([
    db.select().from(clubs),
    db.select().from(clubAliases),
    db.select().from(players),
    db.select().from(entries).where(eq(entries.tournamentId, t.id)),
    db.select().from(paymentTransactions).where(eq(paymentTransactions.tournamentId, t.id)),
  ]);
  console.log(
    JSON.stringify(
      {
        clubs: cClubs.length,
        club_aliases: cAliases.length,
        players: cPlayers.length,
        entries: cEntries.length,
        payment_transactions: cTx.length,
        total_payment_inr: cTx.reduce((s, r) => s + r.amountInr, 0),
        seeds_applied_all_events: seedsApplied,
      },
      null,
      2,
    ),
  );

  console.log("\n=== 2. MEN'S OPEN SINGLES SEEDING & DIRECT KO BYPASS (TARGET: 16) ===");
  const msCatId = catByName.get("men's open singles")!;
  const msLiveEntries = await db
    .select({
      entryCode: entries.entryCode,
      seed: entries.seed,
      sourceRankTie: entries.sourceRankTie,
      rankingPoints: entries.rankingPoints,
      playerName: players.fullName,
      clubCanonical: clubs.canonicalName,
      entryStatus: entries.entryStatus,
    })
    .from(entries)
    .innerJoin(players, eq(entries.playerId, players.id))
    .leftJoin(clubs, eq(entries.clubId, clubs.id))
    .where(and(eq(entries.tournamentId, t.id), eq(entries.categoryId, msCatId)));

  const msActive = msLiveEntries.filter((e) => e.entryStatus === "ACTIVE");
  const msParticipants: SeedableParticipant[] = msActive.map((e, idx) => ({
    id: e.entryCode,
    name: e.playerName,
    clubCanonical: e.clubCanonical ?? "Independent",
    seed: e.seed,
    srNo: idx + 1,
  }));
  const partition = partitionDirectKoSeeds(msParticipants, 16);

  console.log(
    JSON.stringify(
      {
        totalActiveMsEntries: msActive.length,
        rankingMsRowsInSheet: msExact + msFuzzy + msUnmatched,
        matchedExact: msExact,
        matchedFuzzy: msFuzzy,
        unmatchedFromRanking: msUnmatched,
        seededInDb: msActive.filter((e) => e.seed !== null).length,
        useDirectKoFallback: partition.useDirectKoFallback,
        directKoSeedsCount: partition.directSeeds.length,
        groupPoolCount: partition.groupPool.length,
        directSeeds: partition.directSeeds.map((s) => ({
          seed: s.seed,
          name: s.name,
          club: s.clubCanonical,
        })),
      },
      null,
      2,
    ),
  );

  console.log("\n=== 3. LIVE selectDashboardKPIsFromDb(db, 'bdttc-2026') ===");
  const kpis = await selectDashboardKPIsFromDb(db, SLUG);
  console.log(JSON.stringify(kpis, null, 2));

  process.exit(0);
}

main().catch((err) => {
  console.error("Import failed:", err);
  process.exit(1);
});
