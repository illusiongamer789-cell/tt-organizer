import { DEFAULT_CATEGORIES } from "@/config/categories";
import {
  advanceBracketResult,
  advanceTeamTieWinner,
  buildDirectTeamKO,
  buildKnockoutBracket,
  computeGroupStandings,
  computeStage2DrawSize,
  computeTeamGroupStandings,
  distributeIntoGroups,
  generatePressBulletin,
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
  type PressBulletin,
  type SeedableParticipant,
  type Stage2Qualifier,
  type TeamRosterEntry,
  type TeamTieState,
} from "@/engine";
import {
  buildPlaceholderEntryFromRanking,
  computeMergeDiff,
  previewEntriesImport,
  previewRankingImport,
  previewTeamRostersImport,
  type EntriesImportPreview,
  type ImportedEntryPreview,
  type MergeDiffSummary,
  type RankingImportPreview,
  type TeamRostersImportPreview,
} from "@/importers";
import type { UserRole } from "@/lib/auth";
import { publishCourtboardEvent } from "@/lib/realtime";
import {
  applyRankingSeedsToDb,
  createTournamentInDb,
  getDbIfConfigured,
  listTournamentsFromDb,
  persistEntriesToDb,
  persistMatchScoreToDb,
  persistPressResultToDb,
  persistTeamRostersToDb,
  recordMatchScoreInDbTx,
  selectDashboardKPIsFromDb,
  selectEntriesForMatchingFromDb,
  selectMatchesAndTiesFromDb,
  selectTournamentCategoriesFromDb,
  updateTournamentSettingsInDb,
  type TournamentCategorySummary,
} from "@/db/repository";
import {
  buildTournamentSnapshotFromDb,
  generateDrawInDb,
  generateGroupsInDb,
  manageTieLineupInDb,
  recomputeGroupStandingsInDb,
  recordRubberScoreInDb,
  registerPublicPlayerInDb,
  repairDrawsInDb,
  selectDrawsAndBracketsFromDb,
  updateMatchStatusInDb,
} from "@/db/tournament-ops";
import { matches } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import {
  slugifyTournamentCode,
  type TournamentLevel,
  type TournamentSummary,
} from "@/lib/tournament-types";

export type TournamentMode = "DIRECT_KO" | "GROUPS_TO_KO" | "TEAM";

export interface StoredMatch {
  id: string;
  tournamentId: string;
  categoryId: string;
  categoryName: string;
  matchKind: "INDIVIDUAL" | "TEAM_TIE";
  stage: "STAGE_1_GROUP" | "STAGE_2_KO" | "DIRECT_KO" | "TEAM_GROUP" | "TEAM_KO" | "PLAYOFF_3RD";
  groupNum?: number;
  groupLetter?: string;
  roundNum: number;
  roundLabel: string;
  tableNo: number | null;
  scheduledTime: string | null;
  callStartedAt?: string | null;
  knockupEndsAt?: string | null;
  walkoverDeadlineAt?: string | null;
  p1Id: string | null;
  p1Name: string;
  p1Club: string;
  p2Id: string | null;
  p2Name: string;
  p2Club: string;
  status: "DIRECT_SEED" | "BYE" | "WAITING" | "QUEUED" | "CALLED" | "ON_COURT" | "DONE" | "WALKOVER" | "RETIRED";
  rawScore: string | null;
  p1Games: number;
  p2Games: number;
  p1Points: number;
  p2Points: number;
  winnerSide: 1 | 2 | null;
  winnerName: string | null;
  drawRef: string;
  nextMatchId: string | null;
  nextSide: "P1" | "P2" | null;
  loserNextMatchId: string | null;
  loserNextSide: "P1" | "P2" | null;
  version: number;
  updatedAt: string;
}

export interface StoredAuditLog {
  id: string;
  tournamentId: string;
  matchId: string | null;
  rubberId: string | null;
  actorId: string;
  actorRole: UserRole;
  clientMutationId: string;
  action:
    | "SCORE_SET"
    | "SCORE_EDIT"
    | "WALKOVER"
    | "RETIRED"
    | "LINEUP_LOCK"
    | "RESERVE_SUB"
    | "MANUAL_ADVANCE"
    | "DEAD_RUBBER_MARKED"
    | "IMPORT_COMMIT";
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  reason?: string;
  createdAt: string;
}

export interface StoredTournament {
  id: string;
  slug: string;
  name: string;
  organiser: string;
  venue: string;
  level: TournamentLevel;
  startDate: string | null;
  endDate: string | null;
  upiId: string;
  payeeName: string;
  mode: TournamentMode;
  tablesCount: number;
  directKoSeeds: number;
  autoSizeKoToSeeds: boolean;
  snakeSeeding: boolean;
  separateSameUnitInGroups: boolean;
  playAllRubbersInGroups: boolean;
  entries: ImportedEntryPreview[];
  teams: TeamRosterEntry[];
  groupsByCat: Map<string, GroupBucket<SeedableParticipant>[]>;
  directSeedsByCat: Map<string, SeedableParticipant[]>;
  bracketsByCat: Map<string, BracketMatchNode[]>;
  teamGroupsByCat: Map<string, GroupBucket<TeamRosterEntry>[]>;
  teamDirectSeedsByCat: Map<string, TeamRosterEntry[]>;
  teamBracketsByCat: Map<string, BracketMatchNode<TeamRosterEntry>[]>;
  teamTies: Map<string, TeamTieState>;
  matches: Map<string, StoredMatch>;
  auditLogs: StoredAuditLog[];
  processedMutations: Map<string, Record<string, unknown>>;
  latestPressResult: PressBulletin | null;
}

export class ConflictError extends Error {
  status = 409 as const;
  serverState: Record<string, unknown>;
  clientPayload: Record<string, unknown>;
  constructor(
    message: string,
    serverState: Record<string, unknown>,
    clientPayload: Record<string, unknown>,
  ) {
    super(message);
    this.serverState = serverState;
    this.clientPayload = clientPayload;
  }
}

export interface DashboardKPIs {
  tournamentId: string;
  tournamentName: string;
  organiser: string;
  venue: string;
  level: TournamentLevel;
  startDate: string | null;
  endDate: string | null;
  tablesCount: number;
  upiId: string;
  payeeName: string;
  mode: TournamentMode;
  playAllRubbersInGroups: boolean;
  cards: Array<{ label: string; value: string | number }>;
  counts: {
    entries: number;
    activeEntries: number;
    withdrawnEntries: number;
    categories: number;
    matchesTotal: number;
    matchesDone: number;
    groupMatchesTotal: number;
    groupMatchesDone: number;
    koMatchesTotal: number;
    koMatchesDone: number;
    directSeeds: number;
    activeTables: number;
    teams: number;
    validLineups: number;
    tiesTotal: number;
    tiesDone: number;
    rubbersPlayed: number;
    deadRubbers: number;
  };
  payments: {
    totalCollectedInr: number;
    txCount: number;
    verifiedCount: number;
    pendingCount: number;
  };
}

function getStoreMap(): Map<string, StoredTournament> {
  const g = globalThis as typeof globalThis & {
    __ttOrganizerStore?: Map<string, StoredTournament>;
  };
  if (!g.__ttOrganizerStore) {
    g.__ttOrganizerStore = new Map();
  }
  return g.__ttOrganizerStore;
}

function createDefaultTournament(id: string): StoredTournament {
  const isLegacyDefault = id === "bdttc-2026";
  return {
    id,
    slug: id,
    name: isLegacyDefault
      ? "UTT / Baroda District Table Tennis Championship - 2026"
      : id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    organiser: isLegacyDefault ? "TTAB | Under the aegis of GSTTA" : "",
    venue: isLegacyDefault ? "SAMA Indoor Sports Complex, VMSS, Vadodara" : "",
    level: "DISTRICT",
    startDate: isLegacyDefault ? "2026-09-11" : null,
    endDate: isLegacyDefault ? "2026-09-13" : null,
    upiId: "",
    payeeName: "",
    mode: "GROUPS_TO_KO",
    tablesCount: 6,
    directKoSeeds: 8,
    autoSizeKoToSeeds: true,
    snakeSeeding: true,
    separateSameUnitInGroups: true,
    playAllRubbersInGroups: false,
    entries: [],
    teams: [],
    groupsByCat: new Map(),
    directSeedsByCat: new Map(),
    bracketsByCat: new Map(),
    teamGroupsByCat: new Map(),
    teamDirectSeedsByCat: new Map(),
    teamBracketsByCat: new Map(),
    teamTies: new Map(),
    matches: new Map(),
    auditLogs: [],
    processedMutations: new Map(),
    latestPressResult: null,
  };
}

export function getOrCreateTournament(id = "bdttc-2026"): StoredTournament {
  const store = getStoreMap();
  let t = store.get(id);
  if (!t) {
    t = createDefaultTournament(id);
    store.set(id, t);
  }
  return t;
}

export function resetTournamentStore(id = "bdttc-2026"): StoredTournament {
  const store = getStoreMap();
  const fresh = createDefaultTournament(id);
  store.set(id, fresh);
  return fresh;
}

export function findCategoryConfig(categoryIdOrName: string) {
  const low = categoryIdOrName.trim().toLowerCase();
  return DEFAULT_CATEGORIES.find(
    (c) =>
      c.id.toLowerCase() === low ||
      c.code.toLowerCase() === low ||
      c.name.toLowerCase() === low,
  );
}

function resolveCategoryName(categoryIdOrName: string): string {
  return findCategoryConfig(categoryIdOrName)?.name ?? categoryIdOrName;
}

function directKoSeedTargetFor(t: StoredTournament, categoryName: string): number {
  const cfg = findCategoryConfig(categoryName);
  if (cfg?.directKoSeedsOverride !== undefined) return cfg.directKoSeedsOverride;
  return t.directKoSeeds;
}

function prefixOf(categoryName: string): string {
  return categoryName.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase() || "CAT";
}

function appendAudit(
  t: StoredTournament,
  entry: Omit<StoredAuditLog, "id" | "tournamentId" | "createdAt">,
): StoredAuditLog {
  const log: StoredAuditLog = {
    ...entry,
    id: `AUD-${t.auditLogs.length + 1}`,
    tournamentId: t.id,
    createdAt: new Date().toISOString(),
  };
  t.auditLogs.push(log);
  return log;
}

// ============================================================================
// Dashboard
// ============================================================================

export function getDashboardKPIs(tournamentId: string): DashboardKPIs {
  const t = getOrCreateTournament(tournamentId);
  const allMatches = [...t.matches.values()];
  const activeEntries = t.entries.filter((e) => e.entryStatus === "ACTIVE");
  const withdrawnEntries = t.entries.filter((e) => e.entryStatus === "WITHDRAWN");
  const categoriesSet = new Set([
    ...t.entries.map((e) => e.categoryName).filter(Boolean),
    ...t.teams.map((tm) => tm.category).filter(Boolean),
  ]);

  let directSeeds = 0;
  let matchesTotal = 0;
  let matchesDone = 0;
  let groupTotal = 0;
  let groupDone = 0;
  let koTotal = 0;
  let koDone = 0;
  let activeTables = 0;

  for (const m of allMatches) {
    if (m.status === "DIRECT_SEED") {
      directSeeds++;
      continue;
    }
    if (m.status === "BYE") continue;
    matchesTotal++;
    const isDone = m.status === "DONE" || m.status === "WALKOVER" || m.status === "RETIRED";
    if (isDone) matchesDone++;
    if (m.status === "ON_COURT") activeTables++;
    if (m.stage === "STAGE_1_GROUP" || m.stage === "TEAM_GROUP") {
      groupTotal++;
      if (isDone) groupDone++;
    } else {
      koTotal++;
      if (isDone) koDone++;
    }
  }

  let tiesDone = 0;
  let rubbersPlayed = 0;
  let deadRubbers = 0;
  for (const tie of t.teamTies.values()) {
    if (tie.status === "DONE" || tie.status === "WALKOVER") tiesDone++;
    for (const rb of tie.rubbers) {
      if (rb.isDead || rb.status === "DEAD") deadRubbers++;
      else if (rb.winnerSide !== null) rubbersPlayed++;
    }
  }
  const validLineups = t.teams.filter((tm) => tm.eligibilityStatus === "VALID").length;

  const uniquePlayerTx = new Map<string, number>();
  let verifiedCount = 0;
  let pendingCount = 0;
  for (const e of t.entries) {
    if (e.totalPaymentInr > 0) uniquePlayerTx.set(e.playerName.toLowerCase(), e.totalPaymentInr);
    if (e.paidStatus === "VERIFIED") verifiedCount += e.transactions.length;
    else pendingCount += e.transactions.length;
  }
  const totalCollectedInr = [...uniquePlayerTx.values()].reduce((a, b) => a + b, 0);

  const counts = {
    entries: t.entries.length,
    activeEntries: activeEntries.length,
    withdrawnEntries: withdrawnEntries.length,
    categories: categoriesSet.size,
    matchesTotal,
    matchesDone,
    groupMatchesTotal: groupTotal,
    groupMatchesDone: groupDone,
    koMatchesTotal: koTotal,
    koMatchesDone: koDone,
    directSeeds,
    activeTables,
    teams: t.teams.length,
    validLineups,
    tiesTotal: t.teamTies.size,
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
    tournamentId: t.id,
    tournamentName: t.name,
    organiser: t.organiser,
    venue: t.venue,
    level: t.level,
    startDate: t.startDate,
    endDate: t.endDate,
    tablesCount: t.tablesCount,
    upiId: t.upiId,
    payeeName: t.payeeName,
    mode: t.mode,
    playAllRubbersInGroups: t.playAllRubbersInGroups,
    cards,
    counts,
    payments: {
      totalCollectedInr,
      txCount: verifiedCount + pendingCount,
      verifiedCount,
      pendingCount,
    },
  };
}

// ============================================================================
// Imports (Dry-run preview + commit)
// ============================================================================

export type ImportKind = "entries" | "ranking" | "team_rosters";

export function runImportPreview(
  tournamentId: string,
  kind: ImportKind,
  buffer: Buffer,
  options?: { referenceDate?: string; fuzzyThreshold?: number; defaultCategory?: string },
): EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview {
  const t = getOrCreateTournament(tournamentId);
  if (kind === "entries") {
    return previewEntriesImport(buffer, {
      referenceDate: options?.referenceDate,
      defaultCategory: options?.defaultCategory,
    });
  }
  if (kind === "ranking") {
    return previewRankingImport(buffer, {
      existingEntries: t.entries.map((e) => ({
        id: e.entryCode,
        playerName: e.playerName,
        categoryName: e.categoryName,
        clubCanonical: e.clubCanonical,
      })),
      fuzzyThreshold: options?.fuzzyThreshold ?? 0.78,
    });
  }
  return previewTeamRostersImport(buffer, {
    referenceDate: options?.referenceDate,
    defaultCategory: options?.defaultCategory,
  });
}

export function commitImportBatch(
  tournamentId: string,
  kind: ImportKind,
  buffer: Buffer,
  meta: { actorId: string; actorRole: UserRole; clientMutationId: string; referenceDate?: string },
): {
  kind: ImportKind;
  committedCount: number;
  previewSummary: Record<string, unknown>;
} {
  const t = getOrCreateTournament(tournamentId);
  const existingReplay = t.processedMutations.get(meta.clientMutationId);
  if (existingReplay) {
    return existingReplay as unknown as {
      kind: ImportKind;
      committedCount: number;
      previewSummary: Record<string, unknown>;
    };
  }

  let committedCount = 0;
  let previewSummary: Record<string, unknown> = {};

  if (kind === "entries") {
    const p = previewEntriesImport(buffer, { referenceDate: meta.referenceDate });
    const byCode = new Map(t.entries.map((existing) => [existing.entryCode, existing]));
    for (const incoming of p.entries) {
      const prev = byCode.get(incoming.entryCode);
      byCode.set(incoming.entryCode, {
        ...incoming,
        seed: incoming.seed !== null ? incoming.seed : (prev?.seed ?? null),
      });
    }
    t.entries = [...byCode.values()];
    committedCount = p.entries.length;
    previewSummary = {
      layout: p.layout,
      playerRowsCount: p.playerRowsCount,
      activeEntriesCount: p.activeEntriesCount,
      withdrawnPlayersCount: p.withdrawnPlayersCount,
      partnerOnlyCount: p.partnerOnlyCount,
      totalTransactionsSplit: p.totalTransactionsSplit,
      staleTotalMismatches: p.staleTotalMismatches.length,
      totalEntriesAfterMerge: t.entries.length,
    };
  } else if (kind === "ranking") {
    const p = previewRankingImport(buffer, {
      existingEntries: t.entries.map((e) => ({
        id: e.entryCode,
        playerName: e.playerName,
        categoryName: e.categoryName,
        clubCanonical: e.clubCanonical,
      })),
    });
    for (const row of p.rows) {
      if (
        (row.matchStatus === "EXACT" || row.matchStatus === "FUZZY") &&
        row.matchedEntry &&
        row.rank !== null
      ) {
        const entry = t.entries.find((e) => e.entryCode === row.matchedEntry!.id);
        if (entry) {
          entry.seed = row.rank;
          committedCount++;
        }
      }
    }
    previewSummary = {
      totalRowsImported: p.totalRowsImported,
      colBMismatchCount: p.colBMismatchCount,
      tiedRowsCount: p.tiedRowsCount,
      exactMatchesCount: p.exactMatchesCount,
      fuzzyMatchesCount: p.fuzzyMatchesCount,
    };
  } else {
    const p = previewTeamRostersImport(buffer, { referenceDate: meta.referenceDate });
    t.teams = p.teams.map((tm, idx) => ({
      id: tm.teamCode,
      name: tm.teamName,
      category: tm.categoryName,
      clubCanonical: tm.unitCanonical,
      clubIsIndependent: tm.unitIsIndependent,
      seed: tm.seed,
      srNo: idx + 1,
      eligibilityStatus: tm.computedEligibilityStatus,
      eligibilityErrors: tm.eligibilityErrors,
      players: tm.players.map((pl) => ({
        id: pl.externalId ?? `${tm.teamCode}-P${pl.slotIndex}`,
        name: pl.name,
        isReserve: pl.isReserve,
      })),
    }));
    committedCount = t.teams.length;
    previewSummary = {
      teamsCount: p.teamsCount,
      validTeamsCount: p.validTeamsCount,
      invalidTeamsCount: p.invalidTeamsCount,
      duplicateCrossTeamCount: p.duplicateCrossTeamCount,
    };
  }

  appendAudit(t, {
    matchId: null,
    rubberId: null,
    actorId: meta.actorId,
    actorRole: meta.actorRole,
    clientMutationId: meta.clientMutationId,
    action: "IMPORT_COMMIT",
    beforeState: null,
    afterState: { kind, committedCount, ...previewSummary },
  });

  const result = { kind, committedCount, previewSummary };
  t.processedMutations.set(meta.clientMutationId, result as unknown as Record<string, unknown>);
  return result;
}

// ============================================================================
// Groups & Draws Generation + Repair
// ============================================================================

export function generateGroupsForCategory(
  tournamentId: string,
  categoryIdOrName: string,
  opts: {
    groupSize?: number;
    qualifiersPerGroup?: number;
    directKoSeeds?: number;
    playAllRubbersInGroups?: boolean;
  } = {},
) {
  const t = getOrCreateTournament(tournamentId);
  const categoryName = resolveCategoryName(categoryIdOrName);
  const prefix = prefixOf(categoryName);

  // Team mode path
  const catTeams = t.teams.filter(
    (tm) => tm.category.toLowerCase() === categoryName.toLowerCase(),
  );
  if (t.mode === "TEAM" || catTeams.length > 0) {
    const stage1 = generateTeamStage1Groups(catTeams, {
      [categoryName]: {
        groupSize: opts.groupSize ?? 4,
        qualifiersPerGroup: opts.qualifiersPerGroup ?? 2,
        directKoSeeds: opts.directKoSeeds ?? 0,
        snakeSeeding: t.snakeSeeding,
        separateSameUnit: t.separateSameUnitInGroups,
        playAllRubbersInGroups:
          opts.playAllRubbersInGroups ?? t.playAllRubbersInGroups,
      },
    });
    const res = stage1.get(categoryName);
    if (!res) throw new Error(`No teams found for category "${categoryName}".`);
    if (res.fallbackToDirectKo) {
      return { categoryName, fallbackToDirectKo: true, groupsCount: 0, matchesCreated: 0 };
    }

    t.teamGroupsByCat.set(categoryName, res.groups);
    t.teamDirectSeedsByCat.set(categoryName, res.directSeeds);
    for (const tie of res.ties) {
      t.teamTies.set(tie.tieId, tie);
      t.matches.set(tie.tieId, {
        id: tie.tieId,
        tournamentId: t.id,
        categoryId: categoryIdOrName,
        categoryName,
        matchKind: "TEAM_TIE",
        stage: "TEAM_GROUP",
        groupNum: tie.groupNum,
        groupLetter: tie.groupLetter,
        roundNum: 1,
        roundLabel: `Group ${tie.groupNum}`,
        tableNo: null,
        scheduledTime: null,
        p1Id: tie.teamA?.id ?? null,
        p1Name: tie.teamA?.name ?? "TBD",
        p1Club: tie.teamA?.clubCanonical ?? "",
        p2Id: tie.teamX?.id ?? null,
        p2Name: tie.teamX?.name ?? "TBD",
        p2Club: tie.teamX?.clubCanonical ?? "",
        status: "QUEUED",
        rawScore: null,
        p1Games: 0,
        p2Games: 0,
        p1Points: 0,
        p2Points: 0,
        winnerSide: null,
        winnerName: null,
        drawRef: tie.drawRef,
        nextMatchId: null,
        nextSide: null,
        loserNextMatchId: null,
        loserNextSide: null,
        version: 1,
        updatedAt: new Date().toISOString(),
      });
    }
    return {
      categoryName,
      fallbackToDirectKo: false,
      groupsCount: res.groups.length,
      matchesCreated: res.ties.length,
    };
  }

  // Individual mode path
  const participants: SeedableParticipant[] = t.entries
    .filter(
      (e) =>
        e.entryStatus === "ACTIVE" &&
        e.categoryName.toLowerCase() === categoryName.toLowerCase(),
    )
    .map((e, idx) => ({
      id: e.entryCode,
      name: e.playerName,
      clubCanonical: e.clubCanonical,
      clubIsIndependent: e.clubIsIndependent,
      seed: e.seed,
      srNo: idx + 1,
    }));

  if (participants.length < 2) {
    throw new Error(`Category "${categoryName}" needs at least 2 active entries.`);
  }

  const directTarget = opts.directKoSeeds ?? directKoSeedTargetFor(t, categoryName);
  const partition = partitionDirectKoSeeds(participants, directTarget);

  if (partition.useDirectKoFallback) {
    const drawRes = generateDrawForCategory(t.id, categoryIdOrName, { forceDirectKo: true });
    return {
      categoryName,
      fallbackToDirectKo: true,
      fallbackReason: partition.fallbackReason,
      groupsCount: 0,
      matchesCreated: drawRes.matchesCreated,
    };
  }

  const groups = distributeIntoGroups(partition.groupPool, {
    groupSize: opts.groupSize ?? 4,
    snakeSeeding: t.snakeSeeding,
    separateSameUnit: t.separateSameUnitInGroups,
  });
  t.groupsByCat.set(categoryName, groups);
  t.directSeedsByCat.set(categoryName, partition.directSeeds);

  let created = 0;
  for (const ds of partition.directSeeds) {
    const dsId = `${prefix}-DS-${ds.seed}`;
    t.matches.set(dsId, {
      id: dsId,
      tournamentId: t.id,
      categoryId: categoryIdOrName,
      categoryName,
      matchKind: "INDIVIDUAL",
      stage: "STAGE_2_KO",
      roundNum: 0,
      roundLabel: `Direct Seed #${ds.seed}`,
      tableNo: null,
      scheduledTime: null,
      p1Id: ds.id,
      p1Name: ds.name,
      p1Club: ds.clubCanonical,
      p2Id: null,
      p2Name: "BYE -> Stage 2 KO",
      p2Club: "",
      status: "DIRECT_SEED",
      rawScore: null,
      p1Games: 0,
      p2Games: 0,
      p1Points: 0,
      p2Points: 0,
      winnerSide: null,
      winnerName: null,
      drawRef: "",
      nextMatchId: null,
      nextSide: null,
      loserNextMatchId: null,
      loserNextSide: null,
      version: 1,
      updatedAt: new Date().toISOString(),
    });
  }

  for (const grp of groups) {
    const pairings = generateRoundRobinPairings(grp.players);
    pairings.forEach(([p1, p2], idx) => {
      const matchId = `${prefix}-G${grp.groupNum}-M${idx + 1}`;
      t.matches.set(matchId, {
        id: matchId,
        tournamentId: t.id,
        categoryId: categoryIdOrName,
        categoryName,
        matchKind: "INDIVIDUAL",
        stage: "STAGE_1_GROUP",
        groupNum: grp.groupNum,
        groupLetter: grp.groupLetter,
        roundNum: 1,
        roundLabel: `Group ${grp.groupNum}`,
        tableNo: (created % t.tablesCount) + 1,
        scheduledTime: null,
        p1Id: p1.id,
        p1Name: p1.name,
        p1Club: p1.clubCanonical,
        p2Id: p2.id,
        p2Name: p2.name,
        p2Club: p2.clubCanonical,
        status: "QUEUED",
        rawScore: null,
        p1Games: 0,
        p2Games: 0,
        p1Points: 0,
        p2Points: 0,
        winnerSide: null,
        winnerName: null,
        drawRef: `${prefix}:G${grp.groupNum}:M${idx + 1}`,
        nextMatchId: null,
        nextSide: null,
        loserNextMatchId: null,
        loserNextSide: null,
        version: 1,
        updatedAt: new Date().toISOString(),
      });
      created++;
    });
  }

  return {
    categoryName,
    fallbackToDirectKo: false,
    directSeedsCount: partition.directSeeds.length,
    groupsCount: groups.length,
    matchesCreated: created,
  };
}

function syncBracketNodeToStore(
  t: StoredTournament,
  categoryId: string,
  node: BracketMatchNode,
  matchKind: "INDIVIDUAL" | "TEAM_TIE",
) {
  const existing = t.matches.get(node.matchId);
  t.matches.set(node.matchId, {
    id: node.matchId,
    tournamentId: t.id,
    categoryId,
    categoryName: node.category,
    matchKind,
    stage: node.stage,
    roundNum: node.roundNum,
    roundLabel: node.roundLabel,
    tableNo: existing?.tableNo ?? null,
    scheduledTime: existing?.scheduledTime ?? null,
    p1Id: node.p1?.id ?? null,
    p1Name: node.p1?.name ?? (node.roundNum === 1 ? "BYE" : "TBD"),
    p1Club: node.p1?.clubCanonical ?? "",
    p2Id: node.p2?.id ?? null,
    p2Name: node.p2?.name ?? (node.roundNum === 1 ? "BYE" : "TBD"),
    p2Club: node.p2?.clubCanonical ?? "",
    status: existing && existing.status === "DONE" ? existing.status : node.status,
    rawScore: existing?.rawScore ?? node.rawScore,
    p1Games: existing?.p1Games ?? 0,
    p2Games: existing?.p2Games ?? 0,
    p1Points: existing?.p1Points ?? 0,
    p2Points: existing?.p2Points ?? 0,
    winnerSide: existing?.winnerSide ?? node.winnerSide,
    winnerName: existing?.winnerName ?? node.winner?.name ?? null,
    drawRef: node.drawRef,
    nextMatchId: node.nextMatchId,
    nextSide: node.nextSide,
    loserNextMatchId: node.loserNextMatchId,
    loserNextSide: node.loserNextSide,
    version: existing?.version ?? 1,
    updatedAt: new Date().toISOString(),
  });
}

export function generateDrawForCategory(
  tournamentId: string,
  categoryIdOrName: string,
  opts: {
    forceDirectKo?: boolean;
    qualifiersPerGroup?: number;
    playThirdPlace?: boolean;
  } = {},
) {
  const t = getOrCreateTournament(tournamentId);
  const categoryName = resolveCategoryName(categoryIdOrName);
  const prefix = prefixOf(categoryName);

  // Team KO promotion path
  const teamGroups = t.teamGroupsByCat.get(categoryName);
  const catTeams = t.teams.filter(
    (tm) => tm.category.toLowerCase() === categoryName.toLowerCase(),
  );
  if (t.mode === "TEAM" || teamGroups) {
    if (teamGroups && !opts.forceDirectKo) {
      const grpTies = [...t.teamTies.values()].filter(
        (tie) => tie.category === categoryName && tie.stage === "TEAM_GROUP",
      );
      const { qualifiersByGroup } = computeTeamGroupStandings(
        teamGroups,
        grpTies,
        opts.qualifiersPerGroup ?? 2,
      );
      const ko = promoteTeamGroupsToKO(
        categoryName,
        qualifiersByGroup,
        t.teamDirectSeedsByCat.get(categoryName) ?? [],
        { playThirdPlace: opts.playThirdPlace ?? false },
      );
      t.teamBracketsByCat.set(categoryName, ko.bracketNodes);
      for (const tie of ko.ties) t.teamTies.set(tie.tieId, tie);
      for (const node of ko.bracketNodes) {
        syncBracketNodeToStore(t, categoryIdOrName, node, "TEAM_TIE");
      }
      return { categoryName, stage: "TEAM_KO", drawSize: ko.drawSize, matchesCreated: ko.ties.length };
    }
    const ko = buildDirectTeamKO(categoryName, catTeams, {
      playThirdPlace: opts.playThirdPlace ?? false,
    });
    t.teamBracketsByCat.set(categoryName, ko.bracketNodes);
    for (const tie of ko.ties) t.teamTies.set(tie.tieId, tie);
    for (const node of ko.bracketNodes) {
      syncBracketNodeToStore(t, categoryIdOrName, node, "TEAM_TIE");
    }
    return { categoryName, stage: "TEAM_KO", drawSize: ko.drawSize, matchesCreated: ko.ties.length };
  }

  // Individual Stage 2 promotion if groups exist
  const groups = t.groupsByCat.get(categoryName);
  if (groups && !opts.forceDirectKo) {
    const qualifiersByGroup: Array<Stage2Qualifier<SeedableParticipant>[]> = [];
    for (const grp of groups) {
      const grpMatches = [...t.matches.values()].filter(
        (m) =>
          m.categoryName === categoryName &&
          m.stage === "STAGE_1_GROUP" &&
          m.groupNum === grp.groupNum &&
          m.winnerSide !== null &&
          m.p1Id &&
          m.p2Id,
      );
      const standings = computeGroupStandings(
        grp.players,
        grpMatches.map((m) => ({
          p1Id: m.p1Id!,
          p2Id: m.p2Id!,
          winnerSide: m.winnerSide!,
          status: m.status === "WALKOVER" ? "WALKOVER" : "DONE",
          p1Games: m.p1Games,
          p2Games: m.p2Games,
          p1Points: m.p1Points,
          p2Points: m.p2Points,
        })),
        { qualifiersCount: opts.qualifiersPerGroup ?? 1 },
      );
      qualifiersByGroup.push(
        standings
          .filter((s) => s.qualTag !== null)
          .map((s) => ({
            participant: s.participant,
            groupNum: grp.groupNum,
            groupLetter: grp.groupLetter,
            groupPos: s.position,
          })),
      );
    }

    const directSeeds = t.directSeedsByCat.get(categoryName) ?? [];
    const totalQuals = qualifiersByGroup.reduce((s, g) => s + g.length, 0);
    const drawSize = computeStage2DrawSize(
      directSeeds.length,
      totalQuals,
      directKoSeedTargetFor(t, categoryName),
      t.autoSizeKoToSeeds,
    );
    const slots = placeStage2Qualifiers(qualifiersByGroup, drawSize, directSeeds, {
      snakeSeeding: t.snakeSeeding,
    });
    const bracket = buildKnockoutBracket(slots, {
      category: categoryName,
      catPrefix: prefix,
      stage: "STAGE_2_KO",
      playThirdPlace: opts.playThirdPlace ?? false,
    });
    t.bracketsByCat.set(categoryName, bracket);
    for (const node of bracket) syncBracketNodeToStore(t, categoryIdOrName, node, "INDIVIDUAL");
    return { categoryName, stage: "STAGE_2_KO", drawSize, matchesCreated: bracket.length };
  }

  // Direct KO
  const participants: SeedableParticipant[] = t.entries
    .filter(
      (e) =>
        e.entryStatus === "ACTIVE" &&
        e.categoryName.toLowerCase() === categoryName.toLowerCase(),
    )
    .map((e, idx) => ({
      id: e.entryCode,
      name: e.playerName,
      clubCanonical: e.clubCanonical,
      clubIsIndependent: e.clubIsIndependent,
      seed: e.seed,
      srNo: idx + 1,
    }));
  if (participants.length < 2) {
    throw new Error(`Category "${categoryName}" needs at least 2 active entries.`);
  }
  const drawSize = nextPow2(participants.length);
  const slots = placeDirectKoSeeds(participants, drawSize);
  const bracket = buildKnockoutBracket(slots, {
    category: categoryName,
    catPrefix: prefix,
    stage: "DIRECT_KO",
    playThirdPlace: opts.playThirdPlace ?? false,
  });
  t.bracketsByCat.set(categoryName, bracket);
  for (const node of bracket) syncBracketNodeToStore(t, categoryIdOrName, node, "INDIVIDUAL");
  return { categoryName, stage: "DIRECT_KO", drawSize, matchesCreated: bracket.length };
}

export function repairDrawsForCategory(tournamentId: string, categoryIdOrName: string) {
  const t = getOrCreateTournament(tournamentId);
  const categoryName = resolveCategoryName(categoryIdOrName);
  const bracket =
    t.bracketsByCat.get(categoryName) ?? t.teamBracketsByCat.get(categoryName);
  if (!bracket) {
    throw new Error(`No knockout bracket found for "${categoryName}".`);
  }
  const repaired = repairBracketLinks(bracket);
  const kind = t.teamBracketsByCat.has(categoryName) ? "TEAM_TIE" : "INDIVIDUAL";
  for (const node of bracket) syncBracketNodeToStore(t, categoryIdOrName, node, kind);
  return { categoryName, repairedLinks: repaired };
}

// ============================================================================
// Match Scoring, Bulk Score, Rubbers & Lineup Locks (with 409 Conflict Diff!)
// ============================================================================

export function recordMatchScore(
  tournamentId: string,
  matchId: string,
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
  const t = getOrCreateTournament(tournamentId);

  // Idempotent offline replay check
  const prev = t.processedMutations.get(input.clientMutationId);
  if (prev) return { replayed: true, match: prev };

  const match = t.matches.get(matchId);
  if (!match) throw new Error(`Match "${matchId}" not found.`);

  if (
    !input.forceOverride &&
    input.expectedVersion !== undefined &&
    input.expectedVersion !== match.version
  ) {
    throw new ConflictError(
      `Version conflict on match ${matchId}: client expected v${input.expectedVersion}, server is at v${match.version}.`,
      { ...match },
      { ...input },
    );
  }

  const parsed = parseMatchScore(input.rawScore, input.winnerSide ?? null);
  if (!parsed.ok || (parsed.winnerSide !== 1 && parsed.winnerSide !== 2)) {
    throw new Error(parsed.error ?? "Invalid score.");
  }

  const before = { ...match };
  match.rawScore = input.rawScore;
  match.p1Games = parsed.p1Games;
  match.p2Games = parsed.p2Games;
  match.p1Points = parsed.p1Points;
  match.p2Points = parsed.p2Points;
  match.winnerSide = parsed.winnerSide;
  match.winnerName = parsed.winnerSide === 1 ? match.p1Name : match.p2Name;
  match.status = parsed.status ?? "DONE";
  match.version += 1;
  match.updatedAt = new Date().toISOString();

  // Propagate in KO bracket graph if applicable
  const bracket = t.bracketsByCat.get(match.categoryName);
  if (bracket && bracket.some((b) => b.matchId === match.id)) {
    advanceBracketResult(
      bracket,
      match.id,
      parsed.winnerSide,
      parsed.summary,
      parsed.status ?? "DONE",
    );
    for (const node of bracket) {
      if (node.matchId !== match.id) {
        syncBracketNodeToStore(t, match.categoryId, node, "INDIVIDUAL");
      }
    }
  }

  appendAudit(t, {
    matchId: match.id,
    rubberId: null,
    actorId: input.actorId,
    actorRole: input.actorRole,
    clientMutationId: input.clientMutationId,
    action: before.winnerSide !== null ? "SCORE_EDIT" : (parsed.status === "WALKOVER" ? "WALKOVER" : "SCORE_SET"),
    beforeState: {
      rawScore: before.rawScore,
      status: before.status,
      winnerName: before.winnerName,
      version: before.version,
    },
    afterState: {
      rawScore: match.rawScore,
      status: match.status,
      winnerName: match.winnerName,
      version: match.version,
    },
    reason: input.reason,
  });

  t.processedMutations.set(input.clientMutationId, { ...match });

  // Broadcast live courtboard update via SSE
  publishCourtboardEvent(t.id, "match.updated", {
    matchId: match.id,
    tableNo: match.tableNo,
    status: match.status,
    rawScore: match.rawScore,
    winnerName: match.winnerName,
    version: match.version,
  });

  // Best-effort Drizzle PostgreSQL mirror when DATABASE_URL is configured
  const db = getDbIfConfigured();
  if (db) {
    const latestAudit = t.auditLogs[t.auditLogs.length - 1]!;
    void persistMatchScoreToDb(db, t.id, match, latestAudit).catch(() => {});
  }

  return { replayed: false, match: { ...match } };
}

export function recordRubberScore(
  tournamentId: string,
  rubberKey: string, // "<tieId>::<rubberCode>" OR pass tieId + rubberCode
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
  const t = getOrCreateTournament(tournamentId);
  const prev = t.processedMutations.get(input.clientMutationId);
  if (prev) return { replayed: true, result: prev };

  const [splitTie, splitCode] = rubberKey.split("::");
  const tieId = input.tieId ?? splitTie ?? "";
  const rubberCode = input.rubberCode ?? splitCode ?? "";

  const tie = t.teamTies.get(tieId);
  if (!tie) throw new Error(`Team tie "${tieId}" not found.`);
  const storedMatch = t.matches.get(tieId);
  if (
    storedMatch &&
    input.expectedVersion !== undefined &&
    input.expectedVersion !== storedMatch.version
  ) {
    throw new ConflictError(
      `Version conflict on tie ${tieId}: client expected v${input.expectedVersion}, server is at v${storedMatch.version}.`,
      { ...storedMatch, rubbers: tie.rubbers },
      { ...input },
    );
  }

  scoreTeamRubber(tie, rubberCode, input.rawScore, input.winnerSide ?? null);

  if (storedMatch) {
    storedMatch.rawScore = `${tie.rubbersWonA}-${tie.rubbersWonX}`;
    storedMatch.p1Games = tie.rubbersWonA;
    storedMatch.p2Games = tie.rubbersWonX;
    storedMatch.winnerSide = tie.winnerSide;
    storedMatch.winnerName = tie.winnerTeam?.name ?? null;
    storedMatch.status = tie.status;
    storedMatch.version += 1;
    storedMatch.updatedAt = new Date().toISOString();
  }

  const teamBracket = t.teamBracketsByCat.get(tie.category);
  if (teamBracket && tie.winnerSide && tie.stage !== "TEAM_GROUP") {
    const tiesInCat = [...t.teamTies.values()].filter((x) => x.category === tie.category);
    advanceTeamTieWinner(teamBracket, tiesInCat, tie);
    for (const node of teamBracket) {
      syncBracketNodeToStore(t, storedMatch?.categoryId ?? tie.category, node, "TEAM_TIE");
    }
  }

  appendAudit(t, {
    matchId: tieId,
    rubberId: `${tieId}::${rubberCode}`,
    actorId: input.actorId,
    actorRole: input.actorRole,
    clientMutationId: input.clientMutationId,
    action: "SCORE_SET",
    beforeState: null,
    afterState: {
      rubberCode,
      rawScore: input.rawScore,
      teamScore: `${tie.rubbersWonA}-${tie.rubbersWonX}`,
      tieWinner: tie.winnerTeam?.name ?? null,
      deadRubbers: tie.rubbers.filter((r) => r.isDead).map((r) => r.code),
    },
  });

  const result = {
    tieId: tie.tieId,
    rubberCode,
    rubbersWonA: tie.rubbersWonA,
    rubbersWonX: tie.rubbersWonX,
    status: tie.status,
    winnerTeam: tie.winnerTeam?.name ?? null,
    lineupLockedA: tie.lineupA?.status === "LOCKED",
    lineupLockedX: tie.lineupX?.status === "LOCKED",
    deadRubbers: tie.rubbers.filter((r) => r.isDead).map((r) => r.code),
    version: storedMatch?.version ?? 1,
    rubbers: tie.rubbers,
  };
  t.processedMutations.set(input.clientMutationId, result);
  publishCourtboardEvent(t.id, "rubber.updated", {
    tieId: tie.tieId,
    rubberCode,
    teamScore: `${tie.rubbersWonA}-${tie.rubbersWonX}`,
    deadRubbers: result.deadRubbers,
    status: tie.status,
  });
  return { replayed: false, result };
}

export function manageTieLineup(
  tournamentId: string,
  tieId: string,
  action:
    | { type: "SUBMIT"; side: "A" | "X"; assignments: Record<string, string | string[]> }
    | { type: "LOCK"; reason?: "MANUAL_LOCK" | "TIE_STARTED" | "REFEREE_OVERRIDE" }
    | {
        type: "SUB";
        side: "A" | "X";
        slotKey: string;
        inPlayerId: string;
        reason: string;
        approvedBy: string;
        actorRole: UserRole;
      },
) {
  const t = getOrCreateTournament(tournamentId);
  const tie = t.teamTies.get(tieId);
  if (!tie) throw new Error(`Team tie "${tieId}" not found.`);

  if (action.type === "SUBMIT") {
    return submitTieLineup(tie, action.side, action.assignments);
  }
  if (action.type === "LOCK") {
    lockTieLineups(tie, action.reason ?? "MANUAL_LOCK");
    return { tieId, lineupA: tie.lineupA, lineupX: tie.lineupX };
  }
  return substituteReservePlayer(tie, action.side, action.slotKey, action.inPlayerId, {
    reason: action.reason,
    approvedBy: action.approvedBy,
    actorRole: action.actorRole === "PUBLIC" ? "UMPIRE" : action.actorRole,
  });
}

// ============================================================================
// Live Courtboard Timers, Public Registration & Demo Seed
// ============================================================================

export function updateMatchStatusAndTimer(
  tournamentId: string,
  matchId: string,
  patch: {
    status?: "QUEUED" | "CALLED" | "ON_COURT" | "WALKOVER";
    tableNo?: number | null;
    startKnockupMins?: number;
    startNoShowMins?: number;
    winnerSide?: 1 | 2;
  },
) {
  const t = getOrCreateTournament(tournamentId);
  const match = t.matches.get(matchId);
  if (!match) throw new Error(`Match "${matchId}" not found.`);

  const nowMs = Date.now();
  if (patch.tableNo !== undefined) match.tableNo = patch.tableNo;
  if (patch.status) match.status = patch.status;

  if (patch.status === "CALLED") {
    match.callStartedAt = new Date(nowMs).toISOString();
    match.walkoverDeadlineAt = new Date(
      nowMs + (patch.startNoShowMins ?? 5) * 60_000,
    ).toISOString();
    match.knockupEndsAt = null;
  } else if (patch.status === "ON_COURT") {
    match.knockupEndsAt = new Date(
      nowMs + (patch.startKnockupMins ?? 3) * 60_000,
    ).toISOString();
    match.walkoverDeadlineAt = null;
  } else if (patch.status === "WALKOVER" && patch.winnerSide) {
    match.winnerSide = patch.winnerSide;
    match.winnerName = patch.winnerSide === 1 ? match.p1Name : match.p2Name;
    match.rawScore = "WO";
    match.p1Games = patch.winnerSide === 1 ? 3 : 0;
    match.p2Games = patch.winnerSide === 2 ? 3 : 0;
    match.walkoverDeadlineAt = null;
    match.knockupEndsAt = null;
  }

  match.version += 1;
  match.updatedAt = new Date(nowMs).toISOString();

  publishCourtboardEvent(
    t.id,
    patch.status === "CALLED" ? "table.called" : "timer.updated",
    {
      matchId: match.id,
      tableNo: match.tableNo,
      status: match.status,
      knockupEndsAt: match.knockupEndsAt,
      walkoverDeadlineAt: match.walkoverDeadlineAt,
    },
  );
  return { ...match };
}

export function registerPublicPlayer(
  tournamentId: string,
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
  const t = getOrCreateTournament(tournamentId);
  const name = payload.name.replace(/\s+/g, " ").trim();
  const phone = payload.phone.replace(/\D/g, "");
  const utr = payload.utr.trim();

  if (!name) throw new Error("Player full name is required.");
  if (phone.length < 10) throw new Error("Valid 10-digit WhatsApp/mobile number is required.");
  if (payload.gender !== "MALE" && payload.gender !== "FEMALE") {
    throw new Error("Gender must be MALE or FEMALE.");
  }
  if (!payload.dob || !/^\d{4}-\d{2}-\d{2}$/.test(payload.dob)) {
    throw new Error("Valid Date of Birth (YYYY-MM-DD) is required.");
  }
  if (!utr) throw new Error("UPI UTR / Payment Reference Number is required.");
  if (!Array.isArray(payload.categoryIds) || payload.categoryIds.length === 0) {
    throw new Error("Select at least one category.");
  }

  const refDate = payload.referenceDate ?? new Date().toISOString().slice(0, 10);
  if (payload.dob > refDate) {
    throw new Error(`Date of Birth (${payload.dob}) cannot be in the future.`);
  }

  const existingKeys = new Set(
    t.entries
      .filter((e) => e.entryStatus === "ACTIVE")
      .map((e) => `${e.playerName.toLowerCase()}|${e.categoryName.toLowerCase()}`),
  );

  let nextSeq = t.entries.length + 1;
  let totalFeeInr = 0;
  const created: ImportedEntryPreview[] = [];

  for (const catId of payload.categoryIds) {
    const cat = DEFAULT_CATEGORIES.find((c) => c.id === catId || c.code === catId);
    if (!cat) throw new Error(`Unknown category "${catId}".`);

    if (cat.gender !== "ALL" && cat.gender !== "MIXED" && cat.gender !== payload.gender) {
      throw new Error(`${cat.name} is restricted to ${cat.gender} players.`);
    }
    if (cat.minDob && payload.dob < cat.minDob) {
      throw new Error(
        `Player is over-age for ${cat.name} (DOB must be on/after ${cat.minDob}).`,
      );
    }
    if (cat.maxDob && payload.dob > cat.maxDob) {
      throw new Error(
        `Player is under-age for veteran ${cat.name} (DOB must be on/before ${cat.maxDob}).`,
      );
    }
    if (cat.eventKind === "DOUBLES" && !payload.partnerName?.trim()) {
      throw new Error(`${cat.name} requires a Doubles Partner Name.`);
    }

    const dupKey = `${name.toLowerCase()}|${cat.name.toLowerCase()}`;
    if (existingKeys.has(dupKey)) {
      throw new Error(`${name} is already registered in ${cat.name}.`);
    }
    existingKeys.add(dupKey);

    const entry: ImportedEntryPreview = {
      sourceRow: nextSeq,
      entryCode: `E-${String(nextSeq++).padStart(3, "0")}`,
      playerName: name,
      externalPlayerCode: null,
      dobIso: payload.dob,
      dobRaw: payload.dob,
      clubRaw: payload.club || "Independent",
      clubCanonical: payload.club.trim() || "Independent",
      clubIsIndependent: !payload.club.trim() || payload.club.trim().toLowerCase() === "independent",
      phone,
      email: payload.email?.trim() ?? "",
      categoryName: cat.name,
      partnerRawName: cat.eventKind === "DOUBLES" ? (payload.partnerName?.trim() ?? null) : null,
      partnerRawPhone: cat.eventKind === "DOUBLES" ? (payload.partnerPhone?.replace(/\D/g, "") ?? null) : null,
      seed: null,
      feeInr: cat.feeInr,
      feeNote: null,
      totalPaymentInr: 0,
      paidStatus: "PENDING",
      entryStatus: "ACTIVE",
      transactions: [
        {
          refType: /^\d{12}$/.test(utr) ? "UPI_UTR" : "OTHER",
          referenceCode: utr,
          rawLine: utr,
        },
      ],
      warnings: [],
    };
    totalFeeInr += cat.feeInr;
    created.push(entry);
  }

  for (const e of created) {
    e.totalPaymentInr = totalFeeInr;
    t.entries.push(e);
  }

  const db = getDbIfConfigured();
  if (db) void persistEntriesToDb(db, t.id, created).catch(() => {});

  return {
    count: created.length,
    totalFeeInr,
    entries: created.map((c) => ({ entryCode: c.entryCode, categoryName: c.categoryName, feeInr: c.feeInr })),
  };
}

export function listMatchesAndTies(tournamentId: string) {
  const t = getOrCreateTournament(tournamentId);
  if (t.matches.size === 0 && t.entries.length === 0 && t.teams.length === 0) {
    seedDemoData(t);
  }
  const allMatches = [...t.matches.values()];
  const tables = Array.from({ length: t.tablesCount }, (_, i) => {
    const tableNo = i + 1;
    const onCourt = allMatches.find((m) => m.tableNo === tableNo && m.status === "ON_COURT");
    const called = allMatches.find((m) => m.tableNo === tableNo && m.status === "CALLED");
    const nextQueued = allMatches.find((m) => m.tableNo === tableNo && m.status === "QUEUED");
    return {
      tableNo,
      active: onCourt ?? called ?? null,
      nextQueued: nextQueued ?? null,
    };
  });
  return {
    tournament: {
      id: t.id,
      name: t.name,
      venue: t.venue,
      organiser: t.organiser,
      level: t.level,
      startDate: t.startDate,
      endDate: t.endDate,
      upiId: t.upiId,
      payeeName: t.payeeName,
      mode: t.mode,
      tablesCount: t.tablesCount,
      playAllRubbersInGroups: t.playAllRubbersInGroups,
    },
    tables,
    matches: allMatches,
    teamTies: [...t.teamTies.values()],
  };
}

function seedDemoData(t: StoredTournament) {
  // Seed a compact playable sample (Men's Singles + Men's Team tie) so TV/Umpire/Desk views are immediately alive
  const msPlayers = [
    { id: "E-101", name: "Ved Panchal", club: "TTAB", seed: 1 },
    { id: "E-102", name: "Jalay Mehta", club: "Deesha", seed: 2 },
    { id: "E-103", name: "Pratham Madlani", club: "Shree", seed: 3 },
    { id: "E-104", name: "Chirag Golaniya", club: "City TT", seed: 4 },
  ];
  const now = Date.now();
  t.matches.set("MS-R1-M1", {
    id: "MS-R1-M1",
    tournamentId: t.id,
    categoryId: "mens_open",
    categoryName: "Men's Open Singles",
    matchKind: "INDIVIDUAL",
    stage: "DIRECT_KO",
    roundNum: 1,
    roundLabel: "Semifinals",
    tableNo: 1,
    scheduledTime: null,
    knockupEndsAt: new Date(now + 180_000).toISOString(),
    p1Id: msPlayers[0]!.id,
    p1Name: msPlayers[0]!.name,
    p1Club: msPlayers[0]!.club,
    p2Id: msPlayers[3]!.id,
    p2Name: msPlayers[3]!.name,
    p2Club: msPlayers[3]!.club,
    status: "ON_COURT",
    rawScore: null,
    p1Games: 0,
    p2Games: 0,
    p1Points: 0,
    p2Points: 0,
    winnerSide: null,
    winnerName: null,
    drawRef: "MS:R1:M1",
    nextMatchId: "MS-R2-M1",
    nextSide: "P1",
    loserNextMatchId: null,
    loserNextSide: null,
    version: 1,
    updatedAt: new Date(now).toISOString(),
  });
  t.matches.set("MS-R1-M2", {
    id: "MS-R1-M2",
    tournamentId: t.id,
    categoryId: "mens_open",
    categoryName: "Men's Open Singles",
    matchKind: "INDIVIDUAL",
    stage: "DIRECT_KO",
    roundNum: 1,
    roundLabel: "Semifinals",
    tableNo: 2,
    scheduledTime: null,
    walkoverDeadlineAt: new Date(now + 300_000).toISOString(),
    p1Id: msPlayers[1]!.id,
    p1Name: msPlayers[1]!.name,
    p1Club: msPlayers[1]!.club,
    p2Id: msPlayers[2]!.id,
    p2Name: msPlayers[2]!.name,
    p2Club: msPlayers[2]!.club,
    status: "CALLED",
    rawScore: null,
    p1Games: 0,
    p2Games: 0,
    p1Points: 0,
    p2Points: 0,
    winnerSide: null,
    winnerName: null,
    drawRef: "MS:R1:M2",
    nextMatchId: "MS-R2-M1",
    nextSide: "P2",
    loserNextMatchId: null,
    loserNextSide: null,
    version: 1,
    updatedAt: new Date(now).toISOString(),
  });

  // Sample Team tie for Umpire lineup lock / dead-rubber demonstration
  const teamA: TeamRosterEntry = {
    id: "T-01",
    name: "TTAB Vadodara A",
    category: "Men's Team",
    clubCanonical: "TTAB",
    seed: 1,
    srNo: 1,
    eligibilityStatus: "VALID",
    players: [
      { id: "T1-P1", name: "Ved Panchal" },
      { id: "T1-P2", name: "Tirth Soni" },
      { id: "T1-P3", name: "Aum Dave" },
      { id: "T1-R1", name: "Vyom Patel", isReserve: true },
    ],
  };
  const teamX: TeamRosterEntry = {
    id: "T-02",
    name: "Deesha Academy",
    category: "Men's Team",
    clubCanonical: "Deesha",
    seed: 2,
    srNo: 2,
    eligibilityStatus: "VALID",
    players: [
      { id: "T2-P1", name: "Jalay Mehta" },
      { id: "T2-P2", name: "Dhyan Vasavada" },
      { id: "T2-P3", name: "Dhairya Kadchhi" },
      { id: "T2-R1", name: "Aalap Patel", isReserve: true },
    ],
  };
  t.teams.push(teamA, teamX);
  const demoStage1 = generateTeamStage1Groups([teamA, teamX], {
    "Men's Team": { format: "SWAYTHLING_5", groupSize: 2, playAllRubbersInGroups: false },
  });
  const demoTie = demoStage1.get("Men's Team")?.ties[0];
  if (demoTie) {
    submitTieLineup(demoTie, "A", { A: "T1-P1", B: "T1-P2", C: "T1-P3" });
    submitTieLineup(demoTie, "X", { X: "T2-P1", Y: "T2-P2", Z: "T2-P3" });
    t.teamTies.set(demoTie.tieId, demoTie);
  }
}

// ============================================================================
// PressResult & Full Snapshot Archive
// ============================================================================

export function buildAndSavePressResult(tournamentId: string): PressBulletin {
  const t = getOrCreateTournament(tournamentId);
  const allNodes: BracketMatchNode[] = [
    ...[...t.bracketsByCat.values()].flat(),
    ...[...t.teamBracketsByCat.values()].flat(),
  ];
  const bulletin = generatePressBulletin(t.name, t.mode, allNodes, {
    organiser: t.organiser,
    venue: t.venue,
    level: t.level,
  });
  t.latestPressResult = bulletin;

  publishCourtboardEvent(t.id, "press.published", {
    rollOfHonourCount: bulletin.rollOfHonour.length,
    keyResultsCount: bulletin.keyResults.length,
  });

  const db = getDbIfConfigured();
  if (db) void persistPressResultToDb(db, t.id, bulletin).catch(() => {});

  return bulletin;
}

export function buildTournamentJsonSnapshot(tournamentId: string) {
  const t = getOrCreateTournament(tournamentId);
  return {
    exportedAt: new Date().toISOString(),
    schemaVersion: "1.0",
    tournament: {
      id: t.id,
      name: t.name,
      organiser: t.organiser,
      venue: t.venue,
      mode: t.mode,
      tablesCount: t.tablesCount,
      directKoSeeds: t.directKoSeeds,
      autoSizeKoToSeeds: t.autoSizeKoToSeeds,
      snakeSeeding: t.snakeSeeding,
      separateSameUnitInGroups: t.separateSameUnitInGroups,
      playAllRubbersInGroups: t.playAllRubbersInGroups,
    },
    entries: t.entries,
    teams: t.teams,
    matches: [...t.matches.values()],
    teamTies: [...t.teamTies.values()],
    auditLogs: t.auditLogs,
    latestPressResult: t.latestPressResult,
  };
}

// ============================================================================
// DB-First Async API Entrypoints (Direct Drizzle when DATABASE_URL is set;
// in-memory fallback strictly when DATABASE_URL is unset)
// ============================================================================

export async function getDashboardKPIsAsync(
  tournamentId: string,
): Promise<DashboardKPIs> {
  const db = getDbIfConfigured();
  if (db) {
    return selectDashboardKPIsFromDb(db, tournamentId);
  }
  return getDashboardKPIs(tournamentId);
}

export async function updateTournamentSettingsAsync(
  tournamentId: string,
  patch: {
    mode?: TournamentMode;
    playAllRubbersInGroups?: boolean;
    directKoSeeds?: number;
    tablesCount?: number;
  },
): Promise<DashboardKPIs> {
  const db = getDbIfConfigured();
  if (db) {
    const kpis = await updateTournamentSettingsInDb(db, tournamentId, patch);
    publishCourtboardEvent(tournamentId, "settings.updated", {
      mode: kpis.mode,
      playAllRubbersInGroups: kpis.playAllRubbersInGroups,
    });
    return kpis;
  }
  const t = getOrCreateTournament(tournamentId);
  if (patch.mode && ["DIRECT_KO", "GROUPS_TO_KO", "TEAM"].includes(patch.mode)) {
    t.mode = patch.mode;
  }
  if (typeof patch.playAllRubbersInGroups === "boolean") {
    t.playAllRubbersInGroups = patch.playAllRubbersInGroups;
  }
  if (typeof patch.directKoSeeds === "number" && patch.directKoSeeds >= 0) {
    t.directKoSeeds = Math.floor(patch.directKoSeeds);
  }
  if (typeof patch.tablesCount === "number" && patch.tablesCount >= 1) {
    t.tablesCount = Math.floor(patch.tablesCount);
  }
  publishCourtboardEvent(t.id, "settings.updated", {
    mode: t.mode,
    playAllRubbersInGroups: t.playAllRubbersInGroups,
  });
  return getDashboardKPIs(tournamentId);
}

export async function listMatchesAndTiesAsync(
  tournamentId: string,
  opts?: { limit?: number; status?: string; stage?: string; categoryId?: string },
) {
  const db = getDbIfConfigured();
  if (db) {
    return selectMatchesAndTiesFromDb(db, tournamentId, opts);
  }
  const res = listMatchesAndTies(tournamentId);
  if (!opts) return res;
  let filtered = res.matches;
  if (opts.status) filtered = filtered.filter((m) => m.status === opts.status);
  if (opts.stage) filtered = filtered.filter((m) => m.stage === opts.stage);
  if (opts.categoryId) filtered = filtered.filter((m) => m.categoryId === opts.categoryId);
  if (opts.limit && opts.limit > 0) filtered = filtered.slice(0, Math.floor(opts.limit));
  return { ...res, matches: filtered };
}

export async function recordMatchScoreAsync(
  tournamentId: string,
  matchId: string,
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
  const db = getDbIfConfigured();
  if (db) {
    const res = await recordMatchScoreInDbTx(db, tournamentId, matchId, input);
    if (!res.replayed) {
      // Recompute group standings if this match belongs to a group
      const [mRow] = await db
        .select({
          tournamentId: matches.tournamentId,
          categoryId: matches.categoryId,
          groupId: matches.groupId,
        })
        .from(matches)
        .where(and(eq(matches.matchCode, matchId)))
        .limit(1);
      if (mRow?.groupId) {
        await recomputeGroupStandingsInDb(db, mRow.tournamentId, mRow.categoryId, mRow.groupId);
      }
      publishCourtboardEvent(tournamentId, "match.updated", {
        matchId: res.match.id,
        status: res.match.status,
        rawScore: res.match.rawScore,
        version: res.match.version,
      });
    }
    return res;
  }
  return recordMatchScore(tournamentId, matchId, input);
}

export async function listTournamentsAsync(): Promise<
  Array<TournamentSummary & { entriesCount: number; matchesCount: number }>
> {
  const db = getDbIfConfigured();
  if (db) {
    return listTournamentsFromDb(db);
  }
  const store = getStoreMap();
  if (store.size === 0) {
    getOrCreateTournament("bdttc-2026");
  }
  return [...store.values()].map((t) => ({
    slug: t.slug,
    name: t.name,
    organiser: t.organiser,
    venue: t.venue,
    level: t.level,
    mode: t.mode,
    tablesCount: t.tablesCount,
    startDate: t.startDate,
    endDate: t.endDate,
    playAllRubbersInGroups: t.playAllRubbersInGroups,
    upiId: t.upiId,
    payeeName: t.payeeName,
    entriesCount: t.entries.length,
    matchesCount: t.matches.size,
  }));
}

export async function createTournamentAsync(input: {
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
}): Promise<TournamentSummary> {
  const db = getDbIfConfigured();
  if (db) {
    return createTournamentInDb(db, input);
  }
  const slug = slugifyTournamentCode(input.slug || input.name);
  if (!slug) {
    throw new Error("A valid tournament slug or name is required.");
  }
  const store = getStoreMap();
  if (store.has(slug)) {
    const err = new Error(`Tournament with slug "${slug}" already exists.`) as Error & {
      status?: number;
    };
    err.status = 409;
    throw err;
  }
  const t = createDefaultTournament(slug);
  t.name = input.name.trim();
  t.organiser = (input.organiser ?? "").trim();
  t.venue = (input.venue ?? "").trim();
  t.level = input.level ?? "DISTRICT";
  t.mode = input.mode ?? "GROUPS_TO_KO";
  t.tablesCount = Math.max(1, Math.min(64, Math.floor(input.tablesCount ?? 6)));
  t.startDate = input.startDate || null;
  t.endDate = input.endDate || null;
  t.playAllRubbersInGroups = Boolean(input.playAllRubbersInGroups);
  t.upiId = (input.upiId ?? "").trim();
  t.payeeName = (input.payeeName ?? "").trim();
  store.set(slug, t);
  return {
    slug: t.slug,
    name: t.name,
    organiser: t.organiser,
    venue: t.venue,
    level: t.level,
    mode: t.mode,
    tablesCount: t.tablesCount,
    startDate: t.startDate,
    endDate: t.endDate,
    playAllRubbersInGroups: t.playAllRubbersInGroups,
    upiId: t.upiId,
    payeeName: t.payeeName,
  };
}

export async function buildAndSavePressResultAsync(
  tournamentId: string,
): Promise<PressBulletin> {
  const db = getDbIfConfigured();
  if (!db) {
    return buildAndSavePressResult(tournamentId);
  }
  const data = await selectMatchesAndTiesFromDb(db, tournamentId);
  const koNodes: BracketMatchNode[] = data.matches
    .filter((m) => m.stage !== "STAGE_1_GROUP" && m.stage !== "TEAM_GROUP")
    .map((m) => ({
      matchId: m.id,
      category: m.categoryName,
      stage: m.stage === "PLAYOFF_3RD" ? "PLAYOFF_3RD" : m.stage === "TEAM_KO" ? "TEAM_KO" : m.stage === "DIRECT_KO" ? "DIRECT_KO" : "STAGE_2_KO",
      roundNum: m.roundNum,
      roundLabel: m.roundLabel,
      matchInRound: 1,
      drawRef: m.drawRef,
      slotIndex: 0,
      p1: m.p1Id ? { id: m.p1Id, name: m.p1Name, clubCanonical: m.p1Club, clubIsIndependent: false, seed: null, srNo: 0 } : null,
      p2: m.p2Id ? { id: m.p2Id, name: m.p2Name, clubCanonical: m.p2Club, clubIsIndependent: false, seed: null, srNo: 0 } : null,
      p1Label: m.p1Name,
      p2Label: m.p2Name,
      status:
        m.status === "DONE" || m.status === "WALKOVER" || m.status === "RETIRED" || m.status === "BYE" || m.status === "WAITING" || m.status === "QUEUED" || m.status === "ON_COURT"
          ? m.status
          : "WAITING",
      rawScore: m.rawScore,
      winnerSide: m.winnerSide,
      winner:
        m.winnerSide === 1 && m.p1Id
          ? { id: m.p1Id, name: m.p1Name, clubCanonical: m.p1Club, clubIsIndependent: false, seed: null, srNo: 0 }
          : m.winnerSide === 2 && m.p2Id
            ? { id: m.p2Id, name: m.p2Name, clubCanonical: m.p2Club, clubIsIndependent: false, seed: null, srNo: 0 }
            : null,
      nextMatchId: m.nextMatchId,
      nextSide: m.nextSide,
      loserNextMatchId: m.loserNextMatchId,
      loserNextSide: m.loserNextSide,
    }));
  const bulletin = generatePressBulletin(
    data.tournament.name,
    data.tournament.mode,
    koNodes,
    {
      organiser: data.tournament.organiser,
      venue: data.tournament.venue,
      level: data.tournament.level,
    },
  );
  await persistPressResultToDb(db, tournamentId, bulletin).catch(() => {});
  return bulletin;
}

export async function getTournamentCategoriesAsync(tournamentId: string): Promise<{
  tournamentId: string;
  tournamentName: string;
  mode: TournamentMode;
  categories: TournamentCategorySummary[];
}> {
  const db = getDbIfConfigured();
  if (db) {
    return selectTournamentCategoriesFromDb(db, tournamentId);
  }
  const t = getOrCreateTournament(tournamentId);
  const categories = DEFAULT_CATEGORIES.map((c) => {
    const catEntries = t.entries.filter(
      (e) => e.categoryName.toLowerCase() === c.name.toLowerCase(),
    );
    const activeEntries = catEntries.filter((e) => e.entryStatus === "ACTIVE");
    const seededEntries = activeEntries.filter((e) => e.seed !== null);
    const catTeams = t.teams.filter(
      (tm) => tm.category.toLowerCase() === c.name.toLowerCase(),
    );
    const catMatches = [...t.matches.values()].filter(
      (m) =>
        m.categoryName.toLowerCase() === c.name.toLowerCase() &&
        m.status !== "BYE",
    );
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      eventKind: c.eventKind,
      gender: c.gender,
      activeEntries: activeEntries.length,
      totalEntries: catEntries.length,
      seededEntries: seededEntries.length,
      teamsCount: catTeams.length,
      matchesCount: catMatches.length,
    };
  }).sort((a, b) => {
    const countA = t.mode === "TEAM" ? a.teamsCount || a.activeEntries : a.activeEntries;
    const countB = t.mode === "TEAM" ? b.teamsCount || b.activeEntries : b.activeEntries;
    if (countB !== countA) return countB - countA;
    return a.name.localeCompare(b.name);
  });

  return {
    tournamentId: t.slug,
    tournamentName: t.name,
    mode: t.mode,
    categories,
  };
}

export async function runImportPreviewAsync(
  tournamentId: string,
  kind: ImportKind,
  buffer: Buffer,
  options?: {
    sheetName?: string;
    headerRowIndex?: number;
    columnMapping?: Record<string, number | null>;
    referenceDate?: string;
    fuzzyThreshold?: number;
    defaultCategory?: string;
  },
): Promise<EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview> {
  const { preview } = await runImportPreviewWithDiffAsync(tournamentId, kind, buffer, options);
  return preview;
}

export async function runImportPreviewWithDiffAsync(
  tournamentId: string,
  kind: ImportKind,
  buffer: Buffer,
  options?: {
    sourceFileName?: string;
    sheetName?: string;
    headerRowIndex?: number;
    columnMapping?: Record<string, number | null>;
    referenceDate?: string;
    fuzzyThreshold?: number;
    defaultCategory?: string;
  },
): Promise<{
  preview: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview;
  diff: MergeDiffSummary;
}> {
  const db = getDbIfConfigured();
  const existingEntries = db
    ? await selectEntriesForMatchingFromDb(db, tournamentId)
    : getOrCreateTournament(tournamentId)
        .entries.filter((e) => e.entryStatus === "ACTIVE")
        .map((e) => ({
          entryCode: e.entryCode,
          playerName: e.playerName,
          categoryName: e.categoryName,
          clubCanonical: e.clubCanonical,
          seed: e.seed,
        }));

  let preview: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview;
  if (kind === "entries") {
    preview = previewEntriesImport(buffer, {
      sheetName: options?.sheetName,
      headerRowIndex: options?.headerRowIndex,
      columnMapping: options?.columnMapping,
      referenceDate: options?.referenceDate,
      defaultCategory: options?.defaultCategory,
    });
  } else if (kind === "ranking") {
    preview = previewRankingImport(buffer, {
      sourceFileName: options?.sourceFileName,
      sheetName: options?.sheetName,
      headerRowIndex: options?.headerRowIndex,
      columnMapping: options?.columnMapping,
      defaultCategory: options?.defaultCategory,
      existingEntries: existingEntries.map((e) => ({
        id: e.entryCode,
        playerName: e.playerName,
        categoryName: e.categoryName,
        clubCanonical: e.clubCanonical,
      })),
      fuzzyThreshold: options?.fuzzyThreshold ?? 0.78,
    });
  } else {
    preview = previewTeamRostersImport(buffer, {
      sheetName: options?.sheetName,
      referenceDate: options?.referenceDate,
      defaultCategory: options?.defaultCategory,
    });
  }

  const diff = computeMergeDiff(kind, preview, existingEntries);
  return { preview, diff };
}

export async function commitImportBatchAsync(
  tournamentId: string,
  kind: ImportKind,
  buffer: Buffer,
  meta: {
    actorId: string;
    actorRole: UserRole;
    clientMutationId: string;
    sourceFileName?: string;
    sheetName?: string;
    headerRowIndex?: number;
    columnMapping?: Record<string, number | null>;
    defaultCategory?: string;
    unmatchedRankingPolicy?: "SKIP" | "CREATE_PLACEHOLDER";
    referenceDate?: string;
  },
): Promise<{
  kind: ImportKind;
  committedCount: number;
  newEntriesCount: number;
  updatedEntriesCount: number;
  skippedCount: number;
  placeholdersCreatedCount: number;
  existingEntriesPreserved: number;
  committedAt: string;
  previewSummary: Record<string, unknown>;
}> {
  const db = getDbIfConfigured();
  const committedAt = new Date().toISOString();

  if (kind === "entries") {
    const p = previewEntriesImport(buffer, {
      sheetName: meta.sheetName,
      headerRowIndex: meta.headerRowIndex,
      columnMapping: meta.columnMapping,
      referenceDate: meta.referenceDate,
      defaultCategory: meta.defaultCategory,
    });

    const existingList = db
      ? await selectEntriesForMatchingFromDb(db, tournamentId)
      : getOrCreateTournament(tournamentId).entries;
    const diff = computeMergeDiff("entries", p, existingList);

    // Filter out blocking-error rows (empty name or QUARANTINED)
    const committable = p.entries.filter(
      (e) =>
        e.entryStatus !== "QUARANTINED" &&
        e.playerName.trim().length > 0 &&
        !e.warnings.some((w) => w.severity === "ERROR"),
    );

    let persistedCount = committable.length;
    if (db) {
      const dbRes = await persistEntriesToDb(db, tournamentId, committable);
      persistedCount = dbRes.persisted;
    }

    const t = getOrCreateTournament(tournamentId);
    const byCode = new Map(t.entries.map((e) => [e.entryCode, e]));
    for (const incoming of committable) {
      const prev = byCode.get(incoming.entryCode);
      byCode.set(incoming.entryCode, {
        ...incoming,
        seed: incoming.seed !== null ? incoming.seed : (prev?.seed ?? null),
      });
    }
    t.entries = [...byCode.values()];

    return {
      kind,
      committedCount: persistedCount,
      newEntriesCount: diff.newCount,
      updatedEntriesCount: diff.updatedCount,
      skippedCount: diff.skippedCount,
      placeholdersCreatedCount: 0,
      existingEntriesPreserved: db
        ? existingList.length
        : t.entries.filter((e) => e.entryStatus === "ACTIVE").length,
      committedAt,
      previewSummary: {
        layout: p.layout,
        sheetName: p.sheetName,
        playerRowsCount: p.playerRowsCount,
        activeEntriesCount: p.activeEntriesCount,
        withdrawnPlayersCount: p.withdrawnPlayersCount,
        partnerOnlyCount: p.partnerOnlyCount,
        totalTransactionsSplit: p.totalTransactionsSplit,
        staleTotalMismatches: p.staleTotalMismatches.length,
        seedPreservedCount: diff.seedPreservedCount,
      },
    };
  }

  if (kind === "ranking") {
    const existingList = db
      ? await selectEntriesForMatchingFromDb(db, tournamentId)
      : getOrCreateTournament(tournamentId)
          .entries.filter((e) => e.entryStatus === "ACTIVE")
          .map((e) => ({
            entryCode: e.entryCode,
            playerName: e.playerName,
            categoryName: e.categoryName,
            clubCanonical: e.clubCanonical,
            seed: e.seed,
          }));

    const p = previewRankingImport(buffer, {
      sourceFileName: meta.sourceFileName,
      sheetName: meta.sheetName,
      headerRowIndex: meta.headerRowIndex,
      columnMapping: meta.columnMapping,
      defaultCategory: meta.defaultCategory,
      existingEntries: existingList.map((e) => ({
        id: e.entryCode,
        playerName: e.playerName,
        categoryName: e.categoryName,
        clubCanonical: e.clubCanonical,
      })),
    });

    const updates: Array<{ entryCode: string; seed: number }> = [];
    const unmatchedForPlaceholder: typeof p.rows = [];
    for (const row of p.rows) {
      if (
        (row.matchStatus === "EXACT" || row.matchStatus === "FUZZY") &&
        row.matchedEntry?.id &&
        row.rank !== null
      ) {
        updates.push({ entryCode: row.matchedEntry.id, seed: row.rank });
      } else if (row.matchStatus === "UNMATCHED") {
        unmatchedForPlaceholder.push(row);
      }
    }

    let updatedCount = 0;
    let totalPreserved = existingList.length;
    if (db) {
      const dbRes = await applyRankingSeedsToDb(db, tournamentId, updates);
      updatedCount = dbRes.updatedCount;
      totalPreserved = dbRes.totalEntriesPreserved;
    }

    const t = getOrCreateTournament(tournamentId);
    for (const u of updates) {
      const entry = t.entries.find((e) => e.entryCode === u.entryCode);
      if (entry) {
        entry.seed = u.seed;
        if (!db) updatedCount++;
      }
    }

    let placeholdersCreatedCount = 0;
    if (
      meta.unmatchedRankingPolicy === "CREATE_PLACEHOLDER" &&
      unmatchedForPlaceholder.length > 0
    ) {
      const existingMaxSeq = existingList.length + 1;
      const placeholders = unmatchedForPlaceholder
        .filter((r) => Boolean(r.categoryName))
        .map((r, i) =>
          buildPlaceholderEntryFromRanking(
            {
              sourceRow: r.sourceRow,
              playerName: r.playerName,
              categoryName: r.categoryName,
              dobIso: r.dobIso,
              rank: r.rank,
            },
            existingMaxSeq + i,
          ),
        );
      if (placeholders.length > 0) {
        if (db) {
          const pRes = await persistEntriesToDb(db, tournamentId, placeholders);
          placeholdersCreatedCount = pRes.persisted;
          totalPreserved += placeholdersCreatedCount;
        } else {
          t.entries = [...t.entries, ...placeholders];
          placeholdersCreatedCount = placeholders.length;
          totalPreserved = t.entries.filter((e) => e.entryStatus === "ACTIVE").length;
        }
      }
    }

    return {
      kind,
      committedCount: updatedCount,
      newEntriesCount: placeholdersCreatedCount,
      updatedEntriesCount: updatedCount,
      skippedCount: Math.max(0, p.unmatchedCount - placeholdersCreatedCount),
      placeholdersCreatedCount,
      existingEntriesPreserved: totalPreserved,
      committedAt,
      previewSummary: {
        sheetName: p.sheetName,
        totalRowsImported: p.totalRowsImported,
        colBMismatchCount: p.colBMismatchCount,
        tiedRowsCount: p.tiedRowsCount,
        exactMatchesCount: p.exactMatchesCount,
        fuzzyMatchesCount: p.fuzzyMatchesCount,
        unmatchedCount: p.unmatchedCount,
        seedsUpdated: updatedCount,
        placeholdersCreatedCount,
        entriesPreserved: totalPreserved,
      },
    };
  }

  const p = previewTeamRostersImport(buffer, {
    sheetName: meta.sheetName,
    referenceDate: meta.referenceDate,
    defaultCategory: meta.defaultCategory,
  });
  const mappedTeams: TeamRosterEntry[] = p.teams.map((tm, idx) => ({
    id: tm.teamCode,
    name: tm.teamName,
    category: tm.categoryName,
    clubCanonical: tm.unitCanonical,
    clubIsIndependent: tm.unitIsIndependent,
    seed: tm.seed,
    srNo: idx + 1,
    eligibilityStatus: tm.computedEligibilityStatus,
    eligibilityErrors: tm.eligibilityErrors,
    players: tm.players.map((pl) => ({
      id: pl.externalId ?? `${tm.teamCode}-P${pl.slotIndex}`,
      name: pl.name,
      isReserve: pl.isReserve,
    })),
  }));
  const validTeams = mappedTeams.filter((tm) => tm.eligibilityStatus === "VALID");
  let persistedTeams = validTeams.length;
  if (db) {
    const dbRes = await persistTeamRostersToDb(db, tournamentId, validTeams);
    persistedTeams = dbRes.persistedTeams;
  }
  const t = getOrCreateTournament(tournamentId);
  t.teams = mappedTeams;
  return {
    kind,
    committedCount: persistedTeams,
    newEntriesCount: persistedTeams,
    updatedEntriesCount: 0,
    skippedCount: Math.max(0, mappedTeams.length - validTeams.length),
    placeholdersCreatedCount: 0,
    existingEntriesPreserved: db ? 0 : t.entries.filter((e) => e.entryStatus === "ACTIVE").length,
    committedAt,
    previewSummary: {
      sheetName: p.sheetName,
      teamsCount: p.teamsCount,
      validTeamsCount: p.validTeamsCount,
      invalidTeamsCount: p.invalidTeamsCount,
      duplicateCrossTeamCount: p.duplicateCrossTeamCount,
    },
  };
}

export async function registerPublicPlayerAsync(
  tournamentId: string,
  payload: Parameters<typeof registerPublicPlayer>[1],
) {
  const db = getDbIfConfigured();
  if (db) {
    return registerPublicPlayerInDb(db, tournamentId, payload);
  }
  return registerPublicPlayer(tournamentId, payload);
}

export async function generateGroupsForCategoryAsync(
  tournamentId: string,
  categoryIdOrName: string,
  opts: Parameters<typeof generateGroupsForCategory>[2] = {},
) {
  const db = getDbIfConfigured();
  if (db) {
    const res = await generateGroupsInDb(db, tournamentId, categoryIdOrName, opts);
    publishCourtboardEvent(tournamentId, "match.updated", {
      category: res.categoryName,
      groupsCount: res.groupsCount,
    });
    return res;
  }
  return generateGroupsForCategory(tournamentId, categoryIdOrName, opts);
}

export async function generateDrawForCategoryAsync(
  tournamentId: string,
  categoryIdOrName: string,
  opts: Parameters<typeof generateDrawForCategory>[2] = {},
) {
  const db = getDbIfConfigured();
  if (db) {
    const res = await generateDrawInDb(db, tournamentId, categoryIdOrName, opts);
    publishCourtboardEvent(tournamentId, "match.updated", {
      category: res.categoryName,
      stage: res.stage,
    });
    return res;
  }
  return generateDrawForCategory(tournamentId, categoryIdOrName, opts);
}

export async function repairDrawsForCategoryAsync(
  tournamentId: string,
  categoryIdOrName: string,
) {
  const db = getDbIfConfigured();
  if (db) {
    return repairDrawsInDb(db, tournamentId, categoryIdOrName);
  }
  return repairDrawsForCategory(tournamentId, categoryIdOrName);
}

export async function updateMatchStatusAndTimerAsync(
  tournamentId: string,
  matchId: string,
  input: Parameters<typeof updateMatchStatusAndTimer>[2],
) {
  const db = getDbIfConfigured();
  if (db) {
    const updated = await updateMatchStatusInDb(db, tournamentId, matchId, input);
    publishCourtboardEvent(
      tournamentId,
      input.status === "CALLED" ? "table.called" : "timer.updated",
      {
        matchId: updated.id,
        tableNo: updated.tableNo,
        status: updated.status,
        knockupEndsAt: updated.knockupEndsAt,
        walkoverDeadlineAt: updated.walkoverDeadlineAt,
      },
    );
    return updated;
  }
  return updateMatchStatusAndTimer(tournamentId, matchId, input);
}

export async function manageTieLineupAsync(
  tournamentId: string,
  tieId: string,
  action: Parameters<typeof manageTieLineup>[2],
) {
  const db = getDbIfConfigured();
  if (db) {
    const tie = await manageTieLineupInDb(db, tournamentId, tieId, action);
    publishCourtboardEvent(tournamentId, "rubber.updated", { tieId });
    return tie;
  }
  return manageTieLineup(tournamentId, tieId, action);
}

export async function recordRubberScoreAsync(
  tournamentId: string,
  rubberIdOrKey: string,
  input: Parameters<typeof recordRubberScore>[2],
) {
  const db = getDbIfConfigured();
  if (db) {
    const res = await recordRubberScoreInDb(db, tournamentId, rubberIdOrKey, input);
    if (!res.replayed) {
      publishCourtboardEvent(tournamentId, "rubber.updated", {
        rubberId: rubberIdOrKey,
      });
    }
    return res;
  }
  return recordRubberScore(tournamentId, rubberIdOrKey, input);
}

export async function getDrawsAndBracketsAsync(
  tournamentId: string,
  opts?: { category?: string },
) {
  const db = getDbIfConfigured();
  if (db) {
    return selectDrawsAndBracketsFromDb(db, tournamentId, opts);
  }
  // In-memory fallback for local tests without DATABASE_URL
  const t = getOrCreateTournament(tournamentId);
  const categoriesList = [...new Set([...t.entries.map((e) => e.categoryName), ...t.groupsByCat.keys(), ...t.bracketsByCat.keys()])]
    .sort()
    .map((name) => ({
      id: name,
      code: prefixOf(name),
      name,
      eventKind: "SINGLES" as const,
      activeEntries: t.entries.filter((e) => e.categoryName === name && e.entryStatus === "ACTIVE").length,
      seededEntries: t.entries.filter((e) => e.categoryName === name && e.entryStatus === "ACTIVE" && e.seed !== null).length,
      groupMatches: [...t.matches.values()].filter((m) => m.categoryName === name && m.stage === "STAGE_1_GROUP").length,
      koMatches: [...t.matches.values()].filter((m) => m.categoryName === name && m.stage !== "STAGE_1_GROUP" && m.status !== "DIRECT_SEED").length,
      directSeeds: [...t.matches.values()].filter((m) => m.categoryName === name && m.status === "DIRECT_SEED").length,
    }));
  const target =
    (opts?.category ? categoriesList.find((c) => c.name.toLowerCase() === opts.category!.toLowerCase() || c.id === opts.category) : undefined) ??
    categoriesList[0] ??
    null;
  const catMatches = target ? [...t.matches.values()].filter((m) => m.categoryName === target.name) : [];
  const roundsMap = new Map<string, { roundNum: number; roundLabel: string; matches: typeof catMatches }>();
  for (const m of catMatches.filter((x) => x.stage !== "STAGE_1_GROUP" && x.status !== "DIRECT_SEED")) {
    const key = `${m.roundNum}|${m.roundLabel}`;
    if (!roundsMap.has(key)) roundsMap.set(key, { roundNum: m.roundNum, roundLabel: m.roundLabel, matches: [] });
    roundsMap.get(key)!.matches.push(m);
  }
  return {
    tournament: { slug: t.slug, name: t.name, mode: t.mode, venue: t.venue, tablesCount: t.tablesCount },
    categories: categoriesList,
    selectedCategory: target,
    directSeeds: catMatches.filter((m) => m.status === "DIRECT_SEED").map((m) => ({ id: m.id, name: m.p1Name, club: m.p1Club, seed: null })),
    groups: [],
    bracketRounds: [...roundsMap.values()].sort((a, b) => a.roundNum - b.roundNum),
    teamTies: [],
  };
}

export async function buildTournamentSnapshotAsync(tournamentId: string) {
  const db = getDbIfConfigured();
  if (db) {
    return buildTournamentSnapshotFromDb(db, tournamentId);
  }
  return buildTournamentJsonSnapshot(tournamentId);
}

// Keep unused Drizzle helpers referenced cleanly for future synchronous commit path
export { persistTeamRostersToDb };
