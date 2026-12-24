import * as XLSX from "xlsx";
import { DEFAULT_CLUB_ALIASES, findCategoryByName } from "../config/categories";
import type { EligibilityWarning } from "../db/schema";
import {
  cleanPhone,
  normalizeEventLabel,
  normalizeName,
  normalizeWhitespace,
  parseDobToIso,
  parseFeeField,
  resolveClubAlias,
} from "./normalize";

export interface TeamRosterPlayerPreview {
  slotIndex: number; // 1..5 or 6+ for reserves
  rawCell: string;
  name: string;
  externalId: string | null;
  dobIso: string | null;
  gender: "MALE" | "FEMALE" | null;
  isReserve: boolean;
  warnings: EligibilityWarning[];
}

export interface ImportedTeamRosterPreview {
  sourceRow: number;
  teamCode: string;
  teamName: string;
  categoryName: string;
  unitRaw: string;
  unitCanonical: string;
  unitIsIndependent: boolean;
  seed: number | null;
  captainName: string;
  contactPhone: string;
  paidStatus: "PENDING" | "VERIFIED" | "EXEMPT" | "IMPORTED" | "REFUNDED";
  feeInr: number;
  players: TeamRosterPlayerPreview[];
  reserveFlagRaw: string;
  declaredLineupStatus: string;
  computedEligibilityStatus: "VALID" | "INVALID";
  eligibilityErrors: string[];
  warnings: EligibilityWarning[];
}

export interface TeamRostersImportPreview {
  sheetName: string;
  rowsScanned: number;
  teamsCount: number;
  validTeamsCount: number;
  invalidTeamsCount: number;
  duplicateCrossTeamCount: number;
  warnings: EligibilityWarning[];
  teams: ImportedTeamRosterPreview[];
}

export interface TeamRostersImportOptions {
  sheetName?: string;
  referenceDate?: string;
  clubAliases?: Record<string, string>;
  defaultCategory?: string;
  minPlayers?: number;
  maxPlayers?: number;
}

/**
 * Parses an inline player cell such as:
 * - "Ved Panchal"
 * - "Ved Panchal (TTAB-2026-1001 / 2008-04-12)"
 * - "Ved Panchal [TTAB-2026-1001, 12 Apr 2008, M]"
 * - "Ved Panchal | TTAB-2026-1001 | 2008-04-12 | Male"
 * - "Rohan Shah (R)" -> marks reserve flag automatically
 */
export function parseTeamPlayerCell(
  raw: unknown,
  slotIndex: number,
  defaultReserve = false,
): TeamRosterPlayerPreview | null {
  const rawCell = normalizeWhitespace(raw);
  if (!rawCell || rawCell === "-" || /^n\/a$/i.test(rawCell)) return null;

  let working = rawCell;
  let isReserve = defaultReserve;

  // Detect explicit inline reserve tag like "(R)", "(Res)", "[Reserve]"
  if (/[\(\[]\s*(r|res|reserve)\s*[\)\]]/i.test(working)) {
    isReserve = true;
    working = working.replace(/[\(\[]\s*(r|res|reserve)\s*[\)\]]/gi, " ").trim();
  }

  let name = working;
  let metaText = "";

  // Extract parenthesized or bracketed metadata: "Name (ID / DOB / Gender)"
  const parenMatch = working.match(/^(.+?)\s*[\(\[]([^)\]]+)[\)\]]\s*$/);
  if (parenMatch) {
    name = normalizeWhitespace(parenMatch[1]);
    metaText = normalizeWhitespace(parenMatch[2]);
  } else if (working.includes("|")) {
    const parts = working.split("|").map((p) => p.trim());
    name = parts[0] ?? "";
    metaText = parts.slice(1).join(" / ");
  }

  if (!name) return null;

  let externalId: string | null = null;
  let dobIso: string | null = null;
  let gender: "MALE" | "FEMALE" | null = null;
  const warnings: EligibilityWarning[] = [];

  if (metaText) {
    const tokens = metaText
      .split(/[/,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    for (const tok of tokens) {
      if (/^(m|male|boy|boys)$/i.test(tok)) {
        gender = "MALE";
      } else if (/^(f|female|girl|girls)$/i.test(tok)) {
        gender = "FEMALE";
      } else if (/^(res|reserve|r)$/i.test(tok)) {
        isReserve = true;
      } else if (
        /\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(tok) ||
        /\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(tok) ||
        /\d{1,2}\s+[A-Za-z]{3,}\s+\d{4}/.test(tok)
      ) {
        const parsedDob = parseDobToIso(tok);
        if (parsedDob) dobIso = parsedDob;
        else {
          warnings.push({
            code: "DOB_UNPARSEABLE",
            severity: "WARNING",
            field: `player${slotIndex}.dob`,
            message: `Could not parse DOB "${tok}" for player "${name}".`,
          });
        }
      } else if (/[A-Za-z0-9]+-[A-Za-z0-9-]+/.test(tok) || /^\d{4,}$/.test(tok)) {
        externalId = tok;
      }
    }
  }

  return {
    slotIndex,
    rawCell,
    name,
    externalId,
    dobIso,
    gender,
    isReserve,
    warnings,
  };
}

function findHeaderCol(headers: string[], patterns: RegExp[]): number {
  return headers.findIndex((h) => patterns.some((p) => p.test(h)));
}

function parsePaidStatus(raw: unknown): ImportedTeamRosterPreview["paidStatus"] {
  const txt = normalizeWhitespace(raw).toLowerCase();
  if (!txt) return "IMPORTED";
  if (/verified|paid|yes|complete/.test(txt)) return "VERIFIED";
  if (/exempt|free/.test(txt)) return "EXEMPT";
  if (/refund/.test(txt)) return "REFUNDED";
  if (/pending|unpaid|no/.test(txt)) return "PENDING";
  return "IMPORTED";
}

function parseReserveFlags(raw: unknown): Set<number | string> {
  const result = new Set<number | string>();
  const txt = normalizeWhitespace(raw);
  if (!txt || /^(no|none|-|n\/a|false|0)$/i.test(txt)) return result;

  for (const tok of txt.split(/[,;/\s]+/).filter(Boolean)) {
    const numMatch = tok.match(/^p?(?:layer)?\s*([1-6])$/i);
    if (numMatch) {
      result.add(Number(numMatch[1]));
    } else if (!/^(yes|y|true|1|reserve)$/i.test(tok)) {
      result.add(normalizeName(tok));
    }
  }
  return result;
}

/**
 * Dry-run parser & eligibility validator for `TeamRosters` CSV/XLSX files.
 * Supports headers:
 * `Team ID`, `Team Name`/`Name`, `Category`, `Unit/District/State`/`Unit/State`,
 * `Seed`, `Captain`, `Contact`, `Paid Status`/`Paid`, `Fee`,
 * `Player 1..5 (ID/DOB)`, `Reserve`/`Reserve Flag`, `Lineup Status`.
 */
export function previewTeamRostersImport(
  input: Buffer | Uint8Array | string,
  options: TeamRostersImportOptions = {},
): TeamRostersImportPreview {
  const wb =
    typeof input === "string"
      ? XLSX.readFile(input, { cellDates: false })
      : XLSX.read(input, { type: "buffer", cellDates: false });
  const sheetName =
    options.sheetName && wb.SheetNames.includes(options.sheetName)
      ? options.sheetName
      : wb.SheetNames[0];
  if (!sheetName) throw new Error("TeamRosters workbook contains no sheets.");

  const sheet = wb.Sheets[sheetName]!;
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: "",
  });

  if (rows.length < 2) {
    throw new Error("TeamRosters file has fewer than 2 rows.");
  }

  const refDate = options.referenceDate ?? new Date().toISOString().slice(0, 10);
  const aliases = options.clubAliases ?? DEFAULT_CLUB_ALIASES;
  const minPlayers = options.minPlayers ?? 3;
  const maxPlayers = options.maxPlayers ?? 5;
  const defaultCategory = options.defaultCategory ?? "Men's Team";

  const headers = (rows[0] ?? []).map((h) => normalizeWhitespace(h));
  const idCol = findHeaderCol(headers, [/^team\s*id$/i, /^id$/i]);
  const nameCol = findHeaderCol(headers, [/^team\s*name$/i, /^name$/i]);
  const catCol = findHeaderCol(headers, [/^category$/i, /^event$/i]);
  const unitCol = findHeaderCol(headers, [/unit/i, /district/i, /state/i, /club/i]);
  const seedCol = findHeaderCol(headers, [/^seed$/i]);
  const captainCol = findHeaderCol(headers, [/captain/i]);
  const contactCol = findHeaderCol(headers, [/contact/i, /phone/i, /whatsapp/i, /mobile/i]);
  const paidCol = findHeaderCol(headers, [/paid/i, /payment/i]);
  const feeCol = findHeaderCol(headers, [/fee/i]);
  const reserveFlagCol = findHeaderCol(headers, [/^reserve(\s*flag)?$/i, /^reserve\s*player$/i]);
  const lineupStatusCol = findHeaderCol(headers, [/lineup\s*status/i, /^status$/i]);

  // Identify Player 1..5 columns (supports optional "(ID/DOB)" suffixes)
  const playerCols: Array<{ colIdx: number; slotNum: number }> = [];
  for (let c = 0; c < headers.length; c++) {
    const h = headers[c]!;
    const m = h.match(/^player\s*(\d+)/i);
    if (m) {
      playerCols.push({ colIdx: c, slotNum: Number(m[1]) });
    }
  }
  playerCols.sort((a, b) => a.slotNum - b.slotNum);

  const preview: TeamRostersImportPreview = {
    sheetName,
    rowsScanned: rows.length,
    teamsCount: 0,
    validTeamsCount: 0,
    invalidTeamsCount: 0,
    duplicateCrossTeamCount: 0,
    warnings: [],
    teams: [],
  };

  // Track players across teams inside the same category for duplicate detection
  const playerIdentityByCat = new Map<string, Map<string, string>>();

  let seq = 1;
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const teamName = normalizeWhitespace(row[nameCol >= 0 ? nameCol : 1]);
    if (!teamName) continue;

    preview.teamsCount++;
    const rawId = idCol >= 0 ? normalizeWhitespace(row[idCol]) : "";
    const teamCode = rawId || `T-${String(seq++).padStart(2, "0")}`;
    const rawCategory = catCol >= 0 ? normalizeWhitespace(row[catCol]) : "";
    const categoryName = normalizeEventLabel(rawCategory, defaultCategory);
    const catMeta = findCategoryByName(categoryName);

    const unitRaw = unitCol >= 0 ? normalizeWhitespace(row[unitCol]) : "";
    const unitInfo = resolveClubAlias(unitRaw, aliases);
    const rawSeed = seedCol >= 0 ? parseInt(String(row[seedCol] ?? ""), 10) : NaN;
    const seed = Number.isFinite(rawSeed) && rawSeed >= 1 ? rawSeed : null;
    const captainName = captainCol >= 0 ? normalizeWhitespace(row[captainCol]) : "";
    const contactPhone = contactCol >= 0 ? cleanPhone(row[contactCol]) : "";
    const paidStatus = paidCol >= 0 ? parsePaidStatus(row[paidCol]) : "IMPORTED";
    const { feeInr } = feeCol >= 0 ? parseFeeField(row[feeCol]) : { feeInr: 0 };
    const reserveFlagRaw = reserveFlagCol >= 0 ? normalizeWhitespace(row[reserveFlagCol]) : "";
    const reserveFlags = parseReserveFlags(reserveFlagRaw);
    const declaredLineupStatus =
      lineupStatusCol >= 0 ? normalizeWhitespace(row[lineupStatusCol]) : "";

    const players: TeamRosterPlayerPreview[] = [];
    const eligibilityErrors: string[] = [];
    const teamWarnings: EligibilityWarning[] = [];

    for (const pc of playerCols) {
      const flagged = reserveFlags.has(pc.slotNum);
      const parsed = parseTeamPlayerCell(row[pc.colIdx], pc.slotNum, flagged);
      if (!parsed) continue;
      if (reserveFlags.has(normalizeName(parsed.name))) {
        parsed.isReserve = true;
      }
      players.push(parsed);
      teamWarnings.push(...parsed.warnings);
    }

    // Also allow a standalone "Reserve" column containing a player name/ID/DOB (not just a flag)
    if (
      reserveFlagRaw &&
      reserveFlags.size > 0 &&
      ![...reserveFlags].every((v) => typeof v === "number") &&
      !players.some((p) => p.isReserve)
    ) {
      const reservePlayer = parseTeamPlayerCell(reserveFlagRaw, 6, true);
      if (reservePlayer) {
        players.push(reservePlayer);
        teamWarnings.push(...reservePlayer.warnings);
      }
    }

    // Eligibility check 1: min/max main players (3..5)
    const mainPlayers = players.filter((p) => !p.isReserve);
    if (mainPlayers.length < minPlayers) {
      eligibilityErrors.push(
        `Team "${teamName}" has ${mainPlayers.length} main player(s); minimum required is ${minPlayers}.`,
      );
    }
    if (mainPlayers.length > maxPlayers) {
      eligibilityErrors.push(
        `Team "${teamName}" has ${mainPlayers.length} main player(s); maximum allowed is ${maxPlayers}.`,
      );
    }

    // Eligibility check 2: duplicate player within same team
    const internalKeys = new Set<string>();
    const catKey = categoryName.toLowerCase();
    if (!playerIdentityByCat.has(catKey)) {
      playerIdentityByCat.set(catKey, new Map());
    }
    const catSeen = playerIdentityByCat.get(catKey)!;

    for (const p of players) {
      const identityKey = p.externalId
        ? `id:${p.externalId.toLowerCase()}`
        : `name:${normalizeName(p.name)}`;

      if (internalKeys.has(identityKey)) {
        eligibilityErrors.push(
          `Duplicate player "${p.name}" listed multiple times inside "${teamName}".`,
        );
      } else {
        internalKeys.add(identityKey);
      }

      // Eligibility check 3: duplicate player across teams in same category
      const existingTeam = catSeen.get(identityKey);
      if (existingTeam && existingTeam !== teamName) {
        preview.duplicateCrossTeamCount++;
        eligibilityErrors.push(
          `Player "${p.name}" is already registered on "${existingTeam}" in ${categoryName}.`,
        );
      } else {
        catSeen.set(identityKey, teamName);
      }

      // Eligibility check 4: DOB cutoffs & future DOBs
      if (p.dobIso) {
        if (p.dobIso > refDate) {
          eligibilityErrors.push(
            `Player "${p.name}" has future DOB ${p.dobIso} (after ${refDate}).`,
          );
        }
        if (catMeta?.minDob && p.dobIso < catMeta.minDob) {
          eligibilityErrors.push(
            `Player "${p.name}" (DOB ${p.dobIso}) is over-age for ${categoryName} (min DOB ${catMeta.minDob}).`,
          );
        }
        if (catMeta?.maxDob && p.dobIso > catMeta.maxDob) {
          eligibilityErrors.push(
            `Player "${p.name}" (DOB ${p.dobIso}) is under-age for veteran ${categoryName} (max DOB ${catMeta.maxDob}).`,
          );
        }
      }

      // Eligibility check 5: Gender cutoffs
      if (
        catMeta &&
        (catMeta.gender === "MALE" || catMeta.gender === "FEMALE") &&
        p.gender &&
        p.gender !== catMeta.gender
      ) {
        eligibilityErrors.push(
          `Player "${p.name}" gender (${p.gender}) does not match ${categoryName} (${catMeta.gender}).`,
        );
      }
    }

    const computedEligibilityStatus: "VALID" | "INVALID" =
      eligibilityErrors.length === 0 ? "VALID" : "INVALID";
    if (computedEligibilityStatus === "VALID") preview.validTeamsCount++;
    else preview.invalidTeamsCount++;

    if (
      declaredLineupStatus &&
      declaredLineupStatus.toUpperCase() === "VALID" &&
      computedEligibilityStatus === "INVALID"
    ) {
      teamWarnings.push({
        code: "DECLARED_STATUS_MISMATCH",
        severity: "WARNING",
        field: "lineupStatus",
        message: `Row ${r + 1} (${teamName}) says "VALID" in sheet, but failed eligibility checks.`,
      });
    }

    preview.teams.push({
      sourceRow: r + 1,
      teamCode,
      teamName,
      categoryName,
      unitRaw,
      unitCanonical: unitInfo.canonical,
      unitIsIndependent: unitInfo.isIndependent,
      seed,
      captainName,
      contactPhone,
      paidStatus,
      feeInr,
      players,
      reserveFlagRaw,
      declaredLineupStatus,
      computedEligibilityStatus,
      eligibilityErrors,
      warnings: teamWarnings,
    });
  }

  return preview;
}
