import * as XLSX from "xlsx";
import type { EligibilityWarning } from "../db/schema";
import { normalizeHeaderForMatch } from "./import-fields";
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
  sourceFileName?: string;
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
 * Parses positive rank/seed values across common formats:
 * "1", 1, "#1", "Seed 1", "S1", "S-3", "Rank 2", "Pos 4", "2nd", "16T".
 */
export function parseRankValue(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) && val >= 1 ? Math.floor(val) : null;
  }
  const txt = normalizeWhitespace(val);
  if (!txt) return null;
  if (/^(?:np|n\/p|abs|na|n\/a|unseeded|none|-+)$/i.test(txt)) return null;

  const direct = txt.match(/^\d{1,4}$/);
  if (direct) {
    const n = Number(direct[0]);
    return n >= 1 ? n : null;
  }

  const formatted = txt.match(
    /^(?:#|seed(?:ed)?|rank(?:ing)?|pos(?:ition)?|no\.?|sr\.?\s*no\.?|s)?[\s.#:\-]*(\d{1,4})(?:st|nd|rd|th|t)?$/i,
  );
  if (formatted) {
    const n = Number(formatted[1]);
    return n >= 1 ? n : null;
  }
  return null;
}

/**
 * Forward-fills merged cell ranges so merged category/section labels
 * are readable on every row they span.
 */
function expandMergedCells(sheet: XLSX.WorkSheet, rawRows: unknown[][]): void {
  const merges = sheet["!merges"];
  if (!Array.isArray(merges) || merges.length === 0) return;

  for (const merge of merges) {
    const originVal = rawRows[merge.s.r]?.[merge.s.c];
    if (originVal === undefined || originVal === null || originVal === "") continue;
    for (let r = merge.s.r; r <= merge.e.r; r++) {
      if (!rawRows[r]) continue;
      // Only propagate vertical merges within the same column (avoid overwriting headers across rows)
      if (merge.s.c === merge.e.c) {
        for (let c = merge.s.c; c <= merge.e.c; c++) {
          if (rawRows[r]![c] === "" || rawRows[r]![c] === undefined || rawRows[r]![c] === null) {
            rawRows[r]![c] = originVal;
          }
        }
      }
    }
  }
}

function inferCategoryFromHint(rawHint: string | undefined): string {
  if (!rawHint) return "";
  const cleaned = rawHint
    .replace(/\.(xlsx|xls|csv)$/i, "")
    .replace(/[_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";

  // Check explicit category patterns inside sheet names / filenames
  if (/women'?s?\s+doubles/i.test(cleaned)) return "Women's Doubles";
  if (/men'?s?\s+doubles/i.test(cleaned)) return "Men's Doubles";
  if (/mix(?:ed)?\s+doubles/i.test(cleaned)) return "Mixed Doubles";
  if (/women'?s?\s+(?:open\s+)?singles/i.test(cleaned)) return "Women's Open Singles";
  if (/men'?s?\s+(?:open\s+)?singles/i.test(cleaned)) return "Men's Open Singles";
  if (/\bu\s*9\s*boys\b|\bboys\s*u\s*9\b/i.test(cleaned)) return "Hopes Boys Singles (U9)";
  if (/\bu\s*9\s*girls\b|\bgirls\s*u\s*9\b/i.test(cleaned)) return "Hopes Girls Singles (U9)";
  if (/\bu\s*11\s*boys\b|\bboys\s*u\s*11\b/i.test(cleaned)) return "U-11 Boys Singles";
  if (/\bu\s*11\s*girls\b|\bgirls\s*u\s*11\b/i.test(cleaned)) return "U-11 Girls Singles";
  if (/\bu\s*13\s*boys\b|\bboys\s*u\s*13\b/i.test(cleaned)) return "U-13 Boys Singles";
  if (/\bu\s*13\s*girls\b|\bgirls\s*u\s*13\b/i.test(cleaned)) return "U-13 Girls Singles";
  if (/\bu\s*15\s*boys\b|\bboys\s*u\s*15\b/i.test(cleaned)) return "U-15 Boys Singles";
  if (/\bu\s*15\s*girls\b|\bgirls\s*u\s*15\b/i.test(cleaned)) return "U-15 Girls Singles";
  if (/\bu\s*17\s*boys\b|\bboys\s*u\s*17\b/i.test(cleaned)) return "U-17 Boys Singles";
  if (/\bu\s*17\s*girls\b|\bgirls\s*u\s*17\b/i.test(cleaned)) return "U-17 Girls Singles";
  if (/\bu\s*19\s*boys\b|\bboys\s*u\s*19\b/i.test(cleaned)) return "U-19 Boys Singles";
  if (/\bu\s*19\s*girls\b|\bgirls\s*u\s*19\b/i.test(cleaned)) return "U-19 Girls Singles";
  if (/\b(?:ms|mens\s*open)\b/i.test(cleaned)) return "Men's Open Singles";
  if (/\b(?:ws|womens\s*open)\b/i.test(cleaned)) return "Women's Open Singles";

  const normalized = normalizeEventLabel(cleaned);
  return normalized.toLowerCase() !== cleaned.toLowerCase() ? normalized : "";
}

/**
 * Parses TTAB section-header ranking sheets AND flat ranking/seeding sheets safely:
 * - Tracks category strictly from section headers in col D (ignoring corrupted col B EVENT codes)
 * - Expands vertical merged cells and handles snake_case/formatted headers & ranks ("#1", "Seed 2", "3rd")
 * - Falls back cleanly across Event/Category col, defaultCategory, sheetName, fileName, or sole tournament category
 * - Never silently drops valid seeding rows just because a section header is missing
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
  expandMergedCells(sheet, rawRows);

  // Locate header row containing player name + rank/seed/pos (or explicit override)
  let hdrRowIdx =
    typeof options.headerRowIndex === "number" && options.headerRowIndex >= 0
      ? options.headerRowIndex
      : -1;
  if (hdrRowIdx === -1) {
    for (let i = 0; i < Math.min(15, rawRows.length); i++) {
      const normCells = (rawRows[i] ?? []).map((c) =>
        normalizeHeaderForMatch(normalizeWhitespace(c)),
      );
      const joined = normCells.join(" ");
      if (
        /\b(players?\s*name|full\s*name|athlete|competitor|participant|name|player)\b/i.test(joined) &&
        /\b(ranking|rank|seed|seeding|pos|position|sr\.?\s*no\.?)\b/i.test(joined)
      ) {
        hdrRowIdx = i;
        break;
      }
    }
  }
  if (hdrRowIdx === -1) hdrRowIdx = 0;

  const hdr = (rawRows[hdrRowIdx] ?? []).map((c) => normalizeWhitespace(c));
  const normHdr = hdr.map((h) => normalizeHeaderForMatch(h));
  const mapCol = (key: string, fallback: number): number => {
    const ov = options.columnMapping?.[key];
    if (typeof ov === "number" && ov >= 0) return ov;
    if (ov === null) return -1;
    return fallback;
  };

  const eventCol = mapCol(
    "category",
    normHdr.findIndex((h) =>
      /\b(event|category|age\s*group|division|discipline)\b/i.test(h),
    ),
  );
  const srCol = mapCol(
    "srNo",
    normHdr.findIndex((h) => /^sr\.?\s*no\.?$/i.test(h) || /serial/i.test(h) || /^sl\.?(?:\s*no\.?)?$/i.test(h)),
  );
  const nameCol = mapCol(
    "playerName",
    normHdr.findIndex((h) =>
      /\b(players?\s*name|full\s*name|athlete|competitor|participant)\b/i.test(h) ||
      /^name$/i.test(h) ||
      /^player$/i.test(h),
    ),
  );
  const dobCol = mapCol(
    "dob",
    normHdr.findIndex((h) => /\b(birth|d\.?o\.?b\.?|y\.?o\.?b\.?)\b/i.test(h)),
  );
  const totalCol = mapCol(
    "totalPoints",
    normHdr.findIndex((h) => /total\s*points|\bpoints?\b|\bpts\b/i.test(h)),
  );
  let rankCol = mapCol(
    "seed",
    normHdr.findIndex((h) =>
      /\b(final\s*rank(?:ing)?|state\s*rank(?:ing)?|ttfi\s*rank(?:ing)?|seed\s*(?:no|#|num|rank)?|rank\s*(?:no|#|num)?|ranking|seeding|pos(?:ition)?)\b/i.test(h),
    ),
  );

  // Fallback to Sr. No. as seed rank ONLY if no dedicated Rank/Seed column exists AND
  // the sheet/file name clearly indicates seeding/ranking.
  const seedingContextText = `${sheetName} ${options.sourceFileName ?? ""}`.replace(
    /[_\-.]+/g,
    " ",
  );
  let usedSrNoAsSeedFallback = false;
  if (
    rankCol === -1 &&
    options.columnMapping?.seed === undefined &&
    srCol >= 0 &&
    /\b(seed|seeding|rank|ranking)\b/i.test(seedingContextText)
  ) {
    rankCol = srCol;
    usedSrNoAsSeedFallback = true;
  }

  // Detect directly whether the sheet actually contains legacy TTAB section headers
  const hasSectionHeaders = rawRows.slice(hdrRowIdx + 1).some((r) => {
    const cB = eventCol >= 0 ? normalizeWhitespace(r?.[eventCol]) : "";
    const cD = normalizeWhitespace(r?.[nameCol >= 0 ? nameCol : 3]);
    const rRaw = rankCol >= 0 ? normalizeWhitespace(r?.[rankCol]) : "";
    return !cB && Boolean(cD) && !rRaw && SECTION_HEADER_PATTERN.test(cD);
  });

  // Flat sheets can use any Event/Category column directly (even if named "Event")
  const isFlatCategoryCol = !hasSectionHeaders && eventCol >= 0;

  // Resolve a fallback category for flat sheets that omit a Category/Event column
  const uniqueExistingCats = [
    ...new Set((options.existingEntries ?? []).map((e) => e.categoryName).filter(Boolean)),
  ];
  const inferredSheetCat = inferCategoryFromHint(sheetName);
  const inferredFileCat = inferCategoryFromHint(options.sourceFileName);
  const singleTournamentCat = uniqueExistingCats.length === 1 ? uniqueExistingCats[0]! : "";
  const fallbackFlatCategory =
    options.defaultCategory ||
    inferredSheetCat ||
    inferredFileCat ||
    singleTournamentCat ||
    "Unspecified Category";

  // Tournament points columns sit between DOB and TOTAL POINTS
  const ptsStart = dobCol >= 0 ? dobCol + 1 : 6;
  const ptsEnd = totalCol >= 0 ? totalCol : Math.max(ptsStart, rankCol - 1);

  const existingByCat = new Map<string, ExistingEntryCandidate[]>();
  if (options.existingEntries) {
    for (const e of options.existingEntries) {
      const k = e.categoryName.toLowerCase();
      if (!existingByCat.has(k)) existingByCat.set(k, []);
      existingByCat.get(k)!.push(e);

      const normK = normalizeEventLabel(e.categoryName).toLowerCase();
      if (normK && normK !== k) {
        if (!existingByCat.has(normK)) existingByCat.set(normK, []);
        existingByCat.get(normK)!.push(e);
      }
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

  if (usedSrNoAsSeedFallback) {
    preview.warnings.push({
      code: "SR_NO_USED_AS_SEED",
      severity: "INFO",
      field: "seed",
      message: `No dedicated Rank/Seed column found; using "${hdr[srCol]}" column values as seed numbers.`,
    });
  }

  let currentSection: {
    row: number;
    header: string;
    categoryName: string;
    playerCount: number;
    colBMismatchCount: number;
  } | null = null;

  const ensureSection = (rowNum: number, catName: string) => {
    const existing = preview.sectionsDetected.find(
      (s) => s.categoryName.toLowerCase() === catName.toLowerCase(),
    );
    if (existing) {
      currentSection = existing;
      return;
    }
    const sec = {
      row: rowNum,
      header: catName,
      categoryName: catName,
      playerCount: 0,
      colBMismatchCount: 0,
    };
    preview.sectionsDetected.push(sec);
    currentSection = sec;
  };

  for (let r = hdrRowIdx + 1; r < rawRows.length; r++) {
    const row = rawRows[r] ?? [];
    const colB = eventCol >= 0 ? normalizeWhitespace(row[eventCol]) : "";
    const colD = normalizeWhitespace(row[nameCol >= 0 ? nameCol : 3]);
    const rankRaw = rankCol >= 0 ? row[rankCol] : "";
    const rankTxt = normalizeWhitespace(rankRaw);

    // Section header detection: col D matches known category heading and col B / rank are empty
    if (hasSectionHeaders && !colB && colD && !rankTxt && SECTION_HEADER_PATTERN.test(colD)) {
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

    // For flat seeding sheets (no section headers), resolve category via row Event/Category col
    // or fallback chain (defaultCategory -> sheetName -> sourceFileName -> sole tournament cat -> Unspecified Category).
    let activeCategoryName: string = currentSection?.categoryName ?? "";
    let isFlatRow = false;
    if (!hasSectionHeaders || !currentSection) {
      const flatCatRaw = isFlatCategoryCol ? colB : "";
      activeCategoryName = flatCatRaw
        ? normalizeEventLabel(flatCatRaw, fallbackFlatCategory)
        : fallbackFlatCategory;
      isFlatRow = true;
      ensureSection(r + 1, activeCategoryName);
    }

    const rowWarnings: EligibilityWarning[] = [];

    if (
      !hasSectionHeaders &&
      !colB &&
      !options.defaultCategory &&
      !inferredSheetCat &&
      !inferredFileCat &&
      singleTournamentCat &&
      r === hdrRowIdx + 1
    ) {
      preview.warnings.push({
        code: "CATEGORY_INFERRED_FROM_TOURNAMENT",
        severity: "INFO",
        field: "category",
        message: `No category column found; matched against sole tournament category "${singleTournamentCat}".`,
      });
    } else if (
      !hasSectionHeaders &&
      activeCategoryName === "Unspecified Category" &&
      r === hdrRowIdx + 1
    ) {
      preview.warnings.push({
        code: "RANKING_CATEGORY_UNSPECIFIED",
        severity: "WARNING",
        field: "category",
        message: `No category column or fallback category specified; rows are shown as unmatched until you pick a Fallback Category in Step 2.`,
      });
    }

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
    const rank = rankCol >= 0 ? parseRankValue(rankRaw) : null;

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
