"use client";

import React, { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Code2, XCircle } from "lucide-react";
import type {
  EntriesImportPreview,
  RankingImportPreview,
  TeamRostersImportPreview,
} from "@/importers";

export type PreviewRowStatus = "VALID" | "FLAGGED" | "ERROR";

interface NormalizedRow {
  key: string;
  sourceRow: number;
  name: string;
  category: string;
  club: string;
  extra: string;
  status: PreviewRowStatus;
  badgeText: string;
  note: string;
}

interface ImportPreviewTableProps {
  kind: "entries" | "ranking" | "team_rosters";
  data: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview;
  rawJson: string;
}

function normalizeRows(
  kind: "entries" | "ranking" | "team_rosters",
  data: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview,
): { rows: NormalizedRow[]; metaSummary: string } {
  if (kind === "entries") {
    const p = data as EntriesImportPreview;
    const rows: NormalizedRow[] = (p.entries ?? []).map((en, idx) => {
      const hasError = en.entryStatus === "QUARANTINED" || en.warnings.some((w) => w.severity === "ERROR");
      const hasWarning = en.warnings.length > 0 || en.entryStatus === "PARTNER_ONLY" || en.entryStatus === "WITHDRAWN";
      const status: PreviewRowStatus = hasError ? "ERROR" : hasWarning ? "FLAGGED" : "VALID";
      const note =
        en.warnings.map((w) => w.message).join("; ") ||
        (en.partnerRawName ? `Partner: ${en.partnerRawName}` : en.feeNote ?? "");
      return {
        key: `en-${en.entryCode}-${idx}`,
        sourceRow: en.sourceRow,
        name: en.playerName,
        category: en.categoryName,
        club: en.clubCanonical || en.clubRaw || "—",
        extra: en.seed ? `Seed #${en.seed}` : `₹${en.feeInr}`,
        status,
        badgeText: hasError
          ? en.entryStatus === "QUARANTINED"
            ? "Quarantined"
            : "Error"
          : hasWarning
            ? en.entryStatus === "ACTIVE"
              ? "Flagged"
              : en.entryStatus.replace(/_/g, " ")
            : "Valid",
        note,
      };
    });
    return {
      rows,
      metaSummary: `${p.layout} layout · ${p.playerRowsCount} players · ${p.totalTransactionsSplit} tx refs`,
    };
  }

  if (kind === "ranking") {
    const p = data as RankingImportPreview;
    const rows: NormalizedRow[] = (p.rows ?? []).map((r, idx) => {
      const isFlagged = r.matchStatus === "FUZZY" || r.matchStatus === "UNMATCHED" || r.colBMismatch || r.isTiedRank;
      const status: PreviewRowStatus = r.matchStatus === "UNMATCHED" ? "ERROR" : isFlagged ? "FLAGGED" : "VALID";
      const notes: string[] = [];
      if (r.matchStatus === "FUZZY") notes.push(`Fuzzy (${Math.round(r.matchConfidence * 100)}%)`);
      if (r.matchStatus === "UNMATCHED") notes.push("No matching entry");
      if (r.colBMismatch) notes.push(`Col B mismatch (${r.colBEventCode})`);
      if (r.isTiedRank) notes.push(`Tied rank (×${r.tieGroupSize})`);
      return {
        key: `rk-${r.sourceRow}-${idx}`,
        sourceRow: r.sourceRow,
        name: r.playerName,
        category: r.categoryName,
        club: r.matchedEntry?.clubCanonical ?? "—",
        extra: r.rank ? `#${r.rank} · ${r.totalPoints} pts` : `${r.totalPoints} pts`,
        status,
        badgeText: r.matchStatus === "EXACT" && !r.colBMismatch && !r.isTiedRank ? "Valid" : r.matchStatus === "UNMATCHED" ? "Unmatched" : "Flagged",
        note: notes.join(" · "),
      };
    });
    return {
      rows,
      metaSummary: `${p.sectionsDetected?.length ?? 0} sections · ${p.exactMatchesCount} exact · ${p.fuzzyMatchesCount} fuzzy`,
    };
  }

  const p = data as TeamRostersImportPreview;
  const rows: NormalizedRow[] = (p.teams ?? []).map((tm, idx) => {
    const isError = tm.computedEligibilityStatus === "INVALID" || tm.eligibilityErrors.length > 0;
    const isFlagged = !isError && tm.warnings.length > 0;
    const status: PreviewRowStatus = isError ? "ERROR" : isFlagged ? "FLAGGED" : "VALID";
    return {
      key: `tm-${tm.teamCode}-${idx}`,
      sourceRow: tm.sourceRow,
      name: tm.teamName,
      category: tm.categoryName,
      club: tm.unitCanonical || tm.unitRaw || "—",
      extra: `${tm.players.length} players`,
      status,
      badgeText: isError ? "Error" : isFlagged ? "Flagged" : "Valid",
      note: [...tm.eligibilityErrors, ...tm.warnings.map((w) => w.message)].join("; "),
    };
  });
  return {
    rows,
    metaSummary: `${p.teamsCount} teams · ${p.validTeamsCount} valid · ${p.invalidTeamsCount} invalid`,
  };
}

export function ImportPreviewTable({ kind, data, rawJson }: ImportPreviewTableProps) {
  const [filter, setFilter] = useState<"ALL" | PreviewRowStatus>("ALL");

  const { rows, metaSummary } = useMemo(() => normalizeRows(kind, data), [kind, data]);

  const counts = useMemo(() => {
    let valid = 0;
    let flagged = 0;
    let error = 0;
    for (const r of rows) {
      if (r.status === "VALID") valid++;
      else if (r.status === "FLAGGED") flagged++;
      else error++;
    }
    return { total: rows.length, valid, flagged, error };
  }, [rows]);

  const visibleRows = useMemo(
    () => (filter === "ALL" ? rows : rows.filter((r) => r.status === filter)),
    [rows, filter],
  );

  const badgeStyle: Record<PreviewRowStatus, string> = {
    VALID: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20",
    FLAGGED: "bg-amber-50 text-amber-700 ring-1 ring-amber-600/20",
    ERROR: "bg-rose-50 text-rose-700 ring-1 ring-rose-600/20",
  };

  return (
    <div className="mt-4 space-y-3">
      {/* Summary pills + filter */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
          <button
            type="button"
            onClick={() => setFilter("ALL")}
            className={`rounded-lg px-2.5 py-1 transition ${
              filter === "ALL"
                ? "bg-slate-900 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            All ({counts.total})
          </button>
          <button
            type="button"
            onClick={() => setFilter("VALID")}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition ${
              filter === "VALID"
                ? "bg-emerald-600 text-white"
                : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
            }`}
          >
            <CheckCircle2 className="h-3 w-3" /> Valid ({counts.valid})
          </button>
          <button
            type="button"
            onClick={() => setFilter("FLAGGED")}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition ${
              filter === "FLAGGED"
                ? "bg-amber-500 text-white"
                : "bg-amber-50 text-amber-700 hover:bg-amber-100"
            }`}
          >
            <AlertTriangle className="h-3 w-3" /> Flagged ({counts.flagged})
          </button>
          <button
            type="button"
            onClick={() => setFilter("ERROR")}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition ${
              filter === "ERROR"
                ? "bg-rose-600 text-white"
                : "bg-rose-50 text-rose-700 hover:bg-rose-100"
            }`}
          >
            <XCircle className="h-3 w-3" /> Error ({counts.error})
          </button>
        </div>
        <span className="text-[11px] text-slate-500">{metaSummary}</span>
      </div>

      {/* Preview Table */}
      <div className="max-h-64 overflow-auto rounded-xl border border-slate-200">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-2">#</th>
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Category</th>
              <th className="px-3 py-2">Club / Unit</th>
              <th className="px-3 py-2">Info</th>
              <th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {visibleRows.slice(0, 100).map((row) => (
              <tr key={row.key} className="hover:bg-slate-50/80">
                <td className="px-3 py-2 font-mono text-[11px] text-slate-400 tabular-nums">
                  {row.sourceRow}
                </td>
                <td className="px-3 py-2">
                  <div className="font-medium text-slate-900">{row.name}</div>
                  {row.note && (
                    <div className="max-w-[200px] truncate text-[10px] text-slate-500" title={row.note}>
                      {row.note}
                    </div>
                  )}
                </td>
                <td className="px-3 py-2 text-slate-600">{row.category}</td>
                <td className="px-3 py-2 text-slate-600">{row.club}</td>
                <td className="px-3 py-2 font-mono text-[11px] text-slate-600 tabular-nums">
                  {row.extra}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${badgeStyle[row.status]}`}
                  >
                    {row.badgeText.toLowerCase()}
                  </span>
                </td>
              </tr>
            ))}
            {visibleRows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-xs text-slate-500">
                  No rows match this filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {visibleRows.length > 100 && (
          <div className="border-t border-slate-100 bg-slate-50 px-3 py-1.5 text-center text-[11px] text-slate-500">
            Showing first 100 of {visibleRows.length} rows
          </div>
        )}
      </div>

      {/* Collapsible raw JSON for power users */}
      <details className="rounded-xl border border-slate-200 bg-slate-50">
        <summary className="flex cursor-pointer items-center gap-1.5 px-3 py-2 text-[11px] font-medium text-slate-600 hover:text-slate-900">
          <Code2 className="h-3.5 w-3.5" /> View raw JSON output
        </summary>
        <pre className="max-h-48 overflow-auto rounded-b-xl bg-slate-900 p-3 text-[11px] text-slate-100">
          {rawJson}
        </pre>
      </details>
    </div>
  );
}
