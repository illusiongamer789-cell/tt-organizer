export type IntakeKind = "entries" | "ranking" | "team_rosters";
export type ColumnMapping = Record<string, number | null>;

export interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
  aliases: RegExp[];
}

export function normalizeHeaderForMatch(raw: string): string {
  return raw
    .replace(/[_\-]+/g, " ")
    .replace(/#/g, " # ")
    .replace(/\s+/g, " ")
    .trim();
}

export const IMPORT_FIELD_DEFS: Record<IntakeKind, FieldDef[]> = {
  entries: [
    {
      key: "playerName",
      label: "Player Name",
      required: true,
      aliases: [
        /player\s*name/i,
        /full\s*name/i,
        /\bathlete\b/i,
        /\bcompetitor\b/i,
        /\bparticipant\b/i,
        /^name$/i,
      ],
    },
    {
      key: "category",
      label: "Category / Event",
      aliases: [/\bcategory\b/i, /\bevent\b/i, /age\s*group/i, /\bdivision\b/i, /\bdiscipline\b/i],
    },
    {
      key: "dob",
      label: "DOB / YoB",
      aliases: [/\bd\.?o\.?b\.?\b/i, /date\s*of\s*birth/i, /birth\s*date/i, /\by\.?o\.?b\.?\b/i, /year\s*of\s*birth/i],
    },
    {
      key: "club",
      label: "Club / Academy / Unit",
      aliases: [/\bclub\b/i, /\bacademy\b/i, /\bunit\b/i, /\bdistrict\b/i, /\bstate\b/i, /\bschool\b/i, /association/i, /institution/i],
    },
    {
      key: "entryId",
      label: "Entry / Player ID",
      aliases: [/entry\s*id/i, /player\s*id/i, /ttfi\s*id/i, /state\s*id/i, /reg(?:istration)?\s*id/i, /^sr\.?\s*no\.?$/i],
    },
    {
      key: "seed",
      label: "Seed / Rank",
      aliases: [
        /^seed$/i,
        /seed\s*(?:no|#|num|rank)/i,
        /final\s*rank/i,
        /\branking\b/i,
        /\brank\b/i,
        /\bseeding\b/i,
        /\bpos(?:ition)?\b/i,
      ],
    },
    {
      key: "phone",
      label: "Phone / Mobile",
      aliases: [/\bphone\b/i, /\bmobile\b/i, /whatsapp/i, /\bcontact\b/i, /\bcell\b/i, /\btel\b/i],
    },
    { key: "email", label: "Email", aliases: [/e-?mail/i] },
    { key: "fee", label: "Fee / Amount", aliases: [/\bfee\b/i, /\bamount\b/i, /entry\s*fee/i, /\btotal\b/i] },
    { key: "paidStatus", label: "Payment Status", aliases: [/payment\s*status/i, /paid\s*status/i, /fee\s*status/i, /^paid$/i] },
    { key: "utr", label: "UTR / Payment Ref", aliases: [/\butr\b/i, /transaction/i, /\btxn\b/i, /payment\s*ref/i, /reference/i, /receipt/i] },
    { key: "entryStatus", label: "Entry Status", aliases: [/entry\s*status/i, /^status$/i, /\bremarks?\b/i, /\bflag\b/i] },
  ],
  ranking: [
    {
      key: "playerName",
      label: "Player Name",
      required: true,
      aliases: [
        /players?\s*name/i,
        /full\s*name/i,
        /\bathlete\b/i,
        /\bcompetitor\b/i,
        /\bparticipant\b/i,
        /^name$/i,
        /^player$/i,
      ],
    },
    {
      key: "seed",
      label: "Rank / Seed",
      required: true,
      aliases: [
        /final\s*rank/i,
        /state\s*rank/i,
        /ttfi\s*rank/i,
        /seed\s*(?:no|#|num|rank)/i,
        /rank\s*(?:no|#|num)/i,
        /\branking\b/i,
        /\brank\b/i,
        /\bseed\b/i,
        /\bseeding\b/i,
        /\bpos(?:ition)?\b/i,
      ],
    },
    { key: "category", label: "Category / Event", aliases: [/^event$/i, /\bcategory\b/i, /age\s*group/i, /\bdivision\b/i, /\bdiscipline\b/i] },
    { key: "dob", label: "DOB / YoB", aliases: [/\bd\.?o\.?b\.?\b/i, /birth/i, /\by\.?o\.?b\.?\b/i, /year\s*of\s*birth/i] },
    { key: "club", label: "Club / District / State", aliases: [/\bclub\b/i, /\bacademy\b/i, /\bunit\b/i, /\bdistrict\b/i, /\bstate\b/i, /association/i] },
    { key: "totalPoints", label: "Total Points", aliases: [/total\s*points/i, /\bpoints?\b/i, /\bpts\b/i, /\bscore\b/i] },
    { key: "srNo", label: "Sr. No.", aliases: [/^sr\.?\s*no\.?$/i, /serial/i, /^sl\.?\s*no\.?$/i, /^sl\.?$/i] },
  ],
  team_rosters: [
    { key: "teamName", label: "Team Name", required: true, aliases: [/team\s*name/i, /^name$/i, /\bteam\b/i] },
    { key: "teamCode", label: "Team ID", aliases: [/team\s*id/i, /team\s*code/i, /^id$/i] },
    { key: "category", label: "Category / Event", aliases: [/\bcategory\b/i, /\bevent\b/i, /age\s*group/i] },
    { key: "unit", label: "Unit / District / State", aliases: [/unit/i, /\bdistrict\b/i, /\bstate\b/i, /\bclub\b/i, /\bacademy\b/i] },
    { key: "seed", label: "Seed / Rank", aliases: [/\bseed\b/i, /\brank\b/i, /\bpos(?:ition)?\b/i] },
    { key: "captain", label: "Captain", aliases: [/captain/i, /manager/i, /coach/i] },
    { key: "contact", label: "Contact / Mobile", aliases: [/contact/i, /phone/i, /mobile/i, /whatsapp/i] },
    { key: "paidStatus", label: "Paid Status", aliases: [/paid\s*status/i, /payment\s*status/i, /^paid$/i] },
    { key: "fee", label: "Fee / Amount", aliases: [/\bfee\b/i, /\bamount\b/i] },
    { key: "reserveFlag", label: "Reserve Flag", aliases: [/reserve/i] },
    { key: "lineupStatus", label: "Lineup Status", aliases: [/lineup/i, /status/i] },
  ],
};

export interface DiagnosticExportRow {
  sourceRow: number;
  name: string;
  category: string;
  club: string;
  status: string;
  issues: string;
  extra?: string;
}

function csvCell(val: unknown): string {
  const s = String(val ?? "");
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildErrorRowsCsv(rows: DiagnosticExportRow[]): string {
  const header = [
    "Source Row",
    "Name",
    "Category",
    "Club / Unit",
    "Status",
    "Diagnostic Issues",
    "Details",
  ].join(",");
  const lines = rows.map((r) =>
    [
      csvCell(r.sourceRow),
      csvCell(r.name),
      csvCell(r.category),
      csvCell(r.club),
      csvCell(r.status),
      csvCell(r.issues),
      csvCell(r.extra ?? ""),
    ].join(","),
  );
  return [header, ...lines].join("\r\n");
}
