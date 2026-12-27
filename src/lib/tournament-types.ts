export type TournamentLevel = "DISTRICT" | "STATE" | "NATIONAL" | "OPEN";
export type TournamentMode = "DIRECT_KO" | "GROUPS_TO_KO" | "TEAM";

export interface TournamentSummary {
  slug: string;
  name: string;
  organiser: string;
  venue: string;
  level: TournamentLevel;
  mode: TournamentMode;
  tablesCount: number;
  startDate: string | null;
  endDate: string | null;
  playAllRubbersInGroups: boolean;
  upiId: string;
  payeeName: string;
  createdAt?: string;
  updatedAt?: string;
}

export const TOURNAMENT_LEVEL_LABELS: Record<TournamentLevel, string> = {
  DISTRICT: "District",
  STATE: "State",
  NATIONAL: "National",
  OPEN: "Open",
};

export const TOURNAMENT_MODE_LABELS: Record<TournamentMode, string> = {
  DIRECT_KO: "Direct Knockout",
  GROUPS_TO_KO: "Groups → KO",
  TEAM: "Team Championship",
};

export function slugifyTournamentCode(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function formatTournamentDates(
  startDate?: string | null,
  endDate?: string | null,
): string {
  if (!startDate && !endDate) return "";
  const fmt = (iso: string) => {
    const dt = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) return iso;
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(dt);
  };
  if (startDate && endDate && startDate !== endDate) {
    return `${fmt(startDate)} – ${fmt(endDate)}`;
  }
  return fmt(startDate ?? endDate!);
}
