import * as XLSX from "xlsx";
import type { EligibilityWarning } from "../db/schema";
import {
  nameSimilarity,
  normalizeEventLabel,
  normalizeName,
  normalizeWhitespace,
  parseDobToIso,
} from "./normalize";

export interface ExistingEntryCandidate {
  id?: string;
  playerName: string;
  categoryName: string;
  clubCanonical?: string;
}

export interface RankingRowPreview {
  sourceRow: number;
  /** Authoritative category derived from section header in col D (NOT corrupted col B). */
  categoryName: string;
  sectionHeader: string;
  /** Raw corrupted/legacy EVENT code from col B kept for audit. */
  colBEventCode: string;
  colBMismatch: boolean;
  srNo: number | null;
  playerName: string;
  dobIso: string | null;
  tournamentPoints: Array<number | "NP" | null>;
  totalPoints: number;
  rank: number | null;
  isTiedRank: boolean;
  tieGroupSize: number;
  matchStatus: "EXACT" | "FUZZY" | "UNMATCHED" | "NOT_EVALUATED";
  matchedEntry?: ExistingEntryCandidate;
  matchConfidence: number;
  warnings: EligibilityWarning[];
}

export interface RankingImportPreview {
  sheetName: string;
  sectionsDetected: Array<{
    row: number;
    header: string;
    categoryName: string;
    playerCount: number;
    colBMismatchCount: number;
  }>;
  totalRowsImported: number;
  colBMismatchCount: number;
  tiedRowsCount: number;
  missingDobCount: number;
  npCellsSkipped: number;
  exactMatchesCount: number;
  fuzzyMatchesCount: number;
  unmatchedCount: number;
  warnings: EligibilityWarning[];
  rows: RankingRowPreview[];
}

export interface RankingImportOptions {
  sheetName?: string;
  existingEntries?: ExistingEntryCandidate[];
  /** Minimum similarity score [0..1] to propose a fuzzy match. Default: 0.78 */
  fuzzyThreshold?: number;
  defaultCategory?: string;
  headerRowIndex?: number;
  columnMapping?: Record<string, number | null>;
}

const SECTION_HEADER_PATTERN =
  /^(men'?s\s+(?:open\s+)?singles|women'?s\s+(?:open\s+)?singles|jr\.?\s*u-?\d+\s*(boys|girls)|sub\s*jr\.?\s*u-?\d+\s*(boys|girls)|cadet\s+u-?\d+\s*(boys|girls)|hopes\s+u-?\d+\s*(boys|girls)|men'?s\s+\d+\+|women'?s\s+\d+\+)/i;

function parsePointCell(val: unknown): number | "NP" | null {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number" && Number.isFinite(val)) return val;
  const txt = normalizeWhitespace(val).toUpperCase();
  if (!txt) return null;
  if (txt === "NP" || txt === "N/P" || txt === "ABS") return "NP";
  const num = Number(txt);
  return Number.isFinite(num) ? num : null;
}

/**
 * Parses TTAB section-header ranking sheets AND flat ranking/seeding sheets safely:
 * - Tracks category strictly from section headers in col D (ignoring corrupted col B EVENT codes)
 * - Falls back cleanly to mapped Category column or defaultCategory for flat seeding files
 * - Records col B vs section-header mismatches as warnings
 * - Handles "NP" cells, tied Final Rankings, missing DOBs
 * - Runs fuzzy name matching preview against existing entries
 */
export function previewRankingImport(
  input: Buffer | Uint8Array | string,
  options: RankingImportOptions = {},
): RankingImportPreview {
  const wb =
    typeof input === "string"
      ? XLSX.readFile(input, { cellDates: false })
      : XLSX.read(input, { type: "buffer", cellDates: false });
  const sheetName =
    options.sheetName && wb.SheetNames.includes(options.sheetName)
      ? options.sheetName
      : wb.SheetNames[0];
  if (!sheetName) throw new Error("Ranking workbook contains no sheets.");

  const sheet = wb.Sheets[sheetName]!;
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: "",
  });

  // Locate header row containing PLAYERS NAME / Final Ranking (or explicit override)
  let hdrRowIdx =
    typeof options.headerRowIndex === "number" && options.headerRowIndex >= 0
      ? options.headerRowIndex
      : -1;
  if (hdrRowIdx === -1) {
    for (let i = 0; i < Math.min(15, rawRows.length); i++) {
      const joined = (rawRows[i] ?? []).map((c) => normalizeWhitespace(c)).join(" ");
      if (
        (/players?\s*name|\bathlete\b|^name\b/i.test(joined) && /rank|seed/i.test(joined))
      ) {
        hdrRowIdx = i;
        break;
      }
    }
  }
  if (hdrRowIdx === -1) hdrRowIdx = 0;

  const hdr = (rawRows[hdrRowIdx] ?? []).map((c) => normalizeWhitespace(c));
  const mapCol = (key: string, fallback: number): number => {
    const ov = options.columnMapping?.[key];
    if (typeof ov === "number" && ov >= 0) return ov;
    if (ov === null) return -1;
    return fallback;
  };

  const eventCol = mapCol(
    "category",
    hdr.findIndex((h) => /^event$/i.test(h) || /\bcategory\b/i.test(h) || /age\s*group/i.test(h)),
  );
  const srCol = mapCol("srNo", hdr.findIndex((h) => /sr\.?\s*no/i.test(h)));
  const nameCol = mapCol(
    "playerName",
    hdr.findIndex((h) => /players?\s*name|full\s*name|\bathlete\b|^name$/i.test(h)),
  );
  const dobCol = mapCol("dob", hdr.findIndex((h) => /birth|\bd\.?o\.?b\b|\by\.?o\.?b\b/i.test(h)));
  const totalCol = mapCol("totalPoints", hdr.findIndex((h) => /total\s*points|\bpoints?\b|\bpts\b/i.test(h)));
  const rankCol = mapCol("seed", hdr.findIndex((h) => /final\s*ranking|\branking\b|\brank\b|\bseed\b/i.test(h)));

  // Detect whether sheet uses section headers (legacy TTAB layout) vs flat rows with Category column
  const isFlatCategoryCol =
    eventCol >= 0 &&
    !/^event$/i.test(hdr[eventCol] ?? "") &&
    rawRows
      .slice(hdrRowIdx + 1, hdrRowIdx + 15)
      .every((r) => !SECTION_HEADER_PATTERN.test(normalizeWhitespace(r[nameCol >= 0 ? nameCol : 3])));

  // Tournament points columns sit between DOB and TOTAL POINTS
  const ptsStart = dobCol >= 0 ? dobCol + 1 : 6;
  const ptsEnd = totalCol >= 0 ? totalCol : Math.max(ptsStart, rankCol - 1);

  const existingByCat = new Map<string, ExistingEntryCandidate[]>();
  if (options.existingEntries) {
    for (const e of options.existingEntries) {
      const k = e.categoryName.toLowerCase();
      if (!existingByCat.has(k)) existingByCat.set(k, []);
      existingByCat.get(k)!.push(e);
    }
  }
  const fuzzyThreshold = options.fuzzyThreshold ?? 0.78;

  const preview: RankingImportPreview = {
    sheetName,
    sectionsDetected: [],
    totalRowsImported: 0,
    colBMismatchCount: 0,
    tiedRowsCount: 0,
    missingDobCount: 0,
    npCellsSkipped: 0,
    exactMatchesCount: 0,
    fuzzyMatchesCount: 0,
    unmatchedCount: 0,
    warnings: [],
    rows: [],
  };

  let currentSection: {
    row: number;
    header: string;
    categoryName: string;
    playerCount: number;
    colBMismatchCount: number;
  } | null = null;

  for (let r = hdrRowIdx + 1; r < rawRows.length; r++) {
    const row = rawRows[r] ?? [];
    const colB = eventCol >= 0 ? normalizeWhitespace(row[eventCol]) : "";
    const colD = normalizeWhitespace(row[nameCol >= 0 ? nameCol : 3]);
    const rankRaw = rankCol >= 0 ? normalizeWhitespace(row[rankCol]) : "";

    // Section header detection: col D matches known category heading and col B / rank are empty
    if (!colB && colD && !rankRaw && SECTION_HEADER_PATTERN.test(colD)) {
      currentSection = {
        row: r + 1,
        header: colD,
        categoryName: normalizeEventLabel(colD),
        playerCount: 0,
        colBMismatchCount: 0,
      };
      preview.sectionsDetected.push(currentSection);
      continue;
    }

    // Skip blank template rows (no player name)
    if (!colD) continue;

    // For flat seeding sheets (no section headers), derive category from Category column or defaultCategory
    let activeCategoryName: string = currentSection?.categoryName ?? "";
    let isFlatRow = false;
    if (isFlatCategoryCol || !currentSection) {
      const flatCatRaw = isFlatCategoryCol ? colB : options.defaultCategory ?? "";
      if (flatCatRaw) {
        activeCategoryName = normalizeEventLabel(flatCatRaw, options.defaultCategory ?? "");
        isFlatRow = true;
        if (!preview.sectionsDetected.some((s) => s.categoryName.toLowerCase() === activeCategoryName.toLowerCase())) {
          const sec: {
            row: number;
            header: string;
            categoryName: string;
            playerCount: number;
            colBMismatchCount: number;
          } = {
            row: r + 1,
            header: activeCategoryName,
            categoryName: activeCategoryName,
            playerCount: 0,
            colBMismatchCount: 0,
          };
          preview.sectionsDetected.push(sec);
          currentSection = sec;
        } else {
          currentSection =
            preview.sectionsDetected.find(
              (s) => s.categoryName.toLowerCase() === activeCategoryName.toLowerCase(),
            ) ?? currentSection;
        }
      } else if (!currentSection) {
        preview.warnings.push({
          code: "RANKING_ROW_OUTSIDE_SECTION",
          severity: "WARNING",
          message: `Row ${r + 1} ("${colD}") appears before any section header.`,
        });
        continue;
      }
    }

    const rowWarnings: EligibilityWarning[] = [];

    // Check whether corrupted col B disagrees with authoritative section header (legacy TTAB layout only)
    const mappedColB = colB ? normalizeEventLabel(colB) : "";
    const colBMismatch =
      !isFlatRow &&
      Boolean(
        colB && mappedColB.toLowerCase() !== activeCategoryName.toLowerCase(),
      );
    if (colBMismatch) {
      preview.colBMismatchCount++;
      currentSection!.colBMismatchCount++;
      rowWarnings.push({
        code: "CORRUPTED_EVENT_COL_B",
        severity: "WARNING",
        field: "eventCode",
        message: `Row ${r + 1}: col B says "${colB}" (${mappedColB}) inside "${currentSection!.header}" (${activeCategoryName}); section header used.`,
      });
    }

    const srRaw = srCol >= 0 ? parseInt(String(row[srCol] ?? ""), 10) : NaN;
    const dobIso = dobCol >= 0 ? parseDobToIso(row[dobCol]) : null;
    if (!dobIso) preview.missingDobCount++;

    const tournamentPoints: Array<number | "NP" | null> = [];
    let numericSum = 0;
    for (let c = ptsStart; c < ptsEnd; c++) {
      const cell = parsePointCell(row[c]);
      if (cell === "NP") preview.npCellsSkipped++;
      else if (typeof cell === "number") numericSum += cell;
      if (hdr[c] || cell !== null) tournamentPoints.push(cell);
    }

    const totalRaw = totalCol >= 0 ? Number(row[totalCol]) : NaN;
    const totalPoints = Number.isFinite(totalRaw) ? totalRaw : numericSum;
    const rankNum = rankCol >= 0 ? parseInt(rankRaw, 10) : NaN;
    const rank = Number.isFinite(rankNum) && rankNum >= 1 ? rankNum : null;

    // Fuzzy matching against existing Entries in the same category
    let matchStatus: RankingRowPreview["matchStatus"] = "NOT_EVALUATED";
    let matchedEntry: ExistingEntryCandidate | undefined;
    let matchConfidence = 0;

    if (options.existingEntries) {
      const pool = existingByCat.get(activeCategoryName.toLowerCase()) ?? [];
      const normTarget = normalizeName(colD);
      const exact = pool.find((e) => normalizeName(e.playerName) === normTarget);
      if (exact) {
        matchStatus = "EXACT";
        matchedEntry = exact;
        matchConfidence = 1;
        preview.exactMatchesCount++;
      } else {
        let best: ExistingEntryCandidate | undefined;
        let bestScore = 0;
        for (const cand of pool) {
          const score = nameSimilarity(colD, cand.playerName);
          if (score > bestScore) {
            bestScore = score;
            best = cand;
          }
        }
        if (best && bestScore >= fuzzyThreshold) {
          matchStatus = "FUZZY";
          matchedEntry = best;
          matchConfidence = bestScore;
          preview.fuzzyMatchesCount++;
          rowWarnings.push({
            code: "FUZZY_NAME_MATCH",
            severity: "INFO",
            field: "playerName",
            message: `"${colD}" matched "${best.playerName}" (${(bestScore * 100).toFixed(0)}%) — verify before committing seed.`,
          });
        } else {
          matchStatus = "UNMATCHED";
          matchConfidence = bestScore;
          preview.unmatchedCount++;
        }
      }
    }

    currentSection!.playerCount++;
    preview.totalRowsImported++;
    preview.rows.push({
      sourceRow: r + 1,
      categoryName: activeCategoryName,
      sectionHeader: currentSection!.header,
      colBEventCode: colB,
      colBMismatch,
      srNo: Number.isFinite(srRaw) ? srRaw : null,
      playerName: colD,
      dobIso,
      tournamentPoints,
      totalPoints,
      rank,
      isTiedRank: false,
      tieGroupSize: 1,
      matchStatus,
      matchedEntry,
      matchConfidence,
      warnings: rowWarnings,
    });
  }

  // Compute tied-rank flags within each category
  const rankGroups = new Map<string, RankingRowPreview[]>();
  for (const row of preview.rows) {
    if (row.rank === null) continue;
    const key = `${row.categoryName.toLowerCase()}|${row.rank}`;
    if (!rankGroups.has(key)) rankGroups.set(key, []);
    rankGroups.get(key)!.push(row);
  }
  for (const group of rankGroups.values()) {
    if (group.length > 1) {
      for (const row of group) {
        row.isTiedRank = true;
        row.tieGroupSize = group.length;
        preview.tiedRowsCount++;
        row.warnings.push({
          code: "TIED_FINAL_RANK",
          severity: "INFO",
          field: "rank",
          message: `Rank #${row.rank} is shared by ${group.length} players in ${row.categoryName}.`,
        });
      }
    }
  }

  return preview;
}
