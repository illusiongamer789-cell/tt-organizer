import { describe, expect, it } from "vitest";
import {
  advanceBracketResult,
  buildKnockoutBracket,
  computeStage2DrawSize,
  distributeIntoGroups,
  generatePressBulletin,
  partitionDirectKoSeeds,
  placeStage2Qualifiers,
  repairBracketLinks,
  type SeedableParticipant,
  type Stage2Qualifier,
} from "../src/engine";

function makePlayers(count: number, clubFn: (i: number) => string): SeedableParticipant[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `P-${idx + 1}`,
    name: `Player ${idx + 1}`,
    clubCanonical: clubFn(idx),
    clubIsIndependent: clubFn(idx) === "Independent",
    seed: idx < 16 ? idx + 1 : null,
    srNo: idx + 1,
  }));
}

describe("Direct 8/16 KO seed bypass & BYE protection", () => {
  it("falls back to Direct KO when total entries < 2 * directSeeds", () => {
    const players = makePlayers(14, () => "TTAB"); // WS-like count (< 16 for target 8)
    const part = partitionDirectKoSeeds(players, 8);
    expect(part.useDirectKoFallback).toBe(true);
    expect(part.directSeeds).toHaveLength(0);
    expect(part.groupPool).toHaveLength(14);
  });

  it("bypasses top 16 seeds for Men's Open Singles (47 entries -> 16 direct + 31 group pool)", () => {
    const players = makePlayers(47, (i) => (i % 2 === 0 ? "TTAB" : "Deesha"));
    const part = partitionDirectKoSeeds(players, 16);
    expect(part.useDirectKoFallback).toBe(false);
    expect(part.directSeeds).toHaveLength(16);
    expect(part.groupPool).toHaveLength(31);
  });

  it("handles non-contiguous seed gaps cleanly when autoSizeKoToSeeds=false", () => {
    // Seeds 1..7 only (seed #8 missing)
    const players: SeedableParticipant[] = [
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `S-${i + 1}`,
        name: `Seed ${i + 1}`,
        clubCanonical: `Club ${i + 1}`,
        seed: i + 1,
        srNo: i + 1,
      })),
      ...Array.from({ length: 17 }, (_, i) => ({
        id: `U-${i + 1}`,
        name: `Unseeded ${i + 1}`,
        clubCanonical: `Club ${i + 10}`,
        seed: null,
        srNo: i + 8,
      })),
    ];

    const part = partitionDirectKoSeeds(players, 8);
    expect(part.directSeeds).toHaveLength(7);
    // Old Code.gs bug used target (8) + quals (9) = 17 -> 32 draw instead of 7 + 9 = 16!
    const size = computeStage2DrawSize(part.directSeeds.length, 9, 8, false);
    expect(size).toBe(16);
  });

  it("NEVER overwrites byeReserved slots belonging to top direct seeds during Stage 2 placement", () => {
    const directSeeds = makePlayers(4, (i) => `DirectClub-${i}`);
    // 6 qualifiers across 3 groups (Q1 + Q2 each) -> 10 total players in draw of 16 (6 BYEs)
    const qualifiersByGroup: Array<Stage2Qualifier<SeedableParticipant>[]> = [
      [
        { participant: { id: "Q1A", name: "Q1A", clubCanonical: "Alpha", seed: null, srNo: 10 }, groupNum: 1, groupLetter: "A", groupPos: 1 },
        { participant: { id: "Q2A", name: "Q2A", clubCanonical: "Alpha", seed: null, srNo: 11 }, groupNum: 1, groupLetter: "A", groupPos: 2 },
      ],
      [
        { participant: { id: "Q1B", name: "Q1B", clubCanonical: "Beta", seed: null, srNo: 12 }, groupNum: 2, groupLetter: "B", groupPos: 1 },
        { participant: { id: "Q2B", name: "Q2B", clubCanonical: "Beta", seed: null, srNo: 13 }, groupNum: 2, groupLetter: "B", groupPos: 2 },
      ],
      [
        { participant: { id: "Q1C", name: "Q1C", clubCanonical: "Gamma", seed: null, srNo: 14 }, groupNum: 3, groupLetter: "C", groupPos: 1 },
        { participant: { id: "Q2C", name: "Q2C", clubCanonical: "Gamma", seed: null, srNo: 15 }, groupNum: 3, groupLetter: "C", groupPos: 2 },
      ],
    ];

    const slots = placeStage2Qualifiers(qualifiersByGroup, 16, directSeeds);
    const reservedCount = slots.filter((s) => s.byeReserved).length;
    expect(reservedCount).toBe(6);
    // Every reserved slot must remain null/BYE
    for (const s of slots) {
      if (s.byeReserved) {
        expect(s.participant).toBeNull();
        expect(s.slotType).toBe("BYE");
      }
    }
    // Every direct seed #1..#4 must receive a BYE partner
    const seed1Slot = slots.find((s) => s.participant?.id === "P-1")!.slotIndex;
    expect(slots[seed1Slot ^ 1]!.participant).toBeNull();

    // Same-group Q1 & Q2 must land in opposite halves
    for (const g of ["A", "B", "C"]) {
      const q1 = slots.find((s) => s.groupLetter === g && s.groupPos === 1)!.slotIndex;
      const q2 = slots.find((s) => s.groupLetter === g && s.groupPos === 2)!.slotIndex;
      expect(q1 < 8).not.toBe(q2 < 8);
    }
  });
});

describe("Snake seeding + soft-penalty club balancing (large clubs)", () => {
  it("prevents singleton groups (5 players with groupSize=4 -> 2 groups of 3 & 2)", () => {
    const players = makePlayers(5, (i) => `Club-${i}`);
    const groups = distributeIntoGroups(players, { groupSize: 4 });
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.players.length).sort()).toEqual([2, 3]);
  });

  it("spreads large clubs (TTAB=12, Deesha=10 across 8 groups) evenly using quadratic soft penalty", () => {
    const pool: SeedableParticipant[] = [
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `T-${i}`,
        name: `TTAB Player ${i}`,
        clubCanonical: "TTAB",
        seed: null,
        srNo: i + 1,
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `D-${i}`,
        name: `Deesha Player ${i}`,
        clubCanonical: "Deesha",
        seed: null,
        srNo: i + 13,
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `O-${i}`,
        name: `Other ${i}`,
        clubCanonical: `Club ${i}`,
        seed: null,
        srNo: i + 23,
      })),
    ];

    const groups = distributeIntoGroups(pool, {
      groupSize: 4,
      snakeSeeding: true,
      separateSameUnit: true,
    });
    expect(groups).toHaveLength(8);

    const ttabCounts = groups.map(
      (g) => g.players.filter((p) => p.clubCanonical === "TTAB").length,
    );
    const deeshaCounts = groups.map(
      (g) => g.players.filter((p) => p.clubCanonical === "Deesha").length,
    );
    // 12 players across 8 groups -> ideal spread is min 1, max 2
    expect(Math.max(...ttabCounts) - Math.min(...ttabCounts)).toBeLessThanOrEqual(1);
    // 10 players across 8 groups -> ideal spread is min 1, max 2
    expect(Math.max(...deeshaCounts) - Math.min(...deeshaCounts)).toBeLessThanOrEqual(1);
  });
});

describe("Knockout bracket, link repair, 3rd place playoff, and PressResult", () => {
  it("builds bracket with 3rd place playoff, repairs broken links, and formats WhatsApp bulletin", () => {
    const players = makePlayers(4, (i) => `C-${i}`);
    const slots = players.map((p, idx) => ({
      slotIndex: idx,
      slotType: "ENTRY" as const,
      participant: p,
    }));
    const bracket = buildKnockoutBracket(slots, {
      category: "Men's Open Singles",
      catPrefix: "MS",
      stage: "DIRECT_KO",
      playThirdPlace: true,
    });

    // Break links deliberately and verify repair restores them
    bracket[0]!.nextMatchId = null;
    bracket[0]!.nextSide = null;
    const repaired = repairBracketLinks(bracket);
    expect(repaired).toBe(1);
    expect(bracket[0]!.nextMatchId).toBe("MS-R2-M1");
    expect(bracket[0]!.nextSide).toBe("P1");

    advanceBracketResult(bracket, "MS-R1-M1", 1, "11-7, 11-5, 11-8");
    advanceBracketResult(bracket, "MS-R1-M2", 2, "9-11, 8-11, 7-11");
    advanceBracketResult(bracket, "MS-R2-M1", 1, "3-1");
    advanceBracketResult(bracket, "MS-3P", 1, "3-2");

    const bulletin = generatePressBulletin("BDTTC-2026", "DIRECT_KO", bracket);
    expect(bulletin.rollOfHonour).toHaveLength(1);
    expect(bulletin.rollOfHonour[0]!.champion).toBe("Player 1");
    expect(bulletin.rollOfHonour[0]!.runnerUp).toBe("Player 4");
    expect(bulletin.rollOfHonour[0]!.thirdPlace).toBe("Player 2");
    expect(bulletin.whatsappMarkdown).toContain("*ROLL OF HONOUR*");
    expect(bulletin.whatsappMarkdown).toContain("Player 1 bt Player 4 3-1");
  });
});
