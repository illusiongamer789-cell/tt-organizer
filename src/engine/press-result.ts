import type { BracketMatchNode } from "./types";

export interface PressBulletin {
  tournamentName: string;
  organiser?: string;
  venue?: string;
  level?: string;
  mode: "DIRECT_KO" | "GROUPS_TO_KO" | "TEAM";
  rollOfHonour: Array<{
    category: string;
    champion: string;
    runnerUp: string;
    thirdPlace?: string;
    semifinalists: string[];
  }>;
  keyResults: Array<{
    matchId: string;
    category: string;
    round: string;
    winner: string;
    loser: string;
    score: string;
    bulletinText: string;
  }>;
  whatsappMarkdown: string;
}

export function generatePressBulletin(
  tournamentName: string,
  mode: "DIRECT_KO" | "GROUPS_TO_KO" | "TEAM",
  matches: BracketMatchNode[],
  meta?: { organiser?: string; venue?: string; level?: string },
): PressBulletin {
  const rollOfHonour: PressBulletin["rollOfHonour"] = [];
  const keyResults: PressBulletin["keyResults"] = [];

  const byCat = new Map<string, BracketMatchNode[]>();
  for (const m of matches) {
    if (!byCat.has(m.category)) byCat.set(m.category, []);
    byCat.get(m.category)!.push(m);
  }

  for (const [category, catMatches] of byCat.entries()) {
    const finalMatch = catMatches.find(
      (m) => m.roundLabel === "Final" && m.winner && m.p1 && m.p2,
    );
    const bronze = catMatches.find(
      (m) => m.stage === "PLAYOFF_3RD" && m.winner,
    );
    const semis = catMatches.filter((m) => m.roundLabel === "Semifinals");

    if (finalMatch && finalMatch.p1 && finalMatch.p2 && finalMatch.winner) {
      const runnerUp =
        finalMatch.winner.id === finalMatch.p1.id
          ? finalMatch.p2.name
          : finalMatch.p1.name;
      const semifinalists = semis
        .filter((s) => s.p1 && s.p2 && s.winner)
        .map((s) =>
          s.winner!.id === s.p1!.id ? s.p2!.name : s.p1!.name,
        );
      rollOfHonour.push({
        category,
        champion: finalMatch.winner.name,
        runnerUp,
        thirdPlace: bronze?.winner?.name,
        semifinalists,
      });
    }

    for (const m of catMatches) {
      if (
        m.status !== "DONE" &&
        m.status !== "WALKOVER" &&
        m.status !== "RETIRED"
      ) {
        continue;
      }
      if (!m.winner || !m.p1 || !m.p2) continue;
      const loser = m.winner.id === m.p1.id ? m.p2.name : m.p1.name;
      const score = m.rawScore ?? (m.status === "WALKOVER" ? "WO" : "RET");
      keyResults.push({
        matchId: m.matchId,
        category,
        round: m.roundLabel,
        winner: m.winner.name,
        loser,
        score,
        bulletinText: `${m.winner.name} bt ${loser} ${score}`,
      });
    }
  }

  const subtitleParts = [
    meta?.organiser,
    meta?.venue,
    meta?.level ? `${meta.level} Level` : "",
  ].filter(Boolean);

  const lines: string[] = [
    `*${tournamentName.toUpperCase()}*`,
    ...(subtitleParts.length > 0 ? [subtitleParts.join(" · ")] : []),
    `_Official Results Bulletin (${mode})_`,
    "",
  ];
  if (rollOfHonour.length > 0) {
    lines.push("*ROLL OF HONOUR*");
    for (const r of rollOfHonour) {
      lines.push(
        `• *${r.category}*: ${r.champion} (Winner) | ${r.runnerUp} (Runner-up)${r.thirdPlace ? ` | ${r.thirdPlace} (3rd)` : ""}`,
      );
    }
    lines.push("");
  }
  if (keyResults.length > 0) {
    lines.push("*KEY RESULTS*");
    for (const k of keyResults) {
      lines.push(`• ${k.category} (${k.round}): ${k.bulletinText}`);
    }
  }

  return {
    tournamentName,
    organiser: meta?.organiser,
    venue: meta?.venue,
    level: meta?.level,
    mode,
    rollOfHonour,
    keyResults,
    whatsappMarkdown: lines.join("\n"),
  };
}
