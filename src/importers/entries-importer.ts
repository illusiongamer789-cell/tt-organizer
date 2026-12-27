import * as XLSX from "xlsx";
import { DEFAULT_CLUB_ALIASES, findCategoryByName } from "../config/categories";
import type { EligibilityWarning } from "../db/schema";
import {
  cleanPhone,
  isValidExternalPlayerCode,
  normalizeEventLabel,
  normalizeWhitespace,
  parseDobToIso,
  parseFeeField,
  resolveClubAlias,
  splitAndClassifyTransactions,
  suggestClubAliasCandidates,
  type ParsedTransactionRef,
} from "./normalize";

export interface EntriesImportOptions {
  /** Reference date for future-DOB checks (ISO YYYY-MM-DD). Defaults to 2026-09-11 or today. */
  referenceDate?: string;
  clubAliases?: Record<string, string>;
  defaultCategory?: string;
  sheetName?: string;
  headerRowIndex?: number;
  columnMapping?: Record<string, number | null>;
}

export interface ImportedEntryPreview {
  sourceRow: number;
  entryCode: string;
  playerName: string;
  externalPlayerCode: string | null;
  dobIso: string | null;
  dobRaw: string;
  clubRaw: string;
  clubCanonical: string;
  clubIsIndependent: boolean;
  phone: string;
  email: string;
  categoryName: string;
  partnerRawName: string | null;
  partnerRawPhone: string | null;
  seed: number | null;
  feeInr: number;
  feeNote: string | null;
  totalPaymentInr: number;
  paidStatus: "PENDING" | "PARTIAL" | "VERIFIED" | "EXEMPT" | "IMPORTED" | "REFUNDED";
  entryStatus: "ACTIVE" | "PARTNER_ONLY" | "WITHDRAWN" | "QUARANTINED";
  transactions: ParsedTransactionRef[];
  warnings: EligibilityWarning[];
}

export interface EntriesImportPreview {
  layout: "MATRIX" | "FLAT";
  sheetName: string;
  rowsScanned: number;
  playerRowsCount: number;
  withdrawnPlayersCount: number;
  partnerOnlyCount: number;
  totalEntriesGenerated: number;
  activeEntriesCount: number;
  quarantinedEntriesCount: number;
  totalTransactionsSplit: number;
  multiLineTxRowsCount: number;
  categoryCounts: Record<string, number>;
  staleTotalMismatches: Array<{
    categoryName: string;
    sheetTotal: number;
    computedTotal: number;
  }>;
  sharedPhones: Array<{ phone: string; count: number; players: string[] }>;
  clubAliasSuggestions: Array<{
    raw: string;
    suggestedCanonical: string;
    reason: string;
  }>;
  warnings: EligibilityWarning[];
  entries: ImportedEntryPreview[];
}

interface MatrixEventCol {
  colIdx: number;
  header: string;
  categoryName: string;
  isOnlyRegistration: boolean;
  partnerNameColIdx?: number;
  partnerPhoneColIdx?: number;
}

function readSheetRows(input: Buffer | Uint8Array | string, sheetName?: string): {
  name: string;
  rows: unknown[][];
} {
  const wb =
    typeof input === "string"
      ? XLSX.readFile(input, { cellDates: false })
      : XLSX.read(input, { type: "buffer", cellDates: false });
  const chosen = sheetName && wb.SheetNames.includes(sheetName)
    ? sheetName
    : wb.SheetNames[0];
  if (!chosen) throw new Error("Workbook contains no sheets.");
  const sheet = wb.Sheets[chosen]!;
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: "",
  });
  return { name: chosen, rows };
}

function isMatrixLayout(headers: string[]): boolean {
  const joined = headers.join(" | ");
  const hasDesc = /events?\s+description/i.test(joined);
  const eventCols = headers.filter((h) =>
    /(singles|doubles|only registration)/i.test(h) && !/partner/i.test(h),
  );
  return hasDesc || eventCols.length >= 4;
}

function findHeaderCol(headers: string[], patterns: RegExp[]): number {
  return headers.findIndex((h) => patterns.some((p) => p.test(h)));
}

function isTruthyFlag(val: unknown): boolean {
  if (val === 1 || val === true) return true;
  const s = normalizeWhitespace(val).toLowerCase();
  return s === "1" || s === "yes" || s === "y" || s === "true" || s === "x";
}

function checkDobWarnings(
  dobIso: string | null,
  dobRaw: string,
  categoryName: string,
  referenceDate: string,
): EligibilityWarning[] {
  const warnings: EligibilityWarning[] = [];
  if (!dobIso) {
    if (dobRaw) {
      warnings.push({
        code: "DOB_UNPARSEABLE",
        severity: "WARNING",
        field: "dob",
        message: `Could not parse DOB "${dobRaw}".`,
      });
    }
    return warnings;
  }

  if (dobIso > referenceDate) {
    warnings.push({
      code: "DOB_IN_FUTURE",
      severity: "WARNING",
      field: "dob",
      message: `DOB ${dobIso} is after reference date ${referenceDate}.`,
    });
  } else {
    const refYear = Number(referenceDate.slice(0, 4));
    const dobYear = Number(dobIso.slice(0, 4));
    if (refYear - dobYear < 4) {
      warnings.push({
        code: "DOB_IMPLAUSIBLY_YOUNG",
        severity: "WARNING",
        field: "dob",
        message: `DOB ${dobIso} implies age under 4 on ${referenceDate}; likely a typo (e.g., wrong birth year).`,
      });
    }
  }

  const cat = findCategoryByName(categoryName);
  if (cat) {
    if (cat.minDob && dobIso < cat.minDob) {
      warnings.push({
        code: "DOB_OVER_AGE",
        severity: "WARNING",
        field: "dob",
        message: `DOB ${dobIso} is before minimum cutoff ${cat.minDob} for ${cat.name}.`,
      });
    }
    if (cat.maxDob && dobIso > cat.maxDob) {
      warnings.push({
        code: "DOB_UNDER_AGE_VETERAN",
        severity: "WARNING",
        field: "dob",
        message: `DOB ${dobIso} is after veteran cutoff ${cat.maxDob} for ${cat.name}.`,
      });
    }
  }
  return warnings;
}

export function previewEntriesImport(
  input: Buffer | Uint8Array | string,
  options: EntriesImportOptions = {},
): EntriesImportPreview {
  const { name: sheetName, rows } = readSheetRows(input, options.sheetName);
  if (rows.length < 2) {
    throw new Error("Entries file has fewer than 2 rows.");
  }

  const refDate = options.referenceDate ?? new Date().toISOString().slice(0, 10);
  const aliases = options.clubAliases ?? DEFAULT_CLUB_ALIASES;
  const hdrIdx =
    typeof options.headerRowIndex === "number" && options.headerRowIndex >= 0
      ? options.headerRowIndex
      : 0;
  const headers = (rows[hdrIdx] ?? []).map((h) => normalizeWhitespace(h));
  const matrixMode = !options.columnMapping && isMatrixLayout(headers);

  const preview: EntriesImportPreview = {
    layout: matrixMode ? "MATRIX" : "FLAT",
    sheetName,
    rowsScanned: rows.length,
    playerRowsCount: 0,
    withdrawnPlayersCount: 0,
    partnerOnlyCount: 0,
    totalEntriesGenerated: 0,
    activeEntriesCount: 0,
    quarantinedEntriesCount: 0,
    totalTransactionsSplit: 0,
    multiLineTxRowsCount: 0,
    categoryCounts: {},
    staleTotalMismatches: [],
    sharedPhones: [],
    clubAliasSuggestions: [],
    warnings: [],
    entries: [],
  };

  if (matrixMode) {
    parseMatrixEntries(rows, headers, refDate, aliases, preview);
  } else {
    parseFlatEntries(
      rows,
      headers,
      refDate,
      aliases,
      options.defaultCategory ?? "",
      preview,
      hdrIdx,
      options.columnMapping,
    );
  }

  // Detect shared phones (coach/academy numbers — warn, never merge!)
  const phonePlayers = new Map<string, Set<string>>();
  for (const e of preview.entries) {
    if (!e.phone) continue;
    if (!phonePlayers.has(e.phone)) phonePlayers.set(e.phone, new Set());
    phonePlayers.get(e.phone)!.add(e.playerName);
  }
  for (const [phone, playerSet] of phonePlayers.entries()) {
    if (playerSet.size > 1) {
      preview.sharedPhones.push({
        phone,
        count: playerSet.size,
        players: [...playerSet].sort(),
      });
    }
  }
  preview.sharedPhones.sort((a, b) => b.count - a.count);

  // Suggest club aliases
  preview.clubAliasSuggestions = suggestClubAliasCandidates(
    preview.entries.map((e) => e.clubRaw),
  );

  // Final counts
  preview.totalEntriesGenerated = preview.entries.length;
  preview.activeEntriesCount = preview.entries.filter(
    (e) => e.entryStatus === "ACTIVE",
  ).length;
  preview.quarantinedEntriesCount = preview.entries.filter(
    (e) => e.entryStatus === "QUARANTINED",
  ).length;

  return preview;
}

function parseMatrixEntries(
  rows: unknown[][],
  headers: string[],
  refDate: string,
  aliases: Record<string, string>,
  preview: EntriesImportPreview,
): void {
  const srCol = findHeaderCol(headers, [/^sr\.?\s*no/i]);
  const nameCol = findHeaderCol(headers, [/^player\s*name$/i, /^full\s*name$/i]);
  const dobCol = findHeaderCol(headers, [/^dob$/i, /date\s*of\s*birth/i]);
  const clubCol = findHeaderCol(headers, [/school/i, /institute/i, /club/i, /academy/i]);
  const phoneCol = findHeaderCol(headers, [/contact\s*number/i, /phone/i, /whatsapp/i, /mobile/i]);
  const emailCol = findHeaderCol(headers, [/email/i]);
  const feeCol = findHeaderCol(headers, [/^registration\s*fee$/i, /^fee$/i]);
  const txCol = findHeaderCol(headers, [/transaction\s*id/i, /utr/i]);
  const totalPayCol = findHeaderCol(headers, [/total\s*payment/i]);
  const playerIdCol = findHeaderCol(headers, [/^player\s*id$/i]);

  // Identify event flag columns BEFORE any sidecar summary block (stop at blank or "Column1")
  const eventCols: MatrixEventCol[] = [];
  for (let c = 0; c < headers.length; c++) {
    const h = headers[c]!;
    if (!h) continue;
    if (/^column\d+$/i.test(h) || /^rounds$/i.test(h)) break;
    if (/^only\s*registration/i.test(h)) {
      eventCols.push({
        colIdx: c,
        header: h,
        categoryName: "Partner Only Registration",
        isOnlyRegistration: true,
      });
      continue;
    }
    if (/partner/i.test(h)) continue;
    if (/(singles|doubles)/i.test(h) && !/description/i.test(h)) {
      const catName = normalizeEventLabel(h);
      const colMeta: MatrixEventCol = {
        colIdx: c,
        header: h,
        categoryName: catName,
        isOnlyRegistration: false,
      };
      // Attach inline doubles partner columns if immediately following
      if (/doubles/i.test(catName)) {
        const next1 = headers[c + 1] ?? "";
        const next2 = headers[c + 2] ?? "";
        if (/partner$/i.test(next1)) colMeta.partnerNameColIdx = c + 1;
        if (/partner\s*contact/i.test(next2)) colMeta.partnerPhoneColIdx = c + 2;
      }
      eventCols.push(colMeta);
    }
  }

  // Capture optional TOTAL row at index 1 (never trust it — audit against actual sums!)
  const totalRow = rows[1] ?? [];
  const hasTotalRow = normalizeWhitespace(totalRow[srCol >= 0 ? srCol : 0]).toUpperCase() === "TOTAL";
  const sheetTotals = new Map<string, number>();
  if (hasTotalRow) {
    for (const ec of eventCols) {
      if (ec.isOnlyRegistration) continue;
      const n = Number(totalRow[ec.colIdx]);
      if (Number.isFinite(n)) {
        sheetTotals.set(ec.categoryName, n);
      }
    }
  }

  let inRemovedSection = false;
  let entrySeq = 1;
  const computedTotals = new Map<string, number>();

  for (let r = hasTotalRow ? 2 : 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const srRaw = normalizeWhitespace(row[srCol >= 0 ? srCol : 0]);
    if (/^removed$/i.test(srRaw)) {
      inRemovedSection = true;
      preview.warnings.push({
        code: "REMOVED_SECTION_DETECTED",
        severity: "INFO",
        message: `Row ${r + 1} marks start of "Removed" section; subsequent rows will be tagged WITHDRAWN.`,
      });
      continue;
    }

    const playerName = normalizeWhitespace(row[nameCol >= 0 ? nameCol : 1]);
    if (!playerName) continue;

    preview.playerRowsCount++;
    if (inRemovedSection) preview.withdrawnPlayersCount++;

    const dobRaw = dobCol >= 0 ? normalizeWhitespace(row[dobCol]) : "";
    const dobIso = dobCol >= 0 ? parseDobToIso(row[dobCol]) : null;
    const clubRaw = clubCol >= 0 ? normalizeWhitespace(row[clubCol]) : "";
    const clubInfo = resolveClubAlias(clubRaw, aliases);
    const phone = phoneCol >= 0 ? cleanPhone(row[phoneCol]) : "";
    const email = emailCol >= 0 ? normalizeWhitespace(row[emailCol]) : "";
    const { feeInr, feeNote } = feeCol >= 0 ? parseFeeField(row[feeCol]) : { feeInr: 0, feeNote: null };
    const totalPaymentInr = totalPayCol >= 0 ? Math.max(0, Math.round(Number(row[totalPayCol]) || 0)) : 0;

    const rawTxCell = txCol >= 0 ? String(row[txCol] ?? "") : "";
    const transactions = splitAndClassifyTransactions(rawTxCell);
    if (transactions.length > 1) preview.multiLineTxRowsCount++;
    preview.totalTransactionsSplit += transactions.length;

    const rawPid = playerIdCol >= 0 ? normalizeWhitespace(row[playerIdCol]) : "";
    const externalPlayerCode = rawPid && isValidExternalPlayerCode(rawPid) ? rawPid : null;

    const rowBaseWarnings: EligibilityWarning[] = [];
    if (rawPid && !externalPlayerCode) {
      rowBaseWarnings.push({
        code: "INVALID_PLAYER_ID_FORMAT",
        severity: "WARNING",
        field: "externalPlayerCode",
        message: `Row ${r + 1} (${playerName}): Player ID "${rawPid}" looks like a club name or non-standard code; kept null.`,
      });
    }
    if (transactions.length === 0 && totalPaymentInr > 0) {
      rowBaseWarnings.push({
        code: "MISSING_TX_REFERENCE",
        severity: "WARNING",
        field: "transactions",
        message: `Row ${r + 1} (${playerName}): Total payment ₹${totalPaymentInr} recorded without Transaction ID.`,
      });
    }

    const paidStatus: ImportedEntryPreview["paidStatus"] =
      feeNote && /exempt/i.test(feeNote) && totalPaymentInr === 0
        ? "EXEMPT"
        : transactions.length > 0 || totalPaymentInr > 0
          ? "PENDING"
          : "IMPORTED";

    const markedEvents = eventCols.filter((ec) => isTruthyFlag(row[ec.colIdx]));
    const hasOnlyRegFlag = markedEvents.some((ec) => ec.isOnlyRegistration);
    const activeEventCols = markedEvents.filter((ec) => !ec.isOnlyRegistration);

    if (hasOnlyRegFlag) {
      preview.partnerOnlyCount++;
    }

    if (hasOnlyRegFlag && activeEventCols.length === 0) {
      preview.entries.push({
        sourceRow: r + 1,
        entryCode: `E-${String(entrySeq++).padStart(3, "0")}`,
        playerName,
        externalPlayerCode,
        dobIso,
        dobRaw,
        clubRaw,
        clubCanonical: clubInfo.canonical,
        clubIsIndependent: clubInfo.isIndependent,
        phone,
        email,
        categoryName: "Partner Only Registration",
        partnerRawName: null,
        partnerRawPhone: null,
        seed: null,
        feeInr,
        feeNote,
        totalPaymentInr,
        paidStatus,
        entryStatus: inRemovedSection ? "WITHDRAWN" : "PARTNER_ONLY",
        transactions,
        warnings: [...rowBaseWarnings],
      });
      continue;
    }

    if (hasOnlyRegFlag && activeEventCols.length > 0) {
      rowBaseWarnings.push({
        code: "PARTNER_ONLY_FLAG_WITH_EVENT",
        severity: "WARNING",
        field: "entryStatus",
        message: `Row ${r + 1} (${playerName}): marked "Only Registration (doubles partner only)" but also entered ${activeEventCols.map((c) => c.categoryName).join(", ")}.`,
      });
    }

    for (const ec of activeEventCols) {
      const dobWarnings = checkDobWarnings(dobIso, dobRaw, ec.categoryName, refDate);
      const warnings = [...rowBaseWarnings, ...dobWarnings];
      const partnerRawName =
        ec.partnerNameColIdx !== undefined
          ? normalizeWhitespace(row[ec.partnerNameColIdx]) || null
          : null;
      const partnerRawPhone =
        ec.partnerPhoneColIdx !== undefined
          ? cleanPhone(row[ec.partnerPhoneColIdx]) || null
          : null;

      computedTotals.set(
        ec.categoryName,
        (computedTotals.get(ec.categoryName) ?? 0) + 1,
      );
      preview.categoryCounts[ec.categoryName] =
        (preview.categoryCounts[ec.categoryName] ?? 0) + 1;

      const entryStatus: ImportedEntryPreview["entryStatus"] = inRemovedSection
        ? "WITHDRAWN"
        : "ACTIVE";

      preview.entries.push({
        sourceRow: r + 1,
        entryCode: `E-${String(entrySeq++).padStart(3, "0")}`,
        playerName,
        externalPlayerCode,
        dobIso,
        dobRaw,
        clubRaw,
        clubCanonical: clubInfo.canonical,
        clubIsIndependent: clubInfo.isIndependent,
        phone,
        email,
        categoryName: ec.categoryName,
        partnerRawName,
        partnerRawPhone,
        seed: null,
        feeInr,
        feeNote,
        totalPaymentInr,
        paidStatus,
        entryStatus,
        transactions,
        warnings,
      });
    }
  }

  // Flag every stale TOTAL row discrepancy
  for (const [categoryName, sheetTotal] of sheetTotals.entries()) {
    const computedTotal = computedTotals.get(categoryName) ?? 0;
    if (sheetTotal !== computedTotal) {
      preview.staleTotalMismatches.push({
        categoryName,
        sheetTotal,
        computedTotal,
      });
      preview.warnings.push({
        code: "STALE_SHEET_TOTAL",
        severity: "WARNING",
        message: `${categoryName}: sheet TOTAL says ${sheetTotal}, but actual unpivoted rows count ${computedTotal}.`,
      });
    }
  }
}

function parseFlatEntries(
  rows: unknown[][],
  headers: string[],
  refDate: string,
  aliases: Record<string, string>,
  defaultCategory: string,
  preview: EntriesImportPreview,
  hdrIdx = 0,
  columnMapping?: Record<string, number | null>,
): void {
  const resolveCol = (key: string, patterns: RegExp[]): number => {
    const ov = columnMapping?.[key];
    if (typeof ov === "number" && ov >= 0) return ov;
    if (ov === null) return -1;
    return findHeaderCol(headers, patterns);
  };

  const idCol = resolveCol("entryId", [/entry\s*id/i, /player\s*id/i, /ttfi\s*id/i, /state\s*id/i, /^sr\.?\s*no/i]);
  const nameCol = resolveCol("playerName", [/player\s*name/i, /full\s*name/i, /\bathlete\b/i, /\bcompetitor\b/i, /\bparticipant\b/i, /^name$/i]);
  const catCol = resolveCol("category", [/\bevent\b/i, /\bcategory\b/i, /age\s*group/i, /\bdivision\b/i]);
  const clubCol = resolveCol("club", [/\bclub\b/i, /\bschool\b/i, /\bacademy\b/i, /\bunit\b/i, /\bdistrict\b/i, /\bstate\b/i, /association/i]);
  const seedCol = resolveCol("seed", [/^seed$/i, /seed\s*no/i, /final\s*rank/i, /\branking\b/i, /\brank\b/i]);
  const phoneCol = resolveCol("phone", [/\bphone\b/i, /whatsapp/i, /\bmobile\b/i, /\bcontact\b/i]);
  const emailCol = resolveCol("email", [/e-?mail/i]);
  const dobCol = resolveCol("dob", [/\bd\.?o\.?b\.?\b/i, /birth/i, /\by\.?o\.?b\.?\b/i, /year\s*of\s*birth/i]);
  const feeCol = resolveCol("fee", [/\bfee\b/i, /\bamount\b/i, /\btotal\b/i]);
  const paidCol = resolveCol("paidStatus", [/payment\s*status/i, /paid\s*status/i, /fee\s*status/i, /^paid$/i]);
  const txCol = resolveCol("utr", [/\butr\b/i, /transaction/i, /\btxn\b/i, /payment\s*ref/i, /receipt/i]);
  const statusCol = resolveCol("entryStatus", [/entry\s*status/i, /^status$/i, /\bremarks?\b/i]);

  let entrySeq = 1;
  for (let r = hdrIdx + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const playerName = normalizeWhitespace(row[nameCol >= 0 ? nameCol : 1]);
    if (!playerName) continue;

    preview.playerRowsCount++;
    const rawCatVal = catCol >= 0 ? normalizeWhitespace(row[catCol]) : "";
    const categoryName = normalizeEventLabel(
      rawCatVal || defaultCategory,
      defaultCategory,
    );
    const dobRaw = dobCol >= 0 ? normalizeWhitespace(row[dobCol]) : "";
    const dobIso = dobCol >= 0 ? parseDobToIso(row[dobCol]) : null;
    const clubRaw = clubCol >= 0 ? normalizeWhitespace(row[clubCol]) : "";
    const clubInfo = resolveClubAlias(clubRaw, aliases);
    const phone = phoneCol >= 0 ? cleanPhone(row[phoneCol]) : "";
    const email = emailCol >= 0 ? normalizeWhitespace(row[emailCol]) : "";
    const { feeInr, feeNote } = feeCol >= 0 ? parseFeeField(row[feeCol]) : { feeInr: 0, feeNote: null };
    const transactions = txCol >= 0 ? splitAndClassifyTransactions(row[txCol]) : [];
    if (transactions.length > 1) preview.multiLineTxRowsCount++;
    preview.totalTransactionsSplit += transactions.length;

    const rawSeed = seedCol >= 0 ? parseInt(String(row[seedCol] ?? ""), 10) : NaN;
    const seed = Number.isFinite(rawSeed) && rawSeed >= 1 ? rawSeed : null;
    const rawId = idCol >= 0 ? normalizeWhitespace(row[idCol]) : "";
    const paidTxt = paidCol >= 0 ? normalizeWhitespace(row[paidCol]).toUpperCase() : "";
    const paidStatus: ImportedEntryPreview["paidStatus"] = paidTxt.includes("VERIF") || paidTxt === "PAID" || paidTxt === "YES"
      ? "VERIFIED"
      : paidTxt.includes("EXEMPT") || paidTxt.includes("FREE")
        ? "EXEMPT"
        : paidTxt.includes("REFUND")
          ? "REFUNDED"
          : paidTxt.includes("PART")
            ? "PARTIAL"
            : transactions.length > 0 || paidTxt.includes("PEND")
              ? "PENDING"
              : "IMPORTED";

    const statusTxt = statusCol >= 0 ? normalizeWhitespace(row[statusCol]).toUpperCase() : "";
    let entryStatus: ImportedEntryPreview["entryStatus"] = statusTxt.includes("WITHDR")
      ? "WITHDRAWN"
      : statusTxt.includes("PARTNER")
        ? "PARTNER_ONLY"
        : "ACTIVE";

    const warnings = checkDobWarnings(dobIso, dobRaw, categoryName, refDate);
    if (!categoryName || categoryName === "Uncategorized") {
      entryStatus = "QUARANTINED";
      preview.quarantinedEntriesCount++;
      warnings.push({
        code: "MISSING_CATEGORY",
        severity: "ERROR",
        field: "category",
        message: "Missing Category / Event — map a Category column or choose a fallback category.",
      });
    }
    if (!phone) {
      warnings.push({
        code: "MISSING_PHONE",
        severity: "WARNING",
        field: "phone",
        message: "Missing phone/WhatsApp contact number.",
      });
    }
    if (clubRaw && clubInfo.canonical.toLowerCase() !== clubRaw.toLowerCase()) {
      warnings.push({
        code: "CLUB_ALIAS_NORMALIZED",
        severity: "INFO",
        field: "club",
        message: `Club "${clubRaw}" normalized to "${clubInfo.canonical}".`,
      });
    }

    if (entryStatus === "WITHDRAWN") preview.withdrawnPlayersCount++;
    if (entryStatus === "PARTNER_ONLY") preview.partnerOnlyCount++;

    preview.categoryCounts[categoryName] =
      (preview.categoryCounts[categoryName] ?? 0) + 1;

    preview.entries.push({
      sourceRow: r + 1,
      entryCode: /^E-\d+$/i.test(rawId) ? rawId.toUpperCase() : `E-${String(entrySeq++).padStart(3, "0")}`,
      playerName,
      externalPlayerCode: rawId && isValidExternalPlayerCode(rawId) ? rawId : null,
      dobIso,
      dobRaw,
      clubRaw,
      clubCanonical: clubInfo.canonical,
      clubIsIndependent: clubInfo.isIndependent,
      phone,
      email,
      categoryName,
      partnerRawName: null,
      partnerRawPhone: null,
      seed,
      feeInr,
      feeNote,
      totalPaymentInr: feeInr,
      paidStatus,
      entryStatus,
      transactions,
      warnings,
    });
  }
}
