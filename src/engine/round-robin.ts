import { compareBySeed } from "./seeding";
import type { SeedableParticipant, StandingRow } from "./types";

/**
 * Generates balanced round-robin pairings using the Berger/circle method.
 */
export function generateRoundRobinPairings<T>(players: T[]): Array<[T, T]> {
  const list: Array<T | null> = players.slice();
  if (list.length < 2) return [];
  if (list.length % 2 === 1) list.push(null);

  const n = list.length;
  const rounds = n - 1;
  const half = n / 2;
  const fixed = list[0]!;
  let rot = list.slice(1);
  const pairings: Array<[T, T]> = [];

  for (let r = 0; r < rounds; r++) {
    const roundList = [fixed, ...rot];
    for (let i = 0; i < half; i++) {
      const a = roundList[i];
      const b = roundList[n - 1 - i];
      if (a !== null && a !== undefined && b !== null && b !== undefined) {
        pairings.push([a, b]);
      }
    }
    const last = rot[rot.length - 1]!;
    rot = [last, ...rot.slice(0, rot.length - 1)];
  }
  return pairings;
}

export interface CompletedGroupResult {
  p1Id: string;
  p2Id: string;
  winnerSide: 1 | 2;
  status: "DONE" | "WALKOVER" | "RETIRED";
  p1Rubbers?: number;
  p2Rubbers?: number;
  p1Games: number;
  p2Games: number;
  p1Points: number;
  p2Points: number;
}

/**
 * Computes ITTF/TTFI-style standings:
 * - Individual: Standings Pts (2 win, 1 loss, 0 walkover loss) -> Wins -> H2H -> Games Ratio -> Points Ratio -> Seed
 * - Team (`isTeam = true`): Standings Pts -> Wins -> H2H -> Rubber Diff -> Games Ratio -> Points Ratio -> Seed
 */
export function computeGroupStandings<T extends SeedableParticipant>(
  participants: T[],
  results: CompletedGroupResult[],
  options: {
    qualifiersCount: number;
    isTeam?: boolean;
  },
): StandingRow<T>[] {
  const isTeam = options.isTeam ?? false;
  const stats = new Map<
    string,
    {
      participant: T;
      played: number;
      won: number;
      lost: number;
      rf: number;
      ra: number;
      gf: number;
      ga: number;
      pf: number;
      pa: number;
      pts: number;
      h2h: Map<string, number>;
    }
  >();

  for (const p of participants) {
    stats.set(p.id, {
      participant: p,
      played: 0,
      won: 0,
      lost: 0,
      rf: 0,
      ra: 0,
      gf: 0,
      ga: 0,
      pf: 0,
      pa: 0,
      pts: 0,
      h2h: new Map(),
    });
  }

  for (const m of results) {
    const a = stats.get(m.p1Id);
    const b = stats.get(m.p2Id);
    if (!a || !b) continue;

    a.played++;
    b.played++;
    a.rf += m.p1Rubbers ?? 0;
    a.ra += m.p2Rubbers ?? 0;
    b.rf += m.p2Rubbers ?? 0;
    b.ra += m.p1Rubbers ?? 0;
    a.gf += m.p1Games;
    a.ga += m.p2Games;
    b.gf += m.p2Games;
    b.ga += m.p1Games;
    a.pf += m.p1Points;
    a.pa += m.p2Points;
    b.pf += m.p2Points;
    b.pa += m.p1Points;

    if (m.winnerSide === 1) {
      a.won++;
      a.pts += 2;
      b.lost++;
      b.pts += m.status === "WALKOVER" ? 0 : 1;
      a.h2h.set(b.participant.id, 1);
      b.h2h.set(a.participant.id, -1);
    } else {
      b.won++;
      b.pts += 2;
      a.lost++;
      a.pts += m.status === "WALKOVER" ? 0 : 1;
      b.h2h.set(a.participant.id, 1);
      a.h2h.set(b.participant.id, -1);
    }
  }

  const ratio = (forVal: number, againstVal: number): number => {
    if (againstVal === 0) return forVal > 0 ? 9999 : 0;
    return Number((forVal / againstVal).toFixed(4));
  };

  const rows = [...stats.values()];
  rows.sort((a, b) => {
    if (b.pts !== a.pts) return b.pts - a.pts;
    if (b.won !== a.won) return b.won - a.won;

    // 2-way H2H
    const h2h = a.h2h.get(b.participant.id) ?? 0;
    if (h2h !== 0) return -h2h;

    if (isTeam) {
      const rdA = a.rf - a.ra;
      const rdB = b.rf - b.ra;
      if (rdB !== rdA) return rdB - rdA;
      const rRatDiff = ratio(b.rf, b.ra) - ratio(a.rf, a.ra);
      if (rRatDiff !== 0) return rRatDiff;
    }

    const gRatDiff = ratio(b.gf, b.ga) - ratio(a.gf, a.ga);
    if (gRatDiff !== 0) return gRatDiff;

    const pRatDiff = ratio(b.pf, b.pa) - ratio(a.pf, a.pa);
    if (pRatDiff !== 0) return pRatDiff;

    return compareBySeed(a.participant, b.participant);
  });

  return rows.map((row, idx) => {
    let tiebreakNote: string | null = null;
    if (idx > 0) {
      const prev = rows[idx - 1]!;
      if (prev.pts === row.pts) {
        const h = prev.h2h.get(row.participant.id) ?? 0;
        if (h !== 0) tiebreakNote = "H2H";
        else if (isTeam && prev.rf - prev.ra !== row.rf - row.ra) tiebreakNote = "RUBBER_DIFF";
        else if (ratio(prev.gf, prev.ga) !== ratio(row.gf, row.ga)) tiebreakNote = "GAME_RATIO";
        else if (ratio(prev.pf, prev.pa) !== ratio(row.pf, row.pa)) tiebreakNote = "POINT_RATIO";
        else tiebreakNote = "SEED";
      }
    }
    const qualTag = idx < options.qualifiersCount ? `Q${idx + 1}` : null;
    return {
      participant: row.participant,
      position: idx + 1,
      played: row.played,
      won: row.won,
      lost: row.lost,
      rubbersFor: row.rf,
      rubbersAgainst: row.ra,
      rubberDiff: row.rf - row.ra,
      gamesFor: row.gf,
      gamesAgainst: row.ga,
      gameRatio: ratio(row.gf, row.ga),
      pointsFor: row.pf,
      pointsAgainst: row.pa,
      pointsRatio: ratio(row.pf, row.pa),
      standingsPts: row.pts,
      qualTag,
      tiebreakNote,
    };
  });
}
