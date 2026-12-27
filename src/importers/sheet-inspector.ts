import * as XLSX from "xlsx";
import { normalizeName, normalizeWhitespace } from "./normalize";
import {
  IMPORT_FIELD_DEFS,
  normalizeHeaderForMatch,
  type ColumnMapping,
  type IntakeKind,
} from "./import-fields";
import type {
  EntriesImportPreview,
  ImportedEntryPreview,
} from "./entries-importer";
import type { RankingImportPreview } from "./ranking-importer";
import type { TeamRostersImportPreview } from "./team-rosters-importer";

export {
  IMPORT_FIELD_DEFS,
  buildErrorRowsCsv,
  normalizeHeaderForMatch,
  type ColumnMapping,
  type DiagnosticExportRow,
  type FieldDef,
  type IntakeKind,
} from "./import-fields";

export function autoMapHeaders(
  headers: string[],
  kind: IntakeKind,
): { mapping: ColumnMapping; matchedCount: number } {
  const defs = IMPORT_FIELD_DEFS[kind];
  const mapping: ColumnMapping = {};
  const usedCols = new Set<number>();
  const normHeaders = headers.map((h) => normalizeHeaderForMatch(h));
  let matchedCount = 0;

  for (const def of defs) {
    let found: number | null = null;
    for (const pattern of def.aliases) {
      const idx = normHeaders.findIndex(
        (h, i) => !usedCols.has(i) && h.length > 0 && pattern.test(h),
      );
      if (idx >= 0) {
        found = idx;
        break;
      }
    }
    mapping[def.key] = found;
    if (found !== null) {
      usedCols.add(found);
      matchedCount++;
    }
  }
  return { mapping, matchedCount };
}

export interface SheetInspection {
  name: string;
  rowCount: number;
  columnCount: number;
  headerRowIndex: number;
  headers: string[];
  sampleRows: string[][];
  detectedLayout: "MATRIX" | "FLAT" | "RANKING_SECTIONS" | "TEAM_ROSTERS";
  suggestedKind: IntakeKind;
  suggestedMapping: Record<IntakeKind, ColumnMapping>;
  scoreByKind: Record<IntakeKind, number>;
}

function detectHeaderRowIndex(rows: unknown[][], kindHint?: IntakeKind): number {
  let bestIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(12, rows.length);

  for (let i = 0; i < maxScan; i++) {
    const cells = (rows[i] ?? []).map((c) => normalizeHeaderForMatch(normalizeWhitespace(c)));
    const nonEmpty = cells.filter(Boolean);
    if (nonEmpty.length < 2) continue;

    const joined = nonEmpty.join(" ");
    let score = nonEmpty.length * 0.5;
    if (/\b(players?\s*name|full\s*name|athlete|competitor|participant|name|player)\b/i.test(joined)) score += 6;
    if (/\b(event|category|age\s*group|singles|doubles)\b/i.test(joined)) score += 5;
    if (/\b(ranking|rank|seed|seeding|pos|position)\b/i.test(joined)) score += 4;
    if (/\b(club|academy|district|state|unit|school)\b/i.test(joined)) score += 3;
    if (/\b(phone|mobile|whatsapp|dob|birth|fee|utr)\b/i.test(joined)) score += 3;
    if (
      kindHint === "ranking" &&
      /\b(players?\s*name|full\s*name|athlete|name|player)\b/i.test(joined) &&
      /\b(ranking|rank|seed|seeding|pos|position)\b/i.test(joined)
    ) {
      score += 8;
    }
    if (kindHint === "team_rosters" && /team/i.test(joined) && /player\s*1/i.test(joined)) {
      score += 10;
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function detectLayout(
  sheetName: string,
  headers: string[],
  rows: unknown[][],
  headerRowIndex: number,
): { layout: SheetInspection["detectedLayout"]; kind: IntakeKind } {
  const joinedHdr = headers.map((h) => normalizeHeaderForMatch(h)).join(" | ");
  const hasDesc = /events?\s+description/i.test(joinedHdr);
  const eventCols = headers.filter(
    (h) => /(singles|doubles|only registration)/i.test(h) && !/partner/i.test(h),
  );
  if (hasDesc || eventCols.length >= 4) {
    return { layout: "MATRIX", kind: "entries" };
  }
  if (/team\s*name|team\s*id/i.test(joinedHdr) && /player\s*1/i.test(joinedHdr)) {
    return { layout: "TEAM_ROSTERS", kind: "team_rosters" };
  }
  if (
    /final\s*rank/i.test(joinedHdr) ||
    (/(rank|seed|seeding)/i.test(sheetName) && /\b(players?\s*name|full\s*name|athlete|name|player)\b/i.test(joinedHdr))
  ) {
    const sample = rows.slice(headerRowIndex + 1, headerRowIndex + 15);
    const hasSectionHeader = sample.some((r) =>
      r.some((c) => /^(men'?s|women'?s|jr\.?|sub\s*jr\.?|cadet|hopes)/i.test(normalizeWhitespace(c))),
    );
    return {
      layout: hasSectionHeader ? "RANKING_SECTIONS" : "FLAT",
      kind: "ranking",
    };
  }
  if (/roster|team/i.test(sheetName)) {
    return { layout: "TEAM_ROSTERS", kind: "team_rosters" };
  }
  if (/rank|seed/i.test(sheetName)) {
    return { layout: "FLAT", kind: "ranking" };
  }
  return { layout: "FLAT", kind: "entries" };
}

export function inspectWorkbookSheets(
  input: Buffer | Uint8Array | string,
  kindHint?: IntakeKind,
): {
  sheets: SheetInspection[];
  recommendedSheet: string;
} {
  const wb =
    typeof input === "string"
      ? XLSX.readFile(input, { cellDates: false })
      : XLSX.read(input, { type: "buffer", cellDates: false });

  if (wb.SheetNames.length === 0) {
    throw new Error("Workbook contains no worksheet tabs.");
  }

  const sheets: SheetInspection[] = wb.SheetNames.map((name) => {
    const sheet = wb.Sheets[name]!;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: true,
      defval: "",
    });
    const headerRowIndex = detectHeaderRowIndex(rows, kindHint);
    const headers = (rows[headerRowIndex] ?? []).map((c) => normalizeWhitespace(c));
    const sampleRows = rows
      .slice(headerRowIndex + 1, headerRowIndex + 4)
      .map((r) => headers.map((_, idx) => normalizeWhitespace(r[idx])));

    const { layout, kind } = detectLayout(name, headers, rows, headerRowIndex);
    const entriesMap = autoMapHeaders(headers, "entries");
    const rankingMap = autoMapHeaders(headers, "ranking");
    const teamMap = autoMapHeaders(headers, "team_rosters");

    const nameBonus = (k: IntakeKind) => {
      if (k === "entries" && /entr|reg|player|participant|form/i.test(name)) return 4;
      if (k === "ranking" && /rank|seed|point/i.test(name)) return 4;
      if (k === "team_rosters" && /team|roster|squad/i.test(name)) return 4;
      return 0;
    };

    const scoreByKind: Record<IntakeKind, number> = {
      entries:
        entriesMap.matchedCount +
        (layout === "MATRIX" ? 10 : 0) +
        (kind === "entries" ? 3 : 0) +
        nameBonus("entries"),
      ranking:
        rankingMap.matchedCount +
        (layout === "RANKING_SECTIONS" ? 10 : 0) +
        (kind === "ranking" ? 3 : 0) +
        nameBonus("ranking"),
      team_rosters:
        teamMap.matchedCount +
        (layout === "TEAM_ROSTERS" ? 10 : 0) +
        (kind === "team_rosters" ? 3 : 0) +
        nameBonus("team_rosters"),
    };

    return {
      name,
      rowCount: rows.length,
      columnCount: headers.length,
      headerRowIndex,
      headers,
      sampleRows,
      detectedLayout: layout,
      suggestedKind: kind,
      suggestedMapping: {
        entries: entriesMap.mapping,
        ranking: rankingMap.mapping,
        team_rosters: teamMap.mapping,
      },
      scoreByKind,
    };
  });

  const targetKind: IntakeKind = kindHint ?? sheets[0]!.suggestedKind;
  const sorted = [...sheets].sort(
    (a, b) => b.scoreByKind[targetKind] - a.scoreByKind[targetKind],
  );
  const recommendedSheet = sorted[0]?.name ?? sheets[0]!.name;

  return { sheets, recommendedSheet };
}

export interface ExistingEntrySnapshot {
  entryCode: string;
  playerName: string;
  categoryName: string;
  clubCanonical: string;
  seed: number | null;
}

export interface RowDiffDetail {
  sourceRow: number;
  name: string;
  category: string;
  club: string;
  action: "NEW" | "UPDATE" | "SKIP" | "UNMATCHED" | "ERROR";
  previousSeed?: number | null;
  nextSeed?: number | null;
  reason?: string;
}

export interface MergeDiffSummary {
  kind: IntakeKind;
  totalRows: number;
  newCount: number;
  updatedCount: number;
  skippedCount: number;
  duplicatesCount: number;
  warningCount: number;
  blockingErrorCount: number;
  existingEntriesPreserved: number;
  unmatchedCount: number;
  seedPreservedCount: number;
  rowDiffs: RowDiffDetail[];
}

export function computeMergeDiff(
  kind: IntakeKind,
  preview: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview,
  existingEntries: ExistingEntrySnapshot[],
): MergeDiffSummary {
  const existingByCode = new Map(existingEntries.map((e) => [e.entryCode, e]));
  const existingByNameCat = new Map(
    existingEntries.map((e) => [
      `${normalizeName(e.playerName)}|${e.categoryName.toLowerCase()}`,
      e,
    ]),
  );

  if (kind === "entries") {
    const p = preview as EntriesImportPreview;
    const seenKeys = new Set<string>();
    let newCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let duplicatesCount = 0;
    let warningCount = 0;
    let blockingErrorCount = 0;
    const rowDiffs: RowDiffDetail[] = [];

    for (const e of p.entries) {
      const hasBlocking =
        e.entryStatus === "QUARANTINED" ||
        !e.playerName.trim() ||
        e.warnings.some((w) => w.severity === "ERROR");
      const hasWarn =
        e.warnings.length > 0 ||
        e.entryStatus === "WITHDRAWN" ||
        e.entryStatus === "PARTNER_ONLY";

      if (hasBlocking) blockingErrorCount++;
      if (hasWarn) warningCount++;

      const dedupeKey = `${normalizeName(e.playerName)}|${e.categoryName.toLowerCase()}`;
      const isDuplicateInFile = seenKeys.has(dedupeKey);
      seenKeys.add(dedupeKey);
      if (isDuplicateInFile) duplicatesCount++;

      const match = existingByCode.get(e.entryCode) ?? existingByNameCat.get(dedupeKey);
      let action: RowDiffDetail["action"];
      let reason = "";
      if (hasBlocking) {
        action = "ERROR";
        reason = e.warnings.map((w) => w.message).join("; ") || "Blocking validation error";
        skippedCount++;
      } else if (match) {
        action = "UPDATE";
        updatedCount++;
        reason =
          e.seed === null && match.seed !== null
            ? `Updates entry (preserves existing Seed #${match.seed})`
            : `Matches existing entry ${match.entryCode}`;
      } else {
        action = "NEW";
        newCount++;
        reason = isDuplicateInFile ? "Duplicate row within file" : "New entry";
      }

      rowDiffs.push({
        sourceRow: e.sourceRow,
        name: e.playerName,
        category: e.categoryName,
        club: e.clubCanonical || e.clubRaw || "—",
        action,
        previousSeed: match?.seed ?? null,
        nextSeed: e.seed ?? match?.seed ?? null,
        reason,
      });
    }

    return {
      kind,
      totalRows: p.entries.length,
      newCount,
      updatedCount,
      skippedCount,
      duplicatesCount,
      warningCount,
      blockingErrorCount,
      existingEntriesPreserved: existingEntries.length,
      unmatchedCount: 0,
      seedPreservedCount: p.entries.filter((e) => {
        const match =
          existingByCode.get(e.entryCode) ??
          existingByNameCat.get(
            `${normalizeName(e.playerName)}|${e.categoryName.toLowerCase()}`,
          );
        return match && match.seed !== null && e.seed === null;
      }).length,
      rowDiffs,
    };
  }

  if (kind === "ranking") {
    const p = preview as RankingImportPreview;
    let updatedCount = 0;
    let skippedCount = 0;
    let unmatchedCount = 0;
    let warningCount = 0;
    let seedPreservedCount = 0;
    const rowDiffs: RowDiffDetail[] = [];

    for (const r of p.rows) {
      if (r.warnings.length > 0 || r.colBMismatch || r.isTiedRank) warningCount++;

      const isMatched =
        (r.matchStatus === "EXACT" || r.matchStatus === "FUZZY") && r.matchedEntry?.id;
      const existing = isMatched ? existingByCode.get(r.matchedEntry!.id!) : undefined;

      if (!isMatched) {
        unmatchedCount++;
        skippedCount++;
        rowDiffs.push({
          sourceRow: r.sourceRow,
          name: r.playerName,
          category: r.categoryName,
          club: "—",
          action: "UNMATCHED",
          previousSeed: null,
          nextSeed: r.rank,
          reason: "No matching active entry (skip or create placeholder)",
        });
      } else if (r.rank === null) {
        skippedCount++;
        if (existing?.seed !== null && existing?.seed !== undefined) seedPreservedCount++;
        rowDiffs.push({
          sourceRow: r.sourceRow,
          name: r.playerName,
          category: r.categoryName,
          club: r.matchedEntry?.clubCanonical ?? "—",
          action: "SKIP",
          previousSeed: existing?.seed ?? null,
          nextSeed: existing?.seed ?? null,
          reason: "Rank is empty — preserving existing seed",
        });
      } else {
        updatedCount++;
        rowDiffs.push({
          sourceRow: r.sourceRow,
          name: r.playerName,
          category: r.categoryName,
          club: r.matchedEntry?.clubCanonical ?? "—",
          action: "UPDATE",
          previousSeed: existing?.seed ?? null,
          nextSeed: r.rank,
          reason:
            r.matchStatus === "FUZZY"
              ? `Fuzzy match (${Math.round(r.matchConfidence * 100)}%) → Seed #${r.rank}`
              : `Exact match → Seed #${r.rank}`,
        });
      }
    }

    return {
      kind,
      totalRows: p.rows.length,
      newCount: 0,
      updatedCount,
      skippedCount,
      duplicatesCount: p.tiedRowsCount,
      warningCount,
      blockingErrorCount: 0,
      existingEntriesPreserved: existingEntries.length,
      unmatchedCount,
      seedPreservedCount,
      rowDiffs,
    };
  }

  // team_rosters
  const p = preview as TeamRostersImportPreview;
  let newCount = 0;
  let blockingErrorCount = 0;
  let warningCount = 0;
  const rowDiffs: RowDiffDetail[] = p.teams.map((tm) => {
    const isErr = tm.computedEligibilityStatus === "INVALID" || tm.eligibilityErrors.length > 0;
    if (isErr) blockingErrorCount++;
    if (tm.warnings.length > 0) warningCount++;
    if (!isErr) newCount++;
    return {
      sourceRow: tm.sourceRow,
      name: tm.teamName,
      category: tm.categoryName,
      club: tm.unitCanonical || tm.unitRaw || "—",
      action: isErr ? "ERROR" : "NEW",
      previousSeed: null,
      nextSeed: tm.seed,
      reason: isErr
        ? tm.eligibilityErrors.join("; ")
        : `${tm.players.length} players eligible`,
    };
  });

  return {
    kind,
    totalRows: p.teams.length,
    newCount,
    updatedCount: 0,
    skippedCount: blockingErrorCount,
    duplicatesCount: p.duplicateCrossTeamCount,
    warningCount,
    blockingErrorCount,
    existingEntriesPreserved: existingEntries.length,
    unmatchedCount: 0,
    seedPreservedCount: 0,
    rowDiffs,
  };
}

export function generateSampleTemplate(
  kind: IntakeKind,
  format: "xlsx" | "csv" = "xlsx",
): { buffer: Buffer; contentType: string; filename: string } {
  const wb = XLSX.utils.book_new();
  let rows: Record<string, string | number>[];
  let sheetName: string;

  if (kind === "entries") {
    sheetName = "Entries";
    rows = [
      {
        "Entry ID": "TTFI-2026-1001",
        "Player Name": "Aarav Patel",
        DOB: "2008-04-12",
        "Club / Academy / District": "City TT Academy",
        "Category / Event": "Men's Open Singles",
        Seed: "",
        "Phone / Mobile": "9876543210",
        Email: "aarav@example.com",
        "Fee / Amount": 500,
        "Payment Status": "VERIFIED",
        UTR: "412345678901",
        "Entry Status": "ACTIVE",
      },
      {
        "Entry ID": "TTFI-2026-1002",
        "Player Name": "Diya Shah",
        DOB: "2011-09-20",
        "Club / Academy / District": "District Sports Club",
        "Category / Event": "Under-15 Girls Singles",
        Seed: 1,
        "Phone / Mobile": "9876543211",
        Email: "diya@example.com",
        "Fee / Amount": 400,
        "Payment Status": "VERIFIED",
        UTR: "412345678902",
        "Entry Status": "ACTIVE",
      },
      {
        "Entry ID": "TTFI-2026-1003",
        "Player Name": "Rohan Mehta",
        DOB: "1999-01-15",
        "Club / Academy / District": "State TT Unit",
        "Category / Event": "Men's Open Singles",
        Seed: "",
        "Phone / Mobile": "9876543212",
        Email: "",
        "Fee / Amount": 500,
        "Payment Status": "PENDING",
        UTR: "412345678903",
        "Entry Status": "ACTIVE",
      },
    ];
  } else if (kind === "ranking") {
    sheetName = "Ranking";
    rows = [
      {
        "SR. NO": 1,
        Category: "Men's Open Singles",
        "Players Name": "Aarav Patel",
        DOB: "2008-04-12",
        "Club / District": "City TT Academy",
        "Total Points": 620,
        "Final Ranking": 1,
      },
      {
        "SR. NO": 2,
        Category: "Men's Open Singles",
        "Players Name": "Rohan Mehta",
        DOB: "1999-01-15",
        "Club / District": "State TT Unit",
        "Total Points": 540,
        "Final Ranking": 2,
      },
      {
        "SR. NO": 1,
        Category: "Under-15 Girls Singles",
        "Players Name": "Diya Shah",
        DOB: "2011-09-20",
        "Club / District": "District Sports Club",
        "Total Points": 480,
        "Final Ranking": 1,
      },
    ];
  } else {
    sheetName = "TeamRosters";
    rows = [
      {
        "Team ID": "TM-001",
        "Team Name": "State Blue A",
        Category: "Men's Team",
        "Unit/District/State": "State TT Association",
        Seed: 1,
        Captain: "Aarav Patel",
        Contact: "9876543210",
        "Paid Status": "VERIFIED",
        Fee: 2000,
        "Player 1 (ID/DOB)": "Aarav Patel (TTFI-2026-1001 / 2008-04-12 / M)",
        "Player 2 (ID/DOB)": "Rohan Mehta (TTFI-2026-1003 / 1999-01-15 / M)",
        "Player 3 (ID/DOB)": "Karan Joshi (TTFI-2026-1005 / 2002-07-08 / M)",
        "Player 4 (ID/DOB)": "Dev Desai (TTFI-2026-1006 / 2004-03-19 / M)",
        "Player 5 (ID/DOB)": "",
        "Reserve Flag": "P4",
        "Lineup Status": "VALID",
      },
    ];
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);

  if (format === "csv") {
    const csv = XLSX.utils.sheet_to_csv(ws);
    return {
      buffer: Buffer.from(csv, "utf8"),
      contentType: "text/csv; charset=utf-8",
      filename: `${kind}-sample-template.csv`,
    };
  }
  const out = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return {
    buffer: out,
    contentType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    filename: `${kind}-sample-template.xlsx`,
  };
}

/**
 * Helper to create a placeholder entry from an unmatched ranking row
 * when the director chooses "Create placeholder entries".
 */
export function buildPlaceholderEntryFromRanking(
  row: {
    sourceRow: number;
    playerName: string;
    categoryName: string;
    dobIso: string | null;
    rank: number | null;
  },
  seq: number,
  clubRaw = "",
): ImportedEntryPreview {
  return {
    sourceRow: row.sourceRow,
    entryCode: `PLH-${String(seq).padStart(3, "0")}`,
    playerName: row.playerName,
    externalPlayerCode: null,
    dobIso: row.dobIso,
    dobRaw: row.dobIso ?? "",
    clubRaw,
    clubCanonical: clubRaw || "Independent",
    clubIsIndependent: !clubRaw,
    phone: "",
    email: "",
    categoryName: row.categoryName,
    partnerRawName: null,
    partnerRawPhone: null,
    seed: row.rank,
    feeInr: 0,
    feeNote: "Placeholder created from ranking import",
    totalPaymentInr: 0,
    paidStatus: "PENDING",
    entryStatus: "ACTIVE",
    transactions: [],
    warnings: [
      {
        code: "RANKING_PLACEHOLDER",
        severity: "WARNING",
        message: "Placeholder entry created from unmatched ranking row — verify registration & fee.",
      },
    ],
  };
}
