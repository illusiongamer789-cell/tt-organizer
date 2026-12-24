export type TeamFormatKey =
  | "SWAYTHLING_5"
  | "CORBILLON_3"
  | "MODIFIED_5"
  | "DAVIS_4_DOUBLES";

export interface TeamRubberSpec {
  code: string;
  order: number;
  type: "S" | "D";
  label: string;
  aSlots: string[];
  xSlots: string[];
}

export interface TeamFormatDef {
  key: TeamFormatKey;
  name: string;
  winThreshold: number;
  minLineupSlots: string[];
  rubbers: TeamRubberSpec[];
}

export const TEAM_FORMATS: Record<TeamFormatKey, TeamFormatDef> = {
  SWAYTHLING_5: {
    key: "SWAYTHLING_5",
    name: "Swaythling Cup (5 Singles)",
    winThreshold: 3,
    minLineupSlots: ["A", "B", "C"],
    rubbers: [
      { code: "R1", order: 1, type: "S", label: "A vs X", aSlots: ["A"], xSlots: ["X"] },
      { code: "R2", order: 2, type: "S", label: "B vs Y", aSlots: ["B"], xSlots: ["Y"] },
      { code: "R3", order: 3, type: "S", label: "C vs Z", aSlots: ["C"], xSlots: ["Z"] },
      { code: "R4", order: 4, type: "S", label: "A vs Y", aSlots: ["A"], xSlots: ["Y"] },
      { code: "R5", order: 5, type: "S", label: "B vs X", aSlots: ["B"], xSlots: ["X"] },
    ],
  },
  CORBILLON_3: {
    key: "CORBILLON_3",
    name: "Corbillon Cup (4 Singles + 1 Doubles)",
    winThreshold: 3,
    minLineupSlots: ["A", "B"],
    rubbers: [
      { code: "R1", order: 1, type: "S", label: "A vs X", aSlots: ["A"], xSlots: ["X"] },
      { code: "R2", order: 2, type: "S", label: "B vs Y", aSlots: ["B"], xSlots: ["Y"] },
      { code: "R3", order: 3, type: "D", label: "Doubles (A/B vs X/Y)", aSlots: ["A", "B"], xSlots: ["X", "Y"] },
      { code: "R4", order: 4, type: "S", label: "A vs Y", aSlots: ["A"], xSlots: ["Y"] },
      { code: "R5", order: 5, type: "S", label: "B vs X", aSlots: ["B"], xSlots: ["X"] },
    ],
  },
  MODIFIED_5: {
    key: "MODIFIED_5",
    name: "Modified 5 (4 Singles + 1 Doubles)",
    winThreshold: 3,
    minLineupSlots: ["A", "B", "C"],
    rubbers: [
      { code: "R1", order: 1, type: "S", label: "A vs X", aSlots: ["A"], xSlots: ["X"] },
      { code: "R2", order: 2, type: "S", label: "B vs Y", aSlots: ["B"], xSlots: ["Y"] },
      { code: "R3", order: 3, type: "D", label: "Doubles (A/C vs X/Z)", aSlots: ["A", "C"], xSlots: ["X", "Z"] },
      { code: "R4", order: 4, type: "S", label: "A vs Y", aSlots: ["A"], xSlots: ["Y"] },
      { code: "R5", order: 5, type: "S", label: "C vs Z", aSlots: ["C"], xSlots: ["Z"] },
    ],
  },
  DAVIS_4_DOUBLES: {
    key: "DAVIS_4_DOUBLES",
    name: "Davis Format (4 Singles + 1 Doubles)",
    winThreshold: 3,
    minLineupSlots: ["A", "B"],
    rubbers: [
      { code: "R1", order: 1, type: "S", label: "A vs X", aSlots: ["A"], xSlots: ["X"] },
      { code: "R2", order: 2, type: "S", label: "B vs Y", aSlots: ["B"], xSlots: ["Y"] },
      { code: "R3", order: 3, type: "D", label: "Doubles (A/B vs X/Y)", aSlots: ["A", "B"], xSlots: ["X", "Y"] },
      { code: "R4", order: 4, type: "S", label: "A vs Y", aSlots: ["A"], xSlots: ["Y"] },
      { code: "R5", order: 5, type: "S", label: "B vs X", aSlots: ["B"], xSlots: ["X"] },
    ],
  },
};

export interface SeedableParticipant {
  id: string;
  name: string;
  clubCanonical: string;
  clubIsIndependent?: boolean;
  /** null = unseeded */
  seed: number | null;
  srNo: number;
}

export interface GroupBucket<T extends SeedableParticipant> {
  groupNum: number;
  groupLetter: string;
  players: T[];
  /** Number of extra same-club collisions beyond theoretical minimum. */
  sameClubCollisions: number;
}

export interface Stage2Qualifier<T extends SeedableParticipant> {
  participant: T;
  groupNum: number;
  groupLetter: string;
  groupPos: number;
  stage2Seed?: number;
}

export interface BracketSlot<T extends SeedableParticipant> {
  slotIndex: number;
  slotType: "DIRECT_SEED" | "QUALIFIER" | "ENTRY" | "BYE";
  participant: T | null;
  groupLetter?: string;
  groupPos?: number;
  stage2Seed?: number;
  byeReserved?: boolean;
}

export interface BracketMatchNode<T extends SeedableParticipant = SeedableParticipant> {
  matchId: string;
  category: string;
  stage: "DIRECT_KO" | "STAGE_2_KO" | "TEAM_KO" | "PLAYOFF_3RD";
  roundNum: number;
  roundLabel: string;
  matchInRound: number;
  drawRef: string;
  nextMatchId: string | null;
  nextSide: "P1" | "P2" | null;
  loserNextMatchId: string | null;
  loserNextSide: "P1" | "P2" | null;
  p1: T | null;
  p2: T | null;
  status: "BYE" | "WAITING" | "QUEUED" | "ON_COURT" | "DONE" | "WALKOVER" | "RETIRED";
  rawScore: string | null;
  winnerSide: 1 | 2 | null;
  winner: T | null;
}

export interface MatchScoreSummary {
  ok: boolean;
  error?: string;
  status?: "DONE" | "WALKOVER" | "RETIRED";
  winnerSide: 0 | 1 | 2;
  summary: string;
  p1Games: number;
  p2Games: number;
  p1Points: number;
  p2Points: number;
  games: Array<{ p1: number; p2: number }>;
}

export interface StandingRow<T extends SeedableParticipant = SeedableParticipant> {
  participant: T;
  position: number;
  played: number;
  won: number;
  lost: number;
  rubbersFor: number;
  rubbersAgainst: number;
  rubberDiff: number;
  gamesFor: number;
  gamesAgainst: number;
  gameRatio: number;
  pointsFor: number;
  pointsAgainst: number;
  pointsRatio: number;
  standingsPts: number;
  qualTag: string | null;
  tiebreakNote: string | null;
}
