import { roundName } from "./seeding";
import type { BracketMatchNode, BracketSlot, SeedableParticipant } from "./types";

export interface BuildBracketOptions {
  category: string;
  catPrefix: string;
  stage: "DIRECT_KO" | "STAGE_2_KO" | "TEAM_KO";
  playThirdPlace?: boolean;
}

/**
 * Builds a complete knockout bracket graph pre-wired from Round 1 to Final
 * (and optional 3rd/4th place playoff) with deterministic match IDs,
 * `nextMatchId`, `nextSide`, and automatic BYE advancement.
 */
export function buildKnockoutBracket<T extends SeedableParticipant>(
  slots: BracketSlot<T>[],
  options: BuildBracketOptions,
): BracketMatchNode<T>[] {
  const size = slots.length;
  if (size < 2 || (size & (size - 1)) !== 0) {
    throw new Error(`Bracket drawSize must be a power of 2 >= 2 (got ${size}).`);
  }

  const rounds = Math.log2(size);
  const matches: BracketMatchNode<T>[] = [];
  const byId = new Map<string, BracketMatchNode<T>>();
  const thirdPlaceId =
    options.playThirdPlace && size >= 4 ? `${options.catPrefix}-3P` : null;

  for (let r = 1; r <= rounds; r++) {
    const matchesInRound = size / Math.pow(2, r);
    const label = roundName(size, r - 1);
    for (let m = 0; m < matchesInRound; m++) {
      const matchId = `${options.catPrefix}-R${r}-M${m + 1}`;
      const isFinal = r === rounds;
      const isSemi = r === rounds - 1;
      const nextMatchId = isFinal
        ? null
        : `${options.catPrefix}-R${r + 1}-M${Math.floor(m / 2) + 1}`;
      const nextSide: "P1" | "P2" | null = isFinal
        ? null
        : m % 2 === 0
          ? "P1"
          : "P2";

      const node: BracketMatchNode<T> = {
        matchId,
        category: options.category,
        stage: options.stage,
        roundNum: r,
        roundLabel: label,
        matchInRound: m + 1,
        drawRef: `${options.catPrefix}:R${r}:M${m + 1}`,
        nextMatchId,
        nextSide,
        loserNextMatchId: isSemi && thirdPlaceId ? thirdPlaceId : null,
        loserNextSide: isSemi && thirdPlaceId ? (m % 2 === 0 ? "P1" : "P2") : null,
        p1: r === 1 ? (slots[m * 2]?.participant ?? null) : null,
        p2: r === 1 ? (slots[m * 2 + 1]?.participant ?? null) : null,
        status: "WAITING",
        rawScore: null,
        winnerSide: null,
        winner: null,
      };
      matches.push(node);
      byId.set(matchId, node);
    }
  }

  if (thirdPlaceId) {
    const bronze: BracketMatchNode<T> = {
      matchId: thirdPlaceId,
      category: options.category,
      stage: "PLAYOFF_3RD",
      roundNum: rounds,
      roundLabel: "3rd Place Playoff",
      matchInRound: 1,
      drawRef: `${options.catPrefix}:3P`,
      nextMatchId: null,
      nextSide: null,
      loserNextMatchId: null,
      loserNextSide: null,
      p1: null,
      p2: null,
      status: "WAITING",
      rawScore: null,
      winnerSide: null,
      winner: null,
    };
    matches.push(bronze);
    byId.set(thirdPlaceId, bronze);
  }

  // Evaluate Round 1 BYEs and propagate winners automatically
  for (const m of matches) {
    if (m.roundNum !== 1) continue;
    if (m.p1 && m.p2) {
      m.status = "QUEUED";
    } else if (m.p1 && !m.p2) {
      m.status = "BYE";
      m.winnerSide = 1;
      m.winner = m.p1;
      propagateToNext(byId, m);
    } else if (!m.p1 && m.p2) {
      m.status = "BYE";
      m.winnerSide = 2;
      m.winner = m.p2;
      propagateToNext(byId, m);
    } else {
      m.status = "BYE";
    }
  }

  return matches;
}

function propagateToNext<T extends SeedableParticipant>(
  byId: Map<string, BracketMatchNode<T>>,
  match: BracketMatchNode<T>,
): void {
  if (match.winner && match.nextMatchId && match.nextSide) {
    const next = byId.get(match.nextMatchId);
    if (next) {
      if (match.nextSide === "P1") next.p1 = match.winner;
      else next.p2 = match.winner;
      if (next.p1 && next.p2 && next.status === "WAITING") {
        next.status = "QUEUED";
      }
    }
  }

  if (
    match.status !== "BYE" &&
    match.winnerSide !== null &&
    match.loserNextMatchId &&
    match.loserNextSide
  ) {
    const loser = match.winnerSide === 1 ? match.p2 : match.p1;
    const loserNext = byId.get(match.loserNextMatchId);
    if (loser && loserNext) {
      if (match.loserNextSide === "P1") loserNext.p1 = loser;
      else loserNext.p2 = loser;
      if (loserNext.p1 && loserNext.p2 && loserNext.status === "WAITING") {
        loserNext.status = "QUEUED";
      }
    }
  }
}

/**
 * Records a match result inside a bracket graph and advances winner
 * (and semifinal loser into 3rd-place playoff if enabled).
 */
export function advanceBracketResult<T extends SeedableParticipant>(
  matches: BracketMatchNode<T>[],
  matchId: string,
  winnerSide: 1 | 2,
  rawScore: string,
  status: "DONE" | "WALKOVER" | "RETIRED" = "DONE",
): BracketMatchNode<T> {
  const byId = new Map(matches.map((m) => [m.matchId, m]));
  const match = byId.get(matchId);
  if (!match) throw new Error(`Match ${matchId} not found in bracket.`);
  if (!match.p1 || !match.p2) {
    throw new Error(`Match ${matchId} does not have both participants assigned.`);
  }

  match.winnerSide = winnerSide;
  match.winner = winnerSide === 1 ? match.p1 : match.p2;
  match.rawScore = rawScore;
  match.status = status;

  propagateToNext(byId, match);
  return match;
}

/**
 * Repairs missing `nextMatchId` / `nextSide` links for all KO matches matching
 * `<PREFIX>-R<round>-M<num>` and re-propagates completed winners.
 */
export function repairBracketLinks<T extends SeedableParticipant>(
  matches: BracketMatchNode<T>[],
): number {
  const maxRoundByPrefix = new Map<string, number>();
  for (const m of matches) {
    const parsed = m.matchId.match(/^([A-Z0-9]+)-R(\d+)-M(\d+)$/i);
    if (!parsed) continue;
    const prefix = parsed[1]!.toUpperCase();
    const r = Number(parsed[2]);
    maxRoundByPrefix.set(prefix, Math.max(maxRoundByPrefix.get(prefix) ?? 0, r));
  }

  const byId = new Map(matches.map((m) => [m.matchId, m]));
  let repaired = 0;

  for (const m of matches) {
    const parsed = m.matchId.match(/^([A-Z0-9]+)-R(\d+)-M(\d+)$/i);
    if (!parsed) continue;
    const prefix = parsed[1]!.toUpperCase();
    const r = Number(parsed[2]);
    const matchNum = Number(parsed[3]);
    const maxR = maxRoundByPrefix.get(prefix) ?? r;
    const expectedNextId =
      r < maxR ? `${prefix}-R${r + 1}-M${Math.floor((matchNum - 1) / 2) + 1}` : null;
    const expectedNextSide: "P1" | "P2" | null =
      r < maxR ? ((matchNum - 1) % 2 === 0 ? "P1" : "P2") : null;

    if (m.nextMatchId !== expectedNextId || m.nextSide !== expectedNextSide) {
      m.nextMatchId = expectedNextId;
      m.nextSide = expectedNextSide;
      repaired++;
    }
  }

  for (const m of matches) {
    if (m.winner && (m.status === "DONE" || m.status === "BYE" || m.status === "WALKOVER" || m.status === "RETIRED")) {
      propagateToNext(byId, m);
    }
  }
  return repaired;
}
