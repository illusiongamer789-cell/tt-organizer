import { describe, expect, it } from "vitest";
import {
  advanceTeamTieWinner,
  computeTeamGroupStandings,
  generateTeamStage1Groups,
  lockTieLineups,
  parseMatchScore,
  promoteTeamGroupsToKO,
  scoreTeamRubber,
  submitTieLineup,
  substituteReservePlayer,
  validateTeamRosters,
  type TeamRosterEntry,
} from "../src/engine";

function makeTeam(
  id: string,
  name: string,
  category: string,
  club: string,
  seed: number,
  playerCount = 4,
  withReserve = true,
): TeamRosterEntry {
  const players = Array.from({ length: playerCount }, (_, i) => ({
    id: `${id}-P${i + 1}`,
    name: `${name} P${i + 1}`,
    isReserve: false,
  }));
  if (withReserve) {
    players.push({
      id: `${id}-R1`,
      name: `${name} Reserve`,
      isReserve: true,
    });
  }
  return {
    id,
    name,
    category,
    clubCanonical: club,
    seed,
    srNo: seed,
    players,
  };
}

describe("Score Parser edge cases", () => {
  it("parses multi-set, compact game, walkover, and retirement scores and rejects ties", () => {
    const multi = parseMatchScore("11-7, 9-11, 12-10, 11-4");
    expect(multi.ok).toBe(true);
    expect(multi.winnerSide).toBe(1);
    expect(multi.p1Games).toBe(3);
    expect(multi.p2Games).toBe(1);
    expect(multi.p1Points).toBe(43);

    const compact = parseMatchScore("1-3");
    expect(compact.ok).toBe(true);
    expect(compact.winnerSide).toBe(2);
    expect(compact.summary).toBe("1-3");

    expect(parseMatchScore("11-11").ok).toBe(false);
    expect(parseMatchScore("11-7, 7-11").ok).toBe(false);

    expect(parseMatchScore("WO").ok).toBe(false);
    const wo = parseMatchScore("WO", 2);
    expect(wo.ok).toBe(true);
    expect(wo.status).toBe("WALKOVER");
    expect(wo.winnerSide).toBe(2);

    const ret = parseMatchScore("RET", 1);
    expect(ret.ok).toBe(true);
    expect(ret.status).toBe("RETIRED");
  });
});

describe("Team Engine — full Groups -> KO wiring, dead rubbers, and lineup locks", () => {
  it("validates roster min/max players and detects duplicate player across two teams", () => {
    const t1 = makeTeam("T1", "Baroda A", "Men's Team", "TTAB", 1, 3);
    const t2 = makeTeam("T2", "Baroda B", "Men's Team", "TTAB", 2, 2); // too few!
    t2.players.push({ id: "T1-P1", name: "Baroda A P1", isReserve: false }); // duplicate across teams!

    const validated = validateTeamRosters([t1, t2]);
    expect(validated[0]!.eligibilityStatus).toBe("VALID");
    expect(validated[1]!.eligibilityStatus).toBe("INVALID");
    expect(validated[1]!.eligibilityErrors!.some((e) => e.includes("already registered"))).toBe(true);
  });

  it("keeps multiple team categories separate and runs full Groups -> KO with NextMatchId & BYEs", () => {
    const menTeams = [
      makeTeam("M1", "TTAB A", "Men's Team", "TTAB", 1),
      makeTeam("M2", "Deesha A", "Men's Team", "Deesha", 2),
      makeTeam("M3", "Shree A", "Men's Team", "Shree", 3),
      makeTeam("M4", "City TT", "Men's Team", "City TT", 4),
      makeTeam("M5", "Starlet", "Men's Team", "Starlet", 5),
      makeTeam("M6", "Parul", "Men's Team", "Parul University", 6),
    ];
    const womenTeams = [
      makeTeam("W1", "Women A", "Women's Team", "TTAB", 1),
      makeTeam("W2", "Women B", "Women's Team", "Deesha", 2),
      makeTeam("W3", "Women C", "Women's Team", "Shree", 3),
      makeTeam("W4", "Women D", "Women's Team", "City TT", 4),
      makeTeam("W5", "Women E", "Women's Team", "Starlet", 5),
      makeTeam("W6", "Women F", "Women's Team", "Parul University", 6),
    ];

    const stage1 = generateTeamStage1Groups([...menTeams, ...womenTeams], {
      "Men's Team": { format: "SWAYTHLING_5", groupSize: 3, qualifiersPerGroup: 2, playAllRubbersInGroups: false },
      "Women's Team": { format: "CORBILLON_3", groupSize: 3, qualifiersPerGroup: 2, playAllRubbersInGroups: true },
    });

    expect(stage1.size).toBe(2);
    const men = stage1.get("Men's Team")!;
    expect(men.groups).toHaveLength(2);
    expect(men.ties).toHaveLength(6); // 2 groups × 3 ties each

    // Test Group dead-rubber policy: default false -> R4/R5 become DEAD immediately after 3-0 clinch!
    const menTie0 = men.ties[0]!;
    scoreTeamRubber(menTie0, "R1", "3-0");
    scoreTeamRubber(menTie0, "R2", "3-1");
    scoreTeamRubber(menTie0, "R3", "3-0");
    expect(menTie0.status).toBe("DONE");
    expect(menTie0.winnerSide).toBe(1);
    expect(menTie0.rubbers.find((r) => r.code === "R4")!.isDead).toBe(true);
    expect(menTie0.rubbers.find((r) => r.code === "R4")!.status).toBe("DEAD");
    expect(menTie0.rubbers.find((r) => r.code === "R5")!.status).toBe("DEAD");
    expect(() => scoreTeamRubber(menTie0, "R4", "0-3")).toThrow(/DEAD/);

    // Complete remaining Men's ties
    for (let i = 1; i < men.ties.length; i++) {
      const t = men.ties[i]!;
      scoreTeamRubber(t, "R1", "3-0");
      scoreTeamRubber(t, "R2", "3-0");
      scoreTeamRubber(t, "R3", "3-0");
    }

    // Test playAllRubbersInGroups = true on Women's Team -> R4/R5 stay playable for RF/RA/RD!
    const women = stage1.get("Women's Team")!;
    const womenTie0 = women.ties[0]!;
    scoreTeamRubber(womenTie0, "R1", "3-0");
    scoreTeamRubber(womenTie0, "R2", "3-0");
    scoreTeamRubber(womenTie0, "R3", "3-0");
    expect(womenTie0.status).toBe("DONE");
    expect(womenTie0.rubbers.find((r) => r.code === "R4")!.isDead).toBe(false);
    expect(womenTie0.rubbers.find((r) => r.code === "R4")!.status).toBe("QUEUED");
    scoreTeamRubber(womenTie0, "R4", "1-3");
    expect(womenTie0.rubbersWonA).toBe(3);
    expect(womenTie0.rubbersWonX).toBe(1);

    // Promote Men's Team Q1/Q2 -> Stage 2 KO with 3rd-place playoff
    const { qualifiersByGroup } = computeTeamGroupStandings(
      men.groups,
      men.ties,
      2,
    );
    expect(qualifiersByGroup.flat()).toHaveLength(4);

    const ko = promoteTeamGroupsToKO("Men's Team", qualifiersByGroup, [], {
      format: "SWAYTHLING_5",
      playThirdPlace: true,
    });
    expect(ko.drawSize).toBe(4);
    const sf1 = ko.ties.find((t) => t.tieId.endsWith("-R1-M1"))!;
    const sf2 = ko.ties.find((t) => t.tieId.endsWith("-R1-M2"))!;
    const finalTie = ko.ties.find((t) => t.tieId.endsWith("-R2-M1"))!;
    expect(sf1.nextMatchId).toBe(finalTie.tieId);
    expect(sf1.nextSide).toBe("P1");
    expect(sf2.nextSide).toBe("P2");

    // In KO, R4/R5 must ALWAYS become DEAD immediately upon 3-0 clinch
    scoreTeamRubber(sf1, "R1", "3-0");
    scoreTeamRubber(sf1, "R2", "3-0");
    scoreTeamRubber(sf1, "R3", "3-0");
    expect(sf1.rubbers.find((r) => r.code === "R4")!.status).toBe("DEAD");
    expect(sf1.rubbers.find((r) => r.code === "R5")!.status).toBe("DEAD");

    advanceTeamTieWinner(ko.bracketNodes, ko.ties, sf1);
    expect(finalTie.teamA?.id).toBe(sf1.winnerTeam?.id);

    scoreTeamRubber(sf2, "R1", "0-3");
    scoreTeamRubber(sf2, "R2", "0-3");
    scoreTeamRubber(sf2, "R3", "0-3");
    advanceTeamTieWinner(ko.bracketNodes, ko.ties, sf2);
    expect(finalTie.teamX?.id).toBe(sf2.winnerTeam?.id);
    expect(finalTie.status).toBe("QUEUED");
  });

  it("auto-advances BYE ties in Team KO with ZERO dummy rubbers", () => {
    const teams = [
      makeTeam("B1", "Team 1", "Men's Team", "Club 1", 1),
      makeTeam("B2", "Team 2", "Men's Team", "Club 2", 2),
      makeTeam("B3", "Team 3", "Men's Team", "Club 3", 3),
    ];
    const quals = [
      [
        { participant: teams[1]!, groupNum: 1, groupLetter: "A", groupPos: 1 },
        { participant: teams[2]!, groupNum: 1, groupLetter: "A", groupPos: 2 },
      ],
    ];
    const ko = promoteTeamGroupsToKO("Men's Team", quals, [teams[0]!], {
      format: "SWAYTHLING_5",
    });
    const byeTie = ko.ties.find((t) => t.status === "BYE");
    expect(byeTie).toBeDefined();
    expect(byeTie!.rubbers).toHaveLength(0); // NO dummy rubbers vs "BYE"!
    expect(byeTie!.winnerTeam?.id).toBe("B1");
    // Final P1 slot already filled by auto-advanced seed #1
    const finalTie = ko.ties.find((t) => t.tieId.endsWith("-R2-M1"))!;
    expect(finalTie.teamA?.id).toBe("B1");
  });

  it("supports custom winThreshold (e.g., threshold=2) and enforces lineup locks + Chief Referee reserve subs", () => {
    const tA = makeTeam("LA", "Alpha", "Junior Team", "Club A", 1, 4, true);
    const tX = makeTeam("LX", "Beta", "Junior Team", "Club X", 2, 4, true);
    const stage1 = generateTeamStage1Groups([tA, tX], {
      "Junior Team": { format: "CORBILLON_3", groupSize: 2, winThreshold: 2 },
    });
    const tie = stage1.get("Junior Team")!.ties[0]!;

    // Use Player 4 (previously unreachable in Apps Script!)
    submitTieLineup(tie, "A", { A: "LA-P4", B: "LA-P2" });
    submitTieLineup(tie, "X", { X: "LX-P1", Y: "LX-P3" });
    expect(tie.rubbers[0]!.teamAPlayerIds).toEqual(["LA-P4"]);
    expect(tie.rubbers[0]!.teamXPlayerIds).toEqual(["LX-P1"]);

    // Manual lock prevents ordinary overwrite
    lockTieLineups(tie, "MANUAL_LOCK");
    expect(() =>
      submitTieLineup(tie, "A", { A: "LA-P1", B: "LA-P2" }),
    ).toThrow(/LOCKED/);

    // Umpire cannot override locked lineup
    expect(() =>
      substituteReservePlayer(tie, "A", "A", "LA-R1", {
        reason: "Injury",
        approvedBy: "Ump1",
        actorRole: "UMPIRE",
      }),
    ).toThrow(/CHIEF_REFEREE/);

    // Chief Referee can substitute reserve with mandatory reason & audit trail
    const updated = substituteReservePlayer(tie, "A", "A", "LA-R1", {
      reason: "Ankle injury during warm-up",
      approvedBy: "Ref Patel",
      actorRole: "CHIEF_REFEREE",
    });
    expect(updated.reserveSubs).toHaveLength(1);
    expect(updated.reserveSubs[0]!.inPlayerId).toBe("LA-R1");
    expect(tie.rubbers[0]!.teamAPlayerIds).toEqual(["LA-R1"]);

    // Custom winThreshold=2 clinches at 2-0 instead of hardcoded 3!
    scoreTeamRubber(tie, "R1", "3-1");
    scoreTeamRubber(tie, "R2", "3-0");
    expect(tie.status).toBe("DONE");
    expect(tie.rubbersWonA).toBe(2);
    expect(tie.winnerTeam?.id).toBe("LA");
    expect(tie.rubbers[2]!.status).toBe("DEAD");
  });
});
