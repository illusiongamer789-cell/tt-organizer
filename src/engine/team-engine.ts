import { buildKnockoutBracket, advanceBracketResult } from "./bracket";
import { computeGroupStandings, generateRoundRobinPairings } from "./round-robin";
import { parseMatchScore } from "./score-parser";
import {
  computeStage2DrawSize,
  distributeIntoGroups,
  partitionDirectKoSeeds,
  placeDirectKoSeeds,
  placeStage2Qualifiers,
} from "./seeding";
import {
  TEAM_FORMATS,
  type BracketMatchNode,
  type GroupBucket,
  type SeedableParticipant,
  type Stage2Qualifier,
  type StandingRow,
  type TeamFormatKey,
} from "./types";

export interface TeamPlayer {
  id: string;
  name: string;
  isReserve?: boolean;
}

export interface TeamRosterEntry extends SeedableParticipant {
  category: string;
  players: TeamPlayer[]; // 3-5 main + optional reserves
  eligibilityStatus?: "PENDING" | "VALID" | "INVALID";
  eligibilityErrors?: string[];
}

export interface TeamLineupState {
  teamId: string;
  side: "A" | "X";
  assignments: Record<string, string | string[]>; // e.g. { A: pId, B: pId, C: pId }
  status: "DRAFT" | "SUBMITTED" | "LOCKED";
  lockedAt?: string;
  lockReason?: "TIE_STARTED" | "REFEREE_OVERRIDE" | "MANUAL_LOCK";
  reserveSubs: Array<{
    slotKey: string;
    outPlayerId: string;
    inPlayerId: string;
    reason: string;
    approvedBy: string;
    at: string;
  }>;
}

export interface TeamRubberState {
  code: string;
  order: number;
  type: "S" | "D";
  label: string;
  teamAPlayerIds: string[];
  teamXPlayerIds: string[];
  status: "WAITING" | "QUEUED" | "ON_COURT" | "DONE" | "WALKOVER" | "RETIRED" | "DEAD";
  rawScore: string | null;
  aGames: number;
  xGames: number;
  aPoints: number;
  xPoints: number;
  winnerSide: 1 | 2 | null;
  isDead: boolean;
}

export interface TeamTieState {
  tieId: string;
  category: string;
  stage: "TEAM_GROUP" | "TEAM_KO" | "PLAYOFF_3RD";
  groupNum?: number;
  groupLetter?: string;
  format: TeamFormatKey;
  winThreshold: number;
  playAllRubbersInGroups: boolean;
  teamA: TeamRosterEntry | null;
  teamX: TeamRosterEntry | null;
  lineupA: TeamLineupState | null;
  lineupX: TeamLineupState | null;
  rubbers: TeamRubberState[];
  rubbersWonA: number;
  rubbersWonX: number;
  winnerSide: 1 | 2 | null;
  winnerTeam: TeamRosterEntry | null;
  status: "BYE" | "WAITING" | "QUEUED" | "ON_COURT" | "DONE" | "WALKOVER";
  drawRef: string;
  nextMatchId: string | null;
  nextSide: "P1" | "P2" | null;
  loserNextMatchId: string | null;
  loserNextSide: "P1" | "P2" | null;
}

export interface TeamCategoryOptions {
  format?: TeamFormatKey;
  winThreshold?: number;
  groupSize?: number;
  qualifiersPerGroup?: number;
  directKoSeeds?: number;
  autoSizeKoToSeeds?: boolean;
  snakeSeeding?: boolean;
  separateSameUnit?: boolean;
  /** Default false: mark remaining unplayed rubbers DEAD immediately on clinch. */
  playAllRubbersInGroups?: boolean;
  playThirdPlace?: boolean;
  minPlayers?: number;
  maxPlayers?: number;
}

function catPrefixOf(category: string): string {
  return (
    category
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 6)
      .toUpperCase() || "TEAM"
  );
}

/**
 * Validates all team rosters in a category (3-5 main players, optional reserves,
 * no duplicate player across two teams in the same category).
 */
export function validateTeamRosters(
  teams: TeamRosterEntry[],
  options: { minPlayers?: number; maxPlayers?: number } = {},
): TeamRosterEntry[] {
  const minP = options.minPlayers ?? 3;
  const maxP = options.maxPlayers ?? 5;
  const seenPlayersByCat = new Map<string, Map<string, string>>();

  return teams.map((team) => {
    const errors: string[] = [];
    const mainPlayers = team.players.filter((p) => !p.isReserve);

    if (mainPlayers.length < minP) {
      errors.push(`Requires at least ${minP} main players (found ${mainPlayers.length}).`);
    }
    if (mainPlayers.length > maxP) {
      errors.push(`Allows at most ${maxP} main players (found ${mainPlayers.length}).`);
    }

    const catKey = team.category.toLowerCase();
    if (!seenPlayersByCat.has(catKey)) seenPlayersByCat.set(catKey, new Map());
    const catMap = seenPlayersByCat.get(catKey)!;

    const internalIds = new Set<string>();
    for (const p of team.players) {
      if (internalIds.has(p.id)) {
        errors.push(`Duplicate player "${p.name}" listed inside team "${team.name}".`);
      }
      internalIds.add(p.id);

      const otherTeam = catMap.get(p.id);
      if (otherTeam && otherTeam !== team.name) {
        errors.push(
          `Player "${p.name}" is already registered on "${otherTeam}" in ${team.category}.`,
        );
      } else {
        catMap.set(p.id, team.name);
      }
    }

    return {
      ...team,
      eligibilityStatus: errors.length === 0 ? "VALID" : "INVALID",
      eligibilityErrors: errors,
    };
  });
}

function createRubbersForTie(
  formatKey: TeamFormatKey,
  lineupA: TeamLineupState | null,
  lineupX: TeamLineupState | null,
): TeamRubberState[] {
  const fmt = TEAM_FORMATS[formatKey];
  const resolveSlot = (lineup: TeamLineupState | null, slot: string): string[] => {
    if (!lineup) return [];
    const val = lineup.assignments[slot];
    if (!val) return [];
    return Array.isArray(val) ? val : [val];
  };

  return fmt.rubbers.map((rb) => ({
    code: rb.code,
    order: rb.order,
    type: rb.type,
    label: rb.label,
    teamAPlayerIds: rb.aSlots.flatMap((s) => resolveSlot(lineupA, s)),
    teamXPlayerIds: rb.xSlots.flatMap((s) => resolveSlot(lineupX, s)),
    status: "QUEUED",
    rawScore: null,
    aGames: 0,
    xGames: 0,
    aPoints: 0,
    xPoints: 0,
    winnerSide: null,
    isDead: false,
  }));
}

/**
 * Generates Stage 1 Team Groups (`TeamGroups - <Category>`) per category,
 * fixing Apps Script's bug where all teams were collapsed into `rows[0][2]`.
 */
export function generateTeamStage1Groups(
  teams: TeamRosterEntry[],
  optionsByCategory: Record<string, TeamCategoryOptions> = {},
): Map<
  string,
  {
    groups: GroupBucket<TeamRosterEntry>[];
    ties: TeamTieState[];
    directSeeds: TeamRosterEntry[];
    fallbackToDirectKo: boolean;
  }
> {
  const byCat = new Map<string, TeamRosterEntry[]>();
  for (const t of validateTeamRosters(teams)) {
    if (!byCat.has(t.category)) byCat.set(t.category, []);
    byCat.get(t.category)!.push(t);
  }

  const out = new Map<
    string,
    {
      groups: GroupBucket<TeamRosterEntry>[];
      ties: TeamTieState[];
      directSeeds: TeamRosterEntry[];
      fallbackToDirectKo: boolean;
    }
  >();

  for (const [category, catTeams] of byCat.entries()) {
    const opts = optionsByCategory[category] ?? {};
    const formatKey: TeamFormatKey = opts.format ?? "SWAYTHLING_5";
    const winThreshold = opts.winThreshold ?? TEAM_FORMATS[formatKey].winThreshold;
    const playAllInGroups = opts.playAllRubbersInGroups ?? false;
    const prefix = catPrefixOf(category);

    const partition = partitionDirectKoSeeds(catTeams, opts.directKoSeeds ?? 0);
    if (partition.useDirectKoFallback) {
      out.set(category, {
        groups: [],
        ties: [],
        directSeeds: [],
        fallbackToDirectKo: true,
      });
      continue;
    }

    const groups = distributeIntoGroups(partition.groupPool, {
      groupSize: opts.groupSize ?? 4,
      snakeSeeding: opts.snakeSeeding ?? true,
      separateSameUnit: opts.separateSameUnit ?? true,
    });

    const ties: TeamTieState[] = [];
    for (const grp of groups) {
      const pairings = generateRoundRobinPairings(grp.players);
      pairings.forEach(([teamA, teamX], idx) => {
        const tieId = `${prefix}-G${grp.groupNum}-T${idx + 1}`;
        ties.push({
          tieId,
          category,
          stage: "TEAM_GROUP",
          groupNum: grp.groupNum,
          groupLetter: grp.groupLetter,
          format: formatKey,
          winThreshold,
          playAllRubbersInGroups: playAllInGroups,
          teamA,
          teamX,
          lineupA: null,
          lineupX: null,
          rubbers: createRubbersForTie(formatKey, null, null),
          rubbersWonA: 0,
          rubbersWonX: 0,
          winnerSide: null,
          winnerTeam: null,
          status: "QUEUED",
          drawRef: `${prefix}:G${grp.groupNum}:T${idx + 1}`,
          nextMatchId: null,
          nextSide: null,
          loserNextMatchId: null,
          loserNextSide: null,
        });
      });
    }

    out.set(category, {
      groups,
      ties,
      directSeeds: partition.directSeeds,
      fallbackToDirectKo: false,
    });
  }

  return out;
}

/**
 * Submits a per-tie lineup mapping logical slots ("A","B","C" / "X","Y","Z")
 * to eligible players from that team's roster (including Players 4 & 5 and Reserves!).
 * Rejects modifications once locked.
 */
export function submitTieLineup(
  tie: TeamTieState,
  side: "A" | "X",
  assignments: Record<string, string | string[]>,
): TeamLineupState {
  const existing = side === "A" ? tie.lineupA : tie.lineupX;
  if (existing?.status === "LOCKED") {
    throw new Error(
      `Lineup for side ${side} on tie ${tie.tieId} is LOCKED; use reserve substitution with Chief Referee override.`,
    );
  }

  const team = side === "A" ? tie.teamA : tie.teamX;
  if (!team) throw new Error(`Team for side ${side} is not assigned on tie ${tie.tieId}.`);

  const rosterIds = new Set(team.players.map((p) => p.id));
  for (const [slot, val] of Object.entries(assignments)) {
    const ids = Array.isArray(val) ? val : [val];
    for (const id of ids) {
      if (!rosterIds.has(id)) {
        throw new Error(
          `Player ${id} in slot "${slot}" is not on ${team.name}'s roster.`,
        );
      }
    }
  }

  const lineup: TeamLineupState = {
    teamId: team.id,
    side,
    assignments,
    status: "SUBMITTED",
    reserveSubs: existing?.reserveSubs ?? [],
  };

  if (side === "A") tie.lineupA = lineup;
  else tie.lineupX = lineup;

  // Resolve rubber player IDs from submitted lineup
  const fmt = TEAM_FORMATS[tie.format];
  for (const rb of tie.rubbers) {
    const spec = fmt.rubbers.find((s) => s.code === rb.code);
    if (!spec) continue;
    const slots = side === "A" ? spec.aSlots : spec.xSlots;
    // Map A/B/C slot names seamlessly for side X (X/Y/Z) if caller passed A/B/C
    const resolved = slots.flatMap((slot) => {
      const altKey =
        side === "X"
          ? slot === "X"
            ? "A"
            : slot === "Y"
              ? "B"
              : slot === "Z"
                ? "C"
                : slot
          : slot;
      const v = assignments[slot] ?? assignments[altKey];
      if (!v) return [];
      return Array.isArray(v) ? v : [v];
    });
    if (side === "A") rb.teamAPlayerIds = resolved;
    else rb.teamXPlayerIds = resolved;
  }

  return lineup;
}

export function lockTieLineups(
  tie: TeamTieState,
  reason: "TIE_STARTED" | "REFEREE_OVERRIDE" | "MANUAL_LOCK" = "MANUAL_LOCK",
): void {
  const now = new Date().toISOString();
  if (tie.lineupA && tie.lineupA.status !== "LOCKED") {
    tie.lineupA.status = "LOCKED";
    tie.lineupA.lockedAt = now;
    tie.lineupA.lockReason = reason;
  }
  if (tie.lineupX && tie.lineupX.status !== "LOCKED") {
    tie.lineupX.status = "LOCKED";
    tie.lineupX.lockedAt = now;
    tie.lineupX.lockReason = reason;
  }
}

/**
 * Applies a reserve substitution. Once a lineup is LOCKED, requires explicit
 * Chief Referee override and non-empty reason (recorded in audit trail).
 */
export function substituteReservePlayer(
  tie: TeamTieState,
  side: "A" | "X",
  slotKey: string,
  inPlayerId: string,
  meta: {
    reason: string;
    approvedBy: string;
    actorRole: "DIRECTOR" | "CHIEF_REFEREE" | "UMPIRE" | "REGISTRATION_DESK";
  },
): TeamLineupState {
  const lineup = side === "A" ? tie.lineupA : tie.lineupX;
  const team = side === "A" ? tie.teamA : tie.teamX;
  if (!lineup || !team) throw new Error(`Lineup/team missing for side ${side}.`);

  if (lineup.status === "LOCKED" && meta.actorRole !== "CHIEF_REFEREE" && meta.actorRole !== "DIRECTOR") {
    throw new Error("Lineup is LOCKED; only CHIEF_REFEREE or DIRECTOR can substitute a player.");
  }
  if (!meta.reason.trim()) {
    throw new Error("Reserve substitution requires a mandatory reason.");
  }
  if (!team.players.some((p) => p.id === inPlayerId)) {
    throw new Error(`Substitute player ${inPlayerId} is not on ${team.name}'s roster.`);
  }

  const outVal = lineup.assignments[slotKey];
  const outPlayerId = Array.isArray(outVal) ? (outVal[0] ?? "") : (outVal ?? "");
  lineup.assignments[slotKey] = inPlayerId;
  lineup.reserveSubs.push({
    slotKey,
    outPlayerId,
    inPlayerId,
    reason: meta.reason.trim(),
    approvedBy: meta.approvedBy,
    at: new Date().toISOString(),
  });

  // Update only unplayed (non-DONE/non-DEAD) rubbers referencing this player
  for (const rb of tie.rubbers) {
    if (rb.status === "DONE" || rb.status === "WALKOVER" || rb.status === "RETIRED" || rb.status === "DEAD") {
      continue;
    }
    const list = side === "A" ? rb.teamAPlayerIds : rb.teamXPlayerIds;
    const updated = list.map((pid) => (pid === outPlayerId ? inPlayerId : pid));
    if (side === "A") rb.teamAPlayerIds = updated;
    else rb.teamXPlayerIds = updated;
  }

  return lineup;
}

/**
 * Scores one rubber inside a team tie with strict threshold & dead-rubber handling:
 * - Auto-locks tie lineups when the first rubber is scored (`TIE_STARTED`).
 * - Rejects edits to DEAD rubbers (post-clinch protection).
 * - Uses tie.winThreshold (never hardcoded 3!).
 * - KO ties ALWAYS mark remaining unplayed rubbers DEAD immediately on clinch.
 * - Group ties mark remaining unplayed rubbers DEAD unless `playAllRubbersInGroups` is true.
 */
export function scoreTeamRubber(
  tie: TeamTieState,
  rubberCode: string,
  rawScore: string,
  explicitWinnerSide?: 1 | 2 | null,
): TeamTieState {
  const rb = tie.rubbers.find((r) => r.code === rubberCode);
  if (!rb) throw new Error(`Rubber ${rubberCode} not found on tie ${tie.tieId}.`);
  if (rb.isDead || rb.status === "DEAD") {
    throw new Error(`Rubber ${rubberCode} is DEAD (tie already clinched).`);
  }

  const parsed = parseMatchScore(rawScore, explicitWinnerSide);
  if (!parsed.ok || (parsed.winnerSide !== 1 && parsed.winnerSide !== 2)) {
    throw new Error(parsed.error ?? "Invalid rubber score.");
  }

  // Auto-lock lineups once the tie starts (first rubber recorded)
  lockTieLineups(tie, "TIE_STARTED");

  rb.rawScore = rawScore;
  rb.aGames = parsed.p1Games;
  rb.xGames = parsed.p2Games;
  rb.aPoints = parsed.p1Points;
  rb.xPoints = parsed.p2Points;
  rb.winnerSide = parsed.winnerSide;
  rb.status = parsed.status ?? "DONE";

  recomputeTieOutcome(tie);
  return tie;
}

export function recomputeTieOutcome(tie: TeamTieState): void {
  let wA = 0;
  let wX = 0;
  for (const rb of tie.rubbers) {
    if (rb.isDead || rb.status === "DEAD") continue;
    if (rb.winnerSide === 1) wA++;
    else if (rb.winnerSide === 2) wX++;
  }

  tie.rubbersWonA = wA;
  tie.rubbersWonX = wX;

  const threshold = tie.winThreshold;
  const clinched = wA >= threshold || wX >= threshold;
  if (wA >= threshold) {
    tie.winnerSide = 1;
    tie.winnerTeam = tie.teamA;
    tie.status = "DONE";
  } else if (wX >= threshold) {
    tie.winnerSide = 2;
    tie.winnerTeam = tie.teamX;
    tie.status = "DONE";
  } else {
    tie.winnerSide = null;
    tie.winnerTeam = null;
    tie.status = wA + wX > 0 ? "ON_COURT" : "QUEUED";
  }

  // Dead-rubber policy:
  // - KO & Playoff 3rd: ALWAYS mark unplayed rubbers DEAD immediately on clinch
  // - Group stage: mark DEAD unless playAllRubbersInGroups === true
  const shouldMarkDead =
    clinched && (tie.stage !== "TEAM_GROUP" || !tie.playAllRubbersInGroups);

  if (shouldMarkDead) {
    for (const rb of tie.rubbers) {
      if (rb.winnerSide === null && rb.status !== "DONE" && rb.status !== "WALKOVER" && rb.status !== "RETIRED") {
        rb.status = "DEAD";
        rb.isDead = true;
      }
    }
  }
}

/**
 * Computes standings for every team group (`TeamGroups - <Category>`),
 * including RF/RA/RD and games/points tie-breakers.
 */
export function computeTeamGroupStandings(
  groups: GroupBucket<TeamRosterEntry>[],
  groupTies: TeamTieState[],
  qualifiersPerGroup: number,
): {
  standingsByGroup: StandingRow<TeamRosterEntry>[][];
  qualifiersByGroup: Array<Stage2Qualifier<TeamRosterEntry>[]>;
} {
  const standingsByGroup: StandingRow<TeamRosterEntry>[][] = [];
  const qualifiersByGroup: Array<Stage2Qualifier<TeamRosterEntry>[]> = [];

  for (const grp of groups) {
    const tiesInGroup = groupTies.filter((t) => t.groupNum === grp.groupNum);
    const completed = tiesInGroup
      .filter((t) => t.winnerSide !== null && t.teamA && t.teamX)
      .map((t) => {
        let aGames = 0;
        let xGames = 0;
        let aPoints = 0;
        let xPoints = 0;
        for (const rb of t.rubbers) {
          if (rb.isDead || rb.status === "DEAD") continue;
          aGames += rb.aGames;
          xGames += rb.xGames;
          aPoints += rb.aPoints;
          xPoints += rb.xPoints;
        }
        return {
          p1Id: t.teamA!.id,
          p2Id: t.teamX!.id,
          winnerSide: t.winnerSide!,
          status: t.status === "WALKOVER" ? ("WALKOVER" as const) : ("DONE" as const),
          p1Rubbers: t.rubbersWonA,
          p2Rubbers: t.rubbersWonX,
          p1Games: aGames,
          p2Games: xGames,
          p1Points: aPoints,
          p2Points: xPoints,
        };
      });

    const standings = computeGroupStandings(grp.players, completed, {
      qualifiersCount: qualifiersPerGroup,
      isTeam: true,
    });
    standingsByGroup.push(standings);

    const quals: Stage2Qualifier<TeamRosterEntry>[] = standings
      .filter((s) => s.qualTag !== null)
      .map((s) => ({
        participant: s.participant,
        groupNum: grp.groupNum,
        groupLetter: grp.groupLetter,
        groupPos: s.position,
      }));
    qualifiersByGroup.push(quals);
  }

  return { standingsByGroup, qualifiersByGroup };
}

/**
 * Full Team Groups -> Team KO promotion (fixing the Apps Script wiring gap!).
 * Builds a complete multi-round KO bracket with `nextMatchId`/`nextSide`,
 * auto-advances BYEs WITHOUT generating dummy rubbers vs "BYE", and wires
 * tie progression end-to-end to the Final (and optional 3rd/4th playoff).
 */
export function promoteTeamGroupsToKO(
  category: string,
  qualifiersByGroup: Array<Stage2Qualifier<TeamRosterEntry>[]>,
  directSeeds: TeamRosterEntry[],
  options: TeamCategoryOptions = {},
): {
  bracketNodes: BracketMatchNode<TeamRosterEntry>[];
  ties: TeamTieState[];
  drawSize: number;
} {
  const formatKey: TeamFormatKey = options.format ?? "SWAYTHLING_5";
  const winThreshold = options.winThreshold ?? TEAM_FORMATS[formatKey].winThreshold;
  const prefix = catPrefixOf(category);
  const totalQuals = qualifiersByGroup.reduce((s, g) => s + g.length, 0);
  const drawSize = computeStage2DrawSize(
    directSeeds.length,
    totalQuals,
    options.directKoSeeds ?? directSeeds.length,
    options.autoSizeKoToSeeds ?? true,
  );

  const slots = placeStage2Qualifiers(qualifiersByGroup, drawSize, directSeeds, {
    snakeSeeding: options.snakeSeeding ?? true,
  });

  const bracketNodes = buildKnockoutBracket(slots, {
    category,
    catPrefix: `${prefix}T`,
    stage: "TEAM_KO",
    playThirdPlace: options.playThirdPlace ?? false,
  });

  const ties: TeamTieState[] = bracketNodes.map((node) => ({
    tieId: node.matchId,
    category,
    stage: node.stage === "PLAYOFF_3RD" ? "PLAYOFF_3RD" : "TEAM_KO",
    format: formatKey,
    winThreshold,
    playAllRubbersInGroups: false, // KO always marks DEAD on clinch
    teamA: node.p1,
    teamX: node.p2,
    lineupA: null,
    lineupX: null,
    // Do NOT generate dummy rubbers for BYE ties!
    rubbers:
      node.status === "BYE"
        ? []
        : createRubbersForTie(formatKey, null, null),
    rubbersWonA: 0,
    rubbersWonX: 0,
    winnerSide: node.winnerSide,
    winnerTeam: node.winner,
    status: node.status === "RETIRED" ? "DONE" : node.status,
    drawRef: node.drawRef,
    nextMatchId: node.nextMatchId,
    nextSide: node.nextSide,
    loserNextMatchId: node.loserNextMatchId,
    loserNextSide: node.loserNextSide,
  }));

  return { bracketNodes, ties, drawSize };
}

/**
 * Direct KO helper for team categories that bypass groups.
 */
export function buildDirectTeamKO(
  category: string,
  teams: TeamRosterEntry[],
  options: TeamCategoryOptions = {},
): {
  bracketNodes: BracketMatchNode<TeamRosterEntry>[];
  ties: TeamTieState[];
  drawSize: number;
} {
  const formatKey: TeamFormatKey = options.format ?? "SWAYTHLING_5";
  const winThreshold = options.winThreshold ?? TEAM_FORMATS[formatKey].winThreshold;
  const prefix = catPrefixOf(category);
  const drawSize = computeStage2DrawSize(teams.length, 0, teams.length, true);
  const slots = placeDirectKoSeeds(teams, drawSize);
  const bracketNodes = buildKnockoutBracket(slots, {
    category,
    catPrefix: `${prefix}T`,
    stage: "TEAM_KO",
    playThirdPlace: options.playThirdPlace ?? false,
  });

  const ties: TeamTieState[] = bracketNodes.map((node) => ({
    tieId: node.matchId,
    category,
    stage: node.stage === "PLAYOFF_3RD" ? "PLAYOFF_3RD" : "TEAM_KO",
    format: formatKey,
    winThreshold,
    playAllRubbersInGroups: false,
    teamA: node.p1,
    teamX: node.p2,
    lineupA: null,
    lineupX: null,
    rubbers:
      node.status === "BYE"
        ? []
        : createRubbersForTie(formatKey, null, null),
    rubbersWonA: 0,
    rubbersWonX: 0,
    winnerSide: node.winnerSide,
    winnerTeam: node.winner,
    status: node.status === "RETIRED" ? "DONE" : node.status,
    drawRef: node.drawRef,
    nextMatchId: node.nextMatchId,
    nextSide: node.nextSide,
    loserNextMatchId: node.loserNextMatchId,
    loserNextSide: node.loserNextSide,
  }));

  return { bracketNodes, ties, drawSize };
}

/**
 * Advances a clinched KO team tie winner into `nextMatchId` (`nextSide`)
 * and semifinal loser into optional 3rd-place playoff tie.
 */
export function advanceTeamTieWinner(
  bracketNodes: BracketMatchNode<TeamRosterEntry>[],
  ties: TeamTieState[],
  clinchedTie: TeamTieState,
): void {
  if (!clinchedTie.winnerSide || !clinchedTie.winnerTeam) {
    throw new Error(`Tie ${clinchedTie.tieId} has not been clinched yet.`);
  }
  const summary = `${clinchedTie.rubbersWonA}-${clinchedTie.rubbersWonX}`;
  advanceBracketResult(
    bracketNodes,
    clinchedTie.tieId,
    clinchedTie.winnerSide,
    summary,
    clinchedTie.status === "WALKOVER" ? "WALKOVER" : "DONE",
  );

  // Sync updated participants/statuses from bracketNodes back to TeamTieState array
  const tieById = new Map(ties.map((t) => [t.tieId, t]));
  for (const node of bracketNodes) {
    const t = tieById.get(node.matchId);
    if (!t) continue;
    t.teamA = node.p1;
    t.teamX = node.p2;
    if (t.status === "WAITING" && node.status === "QUEUED") {
      t.status = "QUEUED";
    }
  }
}
