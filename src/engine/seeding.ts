import type {
  BracketSlot,
  GroupBucket,
  SeedableParticipant,
  Stage2Qualifier,
} from "./types";

export function nextPow2(n: number): number {
  let p = 1;
  const target = Math.max(1, n);
  while (p < target) p *= 2;
  return p;
}

export function roundName(size: number, rIdx: number): string {
  const rem = size / Math.pow(2, rIdx);
  if (rem === 1) return "Champion";
  if (rem === 2) return "Final";
  if (rem === 4) return "Semifinals";
  if (rem === 8) return "Quarterfinals";
  return `Round of ${rem}`;
}

export function groupIndexToLetter(idx: number): string {
  let n = idx;
  let res = "";
  while (n >= 0) {
    res = String.fromCharCode(65 + (n % 26)) + res;
    n = Math.floor(n / 26) - 1;
  }
  return res;
}

/** Deterministic comparator: valid positive seed ascending, unseeded last, then srNo. */
export function compareBySeed<T extends SeedableParticipant>(a: T, b: T): number {
  const sa = a.seed !== null && a.seed >= 1 ? a.seed : Number.POSITIVE_INFINITY;
  const sb = b.seed !== null && b.seed >= 1 ? b.seed : Number.POSITIVE_INFINITY;
  if (sa !== sb) return sa - sb;
  return a.srNo - b.srNo || a.name.localeCompare(b.name);
}

/** Standard power-of-2 knockout anchor order so #1 & #2 are in opposite halves. */
export function getBracketAnchorOrder(size: number): number[] {
  if (size <= 1) return [0];
  let order = [0, 1];
  while (order.length < size) {
    const nextSize = order.length * 2;
    const nextOrder = new Array<number>(nextSize);
    for (let i = 0; i < order.length; i++) {
      const v = order[i]!;
      nextOrder[i] = v % 2 === 0 ? v * 2 : v * 2 + 1;
    }
    for (let i = order.length; i < nextSize; i++) {
      nextOrder[i] = nextOrder[nextSize - 1 - i]! ^ 1;
    }
    order = nextOrder;
  }
  return order;
}

export interface DirectSeedPartition<T extends SeedableParticipant> {
  directSeeds: T[];
  groupPool: T[];
  useDirectKoFallback: boolean;
  fallbackReason?: string;
}

/**
 * Splits a category into direct KO seeds (bypassing Stage 1 groups) and group pool.
 * Fixes Apps Script edge case where non-contiguous seed gaps or fewer-than-target
 * seeds could mis-size the KO bracket.
 */
export function partitionDirectKoSeeds<T extends SeedableParticipant>(
  players: T[],
  directKoSeedTarget: number,
): DirectSeedPartition<T> {
  const sorted = players.slice().sort(compareBySeed);
  const target = Math.max(0, Math.floor(directKoSeedTarget));

  if (target === 0) {
    return {
      directSeeds: [],
      groupPool: sorted,
      useDirectKoFallback: sorted.length < 2,
      fallbackReason: sorted.length < 2 ? "Fewer than 2 players" : undefined,
    };
  }

  // Strictly take seeds in [1..target] — capped at actual seeded players so gaps don't invent ghosts
  const directSeeds = sorted.filter(
    (p) => p.seed !== null && p.seed >= 1 && p.seed <= target,
  );
  const directIds = new Set(directSeeds.map((p) => p.id));
  const groupPool = sorted.filter((p) => !directIds.has(p.id));

  if (sorted.length < target * 2) {
    return {
      directSeeds: [],
      groupPool: sorted,
      useDirectKoFallback: true,
      fallbackReason: `Entry count (${sorted.length}) < 2 * direct seeds (${target * 2}); falling back to Direct KO.`,
    };
  }

  if (groupPool.length < 2) {
    return {
      directSeeds: [],
      groupPool: sorted,
      useDirectKoFallback: true,
      fallbackReason: `Group pool (${groupPool.length}) < 2; falling back to Direct KO.`,
    };
  }

  return {
    directSeeds,
    groupPool,
    useDirectKoFallback: false,
  };
}

/**
 * Computes Stage 2 KO draw size respecting autoSizeKoToSeeds.
 * Fixes the Apps Script bug where autoSizeKoToSeeds=false used the raw config
 * target even when fewer direct seeds actually existed (e.g., #1..#7 only).
 */
export function computeStage2DrawSize(
  directSeedsCount: number,
  qualifiersCount: number,
  directSeedTarget: number,
  autoSizeKoToSeeds: boolean,
): number {
  const effectiveDirect = autoSizeKoToSeeds
    ? directSeedsCount
    : Math.min(directSeedsCount, directSeedTarget);
  return nextPow2(Math.max(2, effectiveDirect + qualifiersCount));
}

function unitKeyOf(p: SeedableParticipant | null): string | null {
  if (!p || p.clubIsIndependent) return null;
  const k = p.clubCanonical.trim().toLowerCase();
  if (!k || k === "independent" || k === "na" || k === "n/a" || k === "-") return null;
  return k;
}

function countClubInGroup<T extends SeedableParticipant>(
  group: GroupBucket<T>,
  unitKey: string | null,
): number {
  if (!unitKey) return 0;
  let count = 0;
  for (const p of group.players) {
    if (unitKeyOf(p) === unitKey) count++;
  }
  return count;
}

/**
 * Computes soft penalty for placing a band assignment into groups.
 * Penalty is quadratic on club multiplicity in each group (0 for 1st player,
 * 1 for 2nd, 4 for 3rd, 9 for 4th...) so large clubs like TTAB/Deesha spread
 * evenly across all groups (e.g., 2-2-2-2) instead of clustering (4-2-1-1).
 */
function bandCollisionPenalty<T extends SeedableParticipant>(
  groups: GroupBucket<T>[],
  assignments: Array<{ gIdx: number; player: T }>,
): number {
  let penalty = 0;
  const tempCounts = new Map<string, number>();

  for (const { gIdx, player } of assignments) {
    const unit = unitKeyOf(player);
    if (!unit) continue;
    const key = `${gIdx}|${unit}`;
    const existing = tempCounts.get(key) ?? countClubInGroup(groups[gIdx]!, unit);
    // Placing another player from the same club incurs escalating penalty
    penalty += existing * existing * 10 + existing * 5;
    tempCounts.set(key, existing + 1);
  }
  return penalty;
}

/**
 * Snake/serpentine group distribution with soft-penalty club balancing.
 * Improves on Apps Script's greedy binary swap (`separateUnitsInSeedBands_`):
 * - Prevents 1-player groups when n / targetSize leaves a singleton.
 * - Handles large clubs (e.g., TTAB=45, Deesha=35) by minimizing quadratic collision score
 *   within each seed band via pairwise swaps.
 */
export function distributeIntoGroups<T extends SeedableParticipant>(
  participants: T[],
  options: {
    groupSize?: number;
    snakeSeeding?: boolean;
    separateSameUnit?: boolean;
  } = {},
): GroupBucket<T>[] {
  const sorted = participants.slice().sort(compareBySeed);
  if (sorted.length === 0) return [];

  const targetSize = Math.max(2, Math.floor(options.groupSize ?? 4));
  const useSnake = options.snakeSeeding ?? true;
  const separateUnits = options.separateSameUnit ?? true;

  let numGroups = Math.max(1, Math.ceil(sorted.length / targetSize));
  if (numGroups > 1 && Math.floor(sorted.length / numGroups) < 2) {
    numGroups = Math.max(1, Math.floor(sorted.length / 2));
  }

  const groups: GroupBucket<T>[] = Array.from({ length: numGroups }, (_, g) => ({
    groupNum: g + 1,
    groupLetter: groupIndexToLetter(g),
    players: [],
    sameClubCollisions: 0,
  }));

  const totalWaves = Math.ceil(sorted.length / numGroups);
  for (let wave = 0; wave < totalWaves; wave++) {
    const band = sorted.slice(wave * numGroups, (wave + 1) * numGroups);
    const assigned = band.map((player, posInWave) => ({
      gIdx: useSnake && wave % 2 === 1 ? numGroups - 1 - posInWave : posInWave,
      player,
    }));

    if (separateUnits && numGroups > 1) {
      // Iterative pairwise swap optimization strictly within this seed band
      let currentPenalty = bandCollisionPenalty(groups, assigned);
      let improved = true;
      let guard = 0;
      while (improved && currentPenalty > 0 && guard < 100) {
        improved = false;
        guard++;
        for (let i = 0; i < assigned.length; i++) {
          for (let j = i + 1; j < assigned.length; j++) {
            const a = assigned[i]!;
            const b = assigned[j]!;
            if (unitKeyOf(a.player) === unitKeyOf(b.player)) continue;
            const tmp = a.player;
            a.player = b.player;
            b.player = tmp;
            const nextPenalty = bandCollisionPenalty(groups, assigned);
            if (nextPenalty < currentPenalty) {
              currentPenalty = nextPenalty;
              improved = true;
            } else {
              // Revert swap
              b.player = a.player;
              a.player = tmp;
            }
          }
        }
      }
    }

    for (const item of assigned) {
      groups[item.gIdx]!.players.push(item.player);
    }
  }

  // Record collision stats per group for audit/reporting
  for (const g of groups) {
    const seen = new Map<string, number>();
    let collisions = 0;
    for (const p of g.players) {
      const u = unitKeyOf(p);
      if (!u) continue;
      const c = seen.get(u) ?? 0;
      if (c > 0) collisions++;
      seen.set(u, c + 1);
    }
    g.sameClubCollisions = collisions;
  }

  return groups;
}

/**
 * Standard Direct KO placement: locks top seeds on anchor slots, prioritizes BYEs
 * to top seeds, then fills remaining unseeded slots.
 */
export function placeDirectKoSeeds<T extends SeedableParticipant>(
  participants: T[],
  drawSize: number,
): BracketSlot<T>[] {
  const slots: BracketSlot<T>[] = Array.from({ length: drawSize }, (_, idx) => ({
    slotIndex: idx,
    slotType: "BYE",
    participant: null,
  }));

  const sorted = participants.slice().sort(compareBySeed);
  const byeCount = Math.max(0, drawSize - sorted.length);
  const anchorOrder = getBracketAnchorOrder(drawSize);

  const seededCount = sorted.filter((p) => p.seed !== null && p.seed >= 1).length;
  const lockCount = Math.min(seededCount, drawSize);
  for (let i = 0; i < lockCount; i++) {
    const sIdx = anchorOrder[i]!;
    slots[sIdx] = {
      slotIndex: sIdx,
      slotType: "ENTRY",
      participant: sorted[i]!,
    };
  }

  // Reserve BYE partners for top seeds first
  const byeReserved = new Set<number>();
  for (let i = 0; i < anchorOrder.length && byeReserved.size < byeCount; i++) {
    const partner = anchorOrder[i]! ^ 1;
    if (slots[partner]!.participant === null) {
      byeReserved.add(partner);
      slots[partner]!.byeReserved = true;
    }
  }

  let pIdx = lockCount;
  for (let i = 0; i < drawSize && pIdx < sorted.length; i++) {
    if (slots[i]!.participant !== null || byeReserved.has(i)) continue;
    slots[i] = { slotIndex: i, slotType: "ENTRY", participant: sorted[pIdx++]! };
  }

  // Only if slots remain (shouldn't happen when drawSize >= sorted.length)
  for (let i = 0; i < drawSize && pIdx < sorted.length; i++) {
    if (slots[i]!.participant !== null) continue;
    slots[i] = { slotIndex: i, slotType: "ENTRY", participant: sorted[pIdx++]! };
  }

  return slots;
}

/**
 * Places Stage 2 qualifiers alongside Direct 8/16 KO seeds.
 * Fixes Apps Script's silent BYE overwrite bug:
 * - Strictly protects `byeReserved` slots belonging to top seeds.
 * - Separates same-group Q1/Q2 into opposite halves (+120 / -120).
 * - Penalizes same-unit R1 matchups (-60) and quarter matchups (-15).
 * - Reverses odd qualifier rank tiers (snake seeding).
 */
export function placeStage2Qualifiers<T extends SeedableParticipant>(
  qualifiersByGroup: Array<Stage2Qualifier<T>[]>,
  drawSize: number,
  directSeeds: T[],
  options: { snakeSeeding?: boolean } = {},
): BracketSlot<T>[] {
  const useSnake = options.snakeSeeding ?? true;
  const slots: BracketSlot<T>[] = Array.from({ length: drawSize }, (_, idx) => ({
    slotIndex: idx,
    slotType: "BYE",
    participant: null,
  }));

  const anchorOrder = getBracketAnchorOrder(drawSize);
  const directSorted = directSeeds.slice().sort(compareBySeed);
  const totalQuals = qualifiersByGroup.reduce((s, g) => s + g.length, 0);
  const totalPlayers = directSorted.length + totalQuals;
  const byeCount = Math.max(0, drawSize - totalPlayers);

  // 1. Anchor direct KO seeds
  for (let i = 0; i < directSorted.length && i < anchorOrder.length; i++) {
    const sIdx = anchorOrder[i]!;
    slots[sIdx] = {
      slotIndex: sIdx,
      slotType: "DIRECT_SEED",
      participant: directSorted[i]!,
    };
  }

  // 2. Reserve BYEs strictly for highest anchors (direct seeds first)
  const byeReserved = new Set<number>();
  for (let i = 0; i < anchorOrder.length && byeReserved.size < byeCount; i++) {
    const partner = anchorOrder[i]! ^ 1;
    if (slots[partner]!.participant === null && !byeReserved.has(partner)) {
      byeReserved.add(partner);
      slots[partner]!.byeReserved = true;
    }
  }

  // 3. Build snake-ordered rank tiers (all Q1s, reversed Q2s, ...)
  const maxPos = qualifiersByGroup.reduce((m, g) => Math.max(m, g.length), 0);
  const rankTiers: Array<Stage2Qualifier<T>[]> = [];
  for (let pos = 0; pos < maxPos; pos++) {
    const tier = qualifiersByGroup
      .map((g) => g[pos])
      .filter((q): q is Stage2Qualifier<T> => Boolean(q));
    if (useSnake && pos % 2 === 1) tier.reverse();
    rankTiers.push(tier);
  }

  const groupHalfMap = new Map<string, 0 | 1>();
  // Strictly exclude byeReserved slots from candidate pool!
  const openSlotOrder = anchorOrder.filter(
    (s) => slots[s]!.participant === null && !byeReserved.has(s),
  );

  const pickBest = (q: Stage2Qualifier<T>, candidates: number[]): number => {
    let best = -1;
    let bestScore = -1e9;
    const qUnit = unitKeyOf(q.participant);
    const quarterSize = Math.max(2, drawSize / 4);

    for (const s of candidates) {
      if (slots[s]!.participant !== null) continue;
      let sc = 0;
      const half: 0 | 1 = s < drawSize / 2 ? 0 : 1;
      const prevHalf = groupHalfMap.get(q.groupLetter);
      if (prevHalf !== undefined) {
        sc += half !== prevHalf ? 120 : -120;
      }

      // Check immediate R1 opponent
      const opp = slots[s ^ 1]!.participant;
      if (opp) {
        sc += 20;
        if (qUnit && unitKeyOf(opp) === qUnit) sc -= 60;
      }

      // Soft penalty for same club in same quarter
      if (qUnit) {
        const qStart = Math.floor(s / quarterSize) * quarterSize;
        for (let k = qStart; k < qStart + quarterSize && k < drawSize; k++) {
          if (k === s || k === (s ^ 1)) continue;
          if (unitKeyOf(slots[k]!.participant) === qUnit) sc -= 15;
        }
      }

      if (sc > bestScore) {
        bestScore = sc;
        best = s;
      }
    }
    return best;
  };

  let nextSeedNum = directSorted.length + 1;
  for (const tier of rankTiers) {
    for (const q of tier) {
      q.stage2Seed = nextSeedNum++;
      // NEVER fall back into byeReserved slots!
      const slot = pickBest(q, openSlotOrder);
      if (slot === -1) {
        throw new Error(
          `Insufficient non-BYE slots in draw of ${drawSize} for ${totalPlayers} players.`,
        );
      }
      slots[slot] = {
        slotIndex: slot,
        slotType: "QUALIFIER",
        participant: q.participant,
        groupLetter: q.groupLetter,
        groupPos: q.groupPos,
        stage2Seed: q.stage2Seed,
      };
      if (!groupHalfMap.has(q.groupLetter)) {
        groupHalfMap.set(q.groupLetter, slot < drawSize / 2 ? 0 : 1);
      }
    }
  }

  return slots;
}
