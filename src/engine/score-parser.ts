import type { MatchScoreSummary } from "./types";

/**
 * Parses table tennis scores cleanly:
 * - Multi-set scores: "11-7, 11-4, 11-9" or "11-9 9-11 12-10 11-8"
 * - Compact game score: "3-1", "3-0", "2-3" (when max <= 7 && min <= 5)
 * - Single game score: "11-7" -> 1-0 games, 11-7 points
 * - Walkover / Retirement: "WO", "W/O", "WALKOVER", "RET" (requires explicit winnerSide)
 * - Rejects tied sets ("11-11") and tied game totals ("2-2").
 */
export function parseMatchScore(
  rawScore: string | null | undefined,
  explicitWinnerSide?: 1 | 2 | null,
): MatchScoreSummary {
  const s = String(rawScore ?? "").trim();

  if (!s) {
    if (explicitWinnerSide === 1 || explicitWinnerSide === 2) {
      return {
        ok: true,
        status: "DONE",
        winnerSide: explicitWinnerSide,
        summary: explicitWinnerSide === 1 ? "3-0" : "0-3",
        p1Games: explicitWinnerSide === 1 ? 3 : 0,
        p2Games: explicitWinnerSide === 2 ? 3 : 0,
        p1Points: 0,
        p2Points: 0,
        games: [],
      };
    }
    return {
      ok: false,
      error: "Score is empty and no winner side specified.",
      winnerSide: 0,
      summary: "",
      p1Games: 0,
      p2Games: 0,
      p1Points: 0,
      p2Points: 0,
      games: [],
    };
  }

  // Walkover / Retire markers
  if (/^(w\/?o|walkover|forfeit|dns)$/i.test(s)) {
    if (explicitWinnerSide !== 1 && explicitWinnerSide !== 2) {
      return {
        ok: false,
        error: "Walkover requires an explicit winnerSide (1 or 2).",
        winnerSide: 0,
        summary: "WO",
        p1Games: 0,
        p2Games: 0,
        p1Points: 0,
        p2Points: 0,
        games: [],
      };
    }
    return {
      ok: true,
      status: "WALKOVER",
      winnerSide: explicitWinnerSide,
      summary: "WO",
      p1Games: explicitWinnerSide === 1 ? 3 : 0,
      p2Games: explicitWinnerSide === 2 ? 3 : 0,
      p1Points: 0,
      p2Points: 0,
      games: [],
    };
  }

  if (/^(ret|retired|hurt)$/i.test(s)) {
    if (explicitWinnerSide !== 1 && explicitWinnerSide !== 2) {
      return {
        ok: false,
        error: "Retirement requires an explicit winnerSide (1 or 2).",
        winnerSide: 0,
        summary: "RET",
        p1Games: 0,
        p2Games: 0,
        p1Points: 0,
        p2Points: 0,
        games: [],
      };
    }
    return {
      ok: true,
      status: "RETIRED",
      winnerSide: explicitWinnerSide,
      summary: "RET",
      p1Games: explicitWinnerSide === 1 ? 3 : 0,
      p2Games: explicitWinnerSide === 2 ? 3 : 0,
      p1Points: 0,
      p2Points: 0,
      games: [],
    };
  }

  const tokens = s.match(/\d+\s*[-:]\s*\d+/g) ?? [];
  if (tokens.length === 0) {
    return {
      ok: false,
      error: "Use format like '3-1', '11-7, 11-4, 11-9', 'WO', or 'RET'.",
      winnerSide: 0,
      summary: "",
      p1Games: 0,
      p2Games: 0,
      p1Points: 0,
      p2Points: 0,
      games: [],
    };
  }

  // Single token: distinguish compact games score (e.g. "3-1") vs single game points ("11-7")
  if (tokens.length === 1) {
    const m = tokens[0]!.match(/^(\d+)\s*[-:]\s*(\d+)$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a === b) {
        return {
          ok: false,
          error: "Tie score not allowed.",
          winnerSide: 0,
          summary: `${a}-${b}`,
          p1Games: 0,
          p2Games: 0,
          p1Points: 0,
          p2Points: 0,
          games: [],
        };
      }
      if (Math.max(a, b) <= 7 && Math.min(a, b) <= 5) {
        return {
          ok: true,
          status: "DONE",
          winnerSide: a > b ? 1 : 2,
          summary: `${a}-${b}`,
          p1Games: a,
          p2Games: b,
          p1Points: 0,
          p2Points: 0,
          games: [],
        };
      }
      return {
        ok: true,
        status: "DONE",
        winnerSide: a > b ? 1 : 2,
        summary: `1-0 (${a}-${b})`,
        p1Games: a > b ? 1 : 0,
        p2Games: b > a ? 1 : 0,
        p1Points: a,
        p2Points: b,
        games: [{ p1: a, p2: b }],
      };
    }
  }

  let p1Games = 0;
  let p2Games = 0;
  let p1Points = 0;
  let p2Points = 0;
  const games: Array<{ p1: number; p2: number }> = [];

  for (let i = 0; i < tokens.length; i++) {
    const m = tokens[i]!.match(/^(\d+)\s*[-:]\s*(\d+)$/);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === b) {
      return {
        ok: false,
        error: `Set ${i + 1} is tied (${a}-${b}).`,
        winnerSide: 0,
        summary: "",
        p1Games,
        p2Games,
        p1Points,
        p2Points,
        games,
      };
    }
    p1Points += a;
    p2Points += b;
    games.push({ p1: a, p2: b });
    if (a > b) p1Games++;
    else p2Games++;
  }

  if (p1Games === p2Games) {
    return {
      ok: false,
      error: `Games tied (${p1Games}-${p2Games}).`,
      winnerSide: 0,
      summary: `${p1Games}-${p2Games}`,
      p1Games,
      p2Games,
      p1Points,
      p2Points,
      games,
    };
  }

  return {
    ok: true,
    status: "DONE",
    winnerSide: p1Games > p2Games ? 1 : 2,
    summary: `${p1Games}-${p2Games}`,
    p1Games,
    p2Games,
    p1Points,
    p2Points,
    games,
  };
}
