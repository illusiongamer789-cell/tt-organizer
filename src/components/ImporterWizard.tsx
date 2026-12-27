"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Code2,
  Download,
  FileSpreadsheet,
  Lock,
  ShieldCheck,
  Upload,
  XCircle,
} from "lucide-react";
import { DEFAULT_CATEGORIES } from "@/config/categories";
import {
  buildErrorRowsCsv,
  IMPORT_FIELD_DEFS,
  type ColumnMapping,
  type DiagnosticExportRow,
  type IntakeKind,
} from "@/importers/import-fields";
import type {
  EntriesImportPreview,
  MergeDiffSummary,
  RankingImportPreview,
  SheetInspection,
  TeamRostersImportPreview,
} from "@/importers";
import { staffFetch } from "@/lib/supabase-client";
import { useToast } from "@/components/ToastContext";

interface ImporterWizardProps {
  activeSlug: string;
  tournamentLevel: string;
  canPreviewImport: boolean;
  onRequireSignIn: () => void;
  getAuthHeaders: (opts?: { forceRefresh?: boolean }) => Promise<Record<string, string>>;
  onCommitted: () => Promise<void>;
}

interface LastImportRecord {
  timestamp: string;
  fileName: string;
  kind: IntakeKind;
  sheetName: string;
  newEntriesCount: number;
  updatedEntriesCount: number;
  skippedCount: number;
  placeholdersCreatedCount: number;
  existingEntriesPreserved: number;
}

type DiagnosticFilter = "ALL" | "VALID" | "WARNING" | "MERGE" | "ERROR";

interface DiagnosticRow {
  key: string;
  sourceRow: number;
  name: string;
  category: string;
  club: string;
  extra: string;
  bucket: Exclude<DiagnosticFilter, "ALL">;
  badge: string;
  issues: string;
}

function buildDiagnostics(
  kind: IntakeKind,
  preview: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview,
  diff: MergeDiffSummary | null,
): DiagnosticRow[] {
  const diffByRowName = new Map(
    (diff?.rowDiffs ?? []).map((d) => [`${d.sourceRow}|${d.name}|${d.category}`, d]),
  );

  if (kind === "entries") {
    const p = preview as EntriesImportPreview;
    return p.entries.map((e, idx) => {
      const rd = diffByRowName.get(`${e.sourceRow}|${e.playerName}|${e.categoryName}`);
      const isError =
        e.entryStatus === "QUARANTINED" ||
        rd?.action === "ERROR" ||
        e.warnings.some((w) => w.severity === "ERROR");
      const isMerge = rd?.action === "UPDATE" || (rd?.reason ?? "").includes("Duplicate");
      const isWarn =
        !isError &&
        (e.warnings.length > 0 || e.entryStatus === "WITHDRAWN" || e.entryStatus === "PARTNER_ONLY");
      const bucket: DiagnosticRow["bucket"] = isError
        ? "ERROR"
        : isMerge
          ? "MERGE"
          : isWarn
            ? "WARNING"
            : "VALID";
      const issues =
        e.warnings.map((w) => w.message).join("; ") ||
        rd?.reason ||
        (e.partnerRawName ? `Partner: ${e.partnerRawName}` : "");
      return {
        key: `en-${e.entryCode}-${idx}`,
        sourceRow: e.sourceRow,
        name: e.playerName,
        category: e.categoryName,
        club: e.clubCanonical || e.clubRaw || "—",
        extra: e.seed ? `Seed #${e.seed}` : `₹${e.feeInr}`,
        bucket,
        badge: isError
          ? "Error"
          : rd?.action === "UPDATE"
            ? "Update"
            : isWarn
              ? "Warning"
              : "New",
        issues,
      };
    });
  }

  if (kind === "ranking") {
    const p = preview as RankingImportPreview;
    return p.rows.map((r, idx) => {
      const rd = diffByRowName.get(`${r.sourceRow}|${r.playerName}|${r.categoryName}`);
      const isUnmatched = r.matchStatus === "UNMATCHED";
      const isMerge = r.matchStatus === "EXACT" || r.matchStatus === "FUZZY";
      const isWarn =
        !isUnmatched && (r.colBMismatch || r.isTiedRank || r.matchStatus === "FUZZY");
      const bucket: DiagnosticRow["bucket"] = isUnmatched
        ? "ERROR"
        : isWarn
          ? "WARNING"
          : isMerge
            ? "MERGE"
            : "VALID";
      const notes: string[] = [];
      if (isUnmatched) notes.push("No matching active entry");
      if (r.matchStatus === "FUZZY") notes.push(`Fuzzy (${Math.round(r.matchConfidence * 100)}%)`);
      if (r.colBMismatch) notes.push(`Col B mismatch (${r.colBEventCode})`);
      if (r.isTiedRank) notes.push(`Tied rank (×${r.tieGroupSize})`);
      if (rd?.previousSeed != null && r.rank != null) {
        notes.push(`Seed #${rd.previousSeed} → #${r.rank}`);
      }
      return {
        key: `rk-${r.sourceRow}-${idx}`,
        sourceRow: r.sourceRow,
        name: r.playerName,
        category: r.categoryName,
        club: r.matchedEntry?.clubCanonical ?? "—",
        extra: r.rank ? `#${r.rank} · ${r.totalPoints} pts` : `${r.totalPoints} pts`,
        bucket,
        badge: isUnmatched ? "Unmatched" : isWarn ? "Flagged" : "Seed Match",
        issues: notes.join(" · "),
      };
    });
  }

  const p = preview as TeamRostersImportPreview;
  return p.teams.map((tm, idx) => {
    const isErr = tm.computedEligibilityStatus === "INVALID" || tm.eligibilityErrors.length > 0;
    const isWarn = !isErr && tm.warnings.length > 0;
    const bucket: DiagnosticRow["bucket"] = isErr ? "ERROR" : isWarn ? "WARNING" : "VALID";
    return {
      key: `tm-${tm.teamCode}-${idx}`,
      sourceRow: tm.sourceRow,
      name: tm.teamName,
      category: tm.categoryName,
      club: tm.unitCanonical || tm.unitRaw || "—",
      extra: `${tm.players.length} players`,
      bucket,
      badge: isErr ? "Error" : isWarn ? "Warning" : "Valid",
      issues: [...tm.eligibilityErrors, ...tm.warnings.map((w) => w.message)].join("; "),
    };
  });
}

export function ImporterWizard({
  activeSlug,
  tournamentLevel,
  canPreviewImport,
  onRequireSignIn,
  getAuthHeaders,
  onCommitted,
}: ImporterWizardProps) {
  const { pushToast } = useToast();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [kind, setKind] = useState<IntakeKind>("entries");
  const [file, setFile] = useState<File | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [sheets, setSheets] = useState<SheetInspection[]>([]);
  const [selectedSheetName, setSelectedSheetName] = useState<string>("");
  const [columnMapping, setColumnMapping] = useState<ColumnMapping>({});
  const [useManualMapping, setUseManualMapping] = useState(false);
  const [defaultCategory, setDefaultCategory] = useState<string>("");
  const [fallbackLevel, setFallbackLevel] = useState<string>(tournamentLevel);

  const [validating, setValidating] = useState(false);
  const [preview, setPreview] = useState<
    EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview | null
  >(null);
  const [diff, setDiff] = useState<MergeDiffSummary | null>(null);
  const [rawJson, setRawJson] = useState<string>("");
  const [filter, setFilter] = useState<DiagnosticFilter>("ALL");

  const [unmatchedPolicy, setUnmatchedPolicy] = useState<"SKIP" | "CREATE_PLACEHOLDER">("SKIP");
  const [confirmGuardrail, setConfirmGuardrail] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [lastImport, setLastImport] = useState<LastImportRecord | null>(null);

  // Sync persisted last-import summary per tournament slug
  useEffect(() => {
    setFallbackLevel(tournamentLevel);
    setStep(1);
    setFile(null);
    setSheets([]);
    setSelectedSheetName("");
    setPreview(null);
    setDiff(null);
    setConfirmGuardrail(false);
    try {
      const saved = localStorage.getItem(`tt-last-import:${activeSlug}`);
      setLastImport(saved ? (JSON.parse(saved) as LastImportRecord) : null);
    } catch {
      setLastImport(null);
    }
  }, [activeSlug, tournamentLevel]);

  const activeSheet = useMemo(
    () => sheets.find((s) => s.name === selectedSheetName) ?? sheets[0] ?? null,
    [sheets, selectedSheetName],
  );

  // Sync columnMapping whenever active sheet or kind changes
  useEffect(() => {
    if (!activeSheet) return;
    setColumnMapping(activeSheet.suggestedMapping[kind] ?? {});
    setUseManualMapping(activeSheet.detectedLayout !== "MATRIX");
  }, [activeSheet, kind]);

  const handleInspectFile = async (uploaded: File | null) => {
    if (!uploaded) return;
    setFile(uploaded);
    setInspecting(true);
    setPreview(null);
    setDiff(null);
    setConfirmGuardrail(false);
    try {
      const form = new FormData();
      form.append("file", uploaded);
      form.append("kind", kind);
      const res = await staffFetch(
        `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/imports/inspect`,
        { method: "POST", body: form },
        { getHeaders: getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as {
        sheets?: SheetInspection[];
        recommendedSheet?: string;
        error?: string;
      };
      if (!res.ok || !data.sheets?.length) {
        pushToast({
          variant: "error",
          title: res.status === 401 ? "Sign in required" : "Inspection failed",
          message: data.error ?? `HTTP ${res.status}`,
        });
        return;
      }
      setSheets(data.sheets);
      const chosen = data.recommendedSheet || data.sheets[0]!.name;
      setSelectedSheetName(chosen);
      const sheetObj = data.sheets.find((s) => s.name === chosen) ?? data.sheets[0]!;
      setColumnMapping(sheetObj.suggestedMapping[kind] ?? {});
      setUseManualMapping(sheetObj.detectedLayout !== "MATRIX");
      setStep(2);
      pushToast({
        variant: "info",
        title: `Detected ${data.sheets.length} worksheet(s)`,
        message: `Auto-selected "${chosen}" (${sheetObj.detectedLayout}).`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Upload failed",
        message: err instanceof Error ? err.message : "Could not inspect workbook.",
      });
    } finally {
      setInspecting(false);
    }
  };

  const handleValidatePreview = async () => {
    if (!file || !activeSheet) return;
    setValidating(true);
    setConfirmGuardrail(false);
    try {
      const form = new FormData();
      form.append("kind", kind);
      form.append("file", file);
      form.append("sheetName", activeSheet.name);
      form.append("headerRowIndex", String(activeSheet.headerRowIndex));
      if (useManualMapping && activeSheet.detectedLayout !== "MATRIX") {
        form.append("columnMapping", JSON.stringify(columnMapping));
      }
      if (defaultCategory) {
        form.append("defaultCategory", defaultCategory);
      }
      const res = await staffFetch(
        `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/imports/preview`,
        { method: "POST", body: form },
        { getHeaders: getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as {
        preview?: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview;
        diff?: MergeDiffSummary;
        error?: string;
      };
      if (!res.ok || !data.preview) {
        pushToast({
          variant: "error",
          title: res.status === 401 ? "Sign in required" : "Validation failed",
          message: data.error ?? `HTTP ${res.status}`,
        });
        return;
      }
      setPreview(data.preview);
      setDiff(data.diff ?? null);
      setRawJson(JSON.stringify(data, null, 2));
      setFilter("ALL");
      setStep(3);
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Validation error",
        message: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setValidating(false);
    }
  };

  const handleCommit = async () => {
    if (!file || !activeSheet) return;
    setCommitting(true);
    try {
      const form = new FormData();
      form.append("kind", kind);
      form.append("file", file);
      form.append("sheetName", activeSheet.name);
      form.append("headerRowIndex", String(activeSheet.headerRowIndex));
      if (useManualMapping && activeSheet.detectedLayout !== "MATRIX") {
        form.append("columnMapping", JSON.stringify(columnMapping));
      }
      if (defaultCategory) {
        form.append("defaultCategory", defaultCategory);
      }
      if (kind === "ranking") {
        form.append("unmatchedRankingPolicy", unmatchedPolicy);
      }

      const res = await staffFetch(
        `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/imports/commit`,
        {
          method: "POST",
          headers: {
            "Idempotency-Key": `import-${activeSlug}-${kind}-${Date.now()}`,
          },
          body: form,
        },
        { getHeaders: getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as {
        newEntriesCount?: number;
        updatedEntriesCount?: number;
        skippedCount?: number;
        placeholdersCreatedCount?: number;
        existingEntriesPreserved?: number;
        committedAt?: string;
        error?: string;
      };
      if (!res.ok) {
        pushToast({
          variant: "error",
          title: res.status === 401 ? "Sign in required" : "Commit failed",
          message: data.error ?? `HTTP ${res.status}`,
        });
        return;
      }

      const record: LastImportRecord = {
        timestamp: data.committedAt ?? new Date().toISOString(),
        fileName: file.name,
        kind,
        sheetName: activeSheet.name,
        newEntriesCount: data.newEntriesCount ?? 0,
        updatedEntriesCount: data.updatedEntriesCount ?? 0,
        skippedCount: data.skippedCount ?? 0,
        placeholdersCreatedCount: data.placeholdersCreatedCount ?? 0,
        existingEntriesPreserved: data.existingEntriesPreserved ?? 0,
      };
      setLastImport(record);
      try {
        localStorage.setItem(`tt-last-import:${activeSlug}`, JSON.stringify(record));
      } catch {
        // Ignore storage quota errors
      }

      const msg =
        kind === "ranking"
          ? `Updated ${record.updatedEntriesCount} seed(s), ${record.placeholdersCreatedCount} placeholder(s), ${record.existingEntriesPreserved} active entries preserved.`
          : `${record.newEntriesCount} new, ${record.updatedEntriesCount} updated, ${record.skippedCount} skipped.`;

      pushToast({ variant: "success", title: "Import committed safely", message: msg });
      await onCommitted();
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Commit error",
        message: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setCommitting(false);
    }
  };

  const diagnostics = useMemo(
    () => (preview ? buildDiagnostics(kind, preview, diff) : []),
    [kind, preview, diff],
  );

  const bucketCounts = useMemo(() => {
    const c = { ALL: diagnostics.length, VALID: 0, WARNING: 0, MERGE: 0, ERROR: 0 };
    for (const d of diagnostics) c[d.bucket]++;
    return c;
  }, [diagnostics]);

  const visibleRows = useMemo(
    () => (filter === "ALL" ? diagnostics : diagnostics.filter((d) => d.bucket === filter)),
    [diagnostics, filter],
  );

  const exportErrorRowsCsv = () => {
    const problemRows: DiagnosticExportRow[] = diagnostics
      .filter((d) => d.bucket === "ERROR" || d.bucket === "WARNING")
      .map((d) => ({
        sourceRow: d.sourceRow,
        name: d.name,
        category: d.category,
        club: d.club,
        status: d.badge,
        issues: d.issues,
        extra: d.extra,
      }));
    if (problemRows.length === 0) {
      pushToast({ variant: "info", title: "No error or warning rows to export" });
      return;
    }
    const csv = buildErrorRowsCsv(problemRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeSlug}-${kind}-issues.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    pushToast({ variant: "success", title: `Exported ${problemRows.length} issue row(s)` });
  };

  const needsGuardrailCheck =
    Boolean(diff && diff.blockingErrorCount > 0) ||
    (kind === "ranking" &&
      unmatchedPolicy === "CREATE_PLACEHOLDER" &&
      Boolean(diff && diff.unmatchedCount > 0));

  const fieldDefs = IMPORT_FIELD_DEFS[kind];

  const badgeStyle: Record<DiagnosticRow["bucket"], string> = {
    VALID: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20",
    MERGE: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-600/20",
    WARNING: "bg-amber-50 text-amber-700 ring-1 ring-amber-600/20",
    ERROR: "bg-rose-50 text-rose-700 ring-1 ring-rose-600/20",
  };

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-7">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
            <FileSpreadsheet className="h-4.5 w-4.5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Tournament Intake Importer
            </h2>
            <p className="text-[11px] text-slate-500">
              Multi-sheet Excel / CSV · Alias auto-mapping · Safe merge diff
            </p>
          </div>
        </div>

        <select
          value={kind}
          onChange={(e) => {
            const next = e.target.value as IntakeKind;
            setKind(next);
            setPreview(null);
            setDiff(null);
            if (file && sheets.length > 0) setStep(2);
          }}
          className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
        >
          <option value="entries">Entries (Matrix / Flat)</option>
          <option value="ranking">Ranking / Seeding</option>
          <option value="team_rosters">Team Rosters</option>
        </select>
      </div>

      {/* Persisted Last-Import Summary */}
      {lastImport && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2 text-[11px] text-emerald-900">
          <div className="flex items-center gap-2">
            <Clock className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span>
              <strong>Last import:</strong> {lastImport.fileName} ({lastImport.kind}, sheet{" "}
              <em>{lastImport.sheetName}</em>) —{" "}
              {lastImport.kind === "ranking"
                ? `${lastImport.updatedEntriesCount} seeds updated, ${lastImport.existingEntriesPreserved} entries preserved`
                : `${lastImport.newEntriesCount} new, ${lastImport.updatedEntriesCount} updated, ${lastImport.skippedCount} skipped`}
            </span>
          </div>
          <span className="text-emerald-700 tabular-nums">
            {new Date(lastImport.timestamp).toLocaleString()}
          </span>
        </div>
      )}

      {!canPreviewImport ? (
        <div className="mt-5 flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
            <Lock className="h-5 w-5" />
          </div>
          <h3 className="mt-3 text-sm font-bold text-slate-900">
            Sign in to preview &amp; import
          </h3>
          <p className="mt-1 max-w-xs text-xs text-slate-500">
            Director, Chief Referee, or Registration Desk credentials are required to run multi-step Excel/CSV intake.
          </p>
          <button
            type="button"
            onClick={onRequireSignIn}
            className="mt-4 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
          >
            Sign In to Continue
          </button>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {/* 3-Step Bar */}
          <div className="grid grid-cols-3 gap-2 text-[11px] font-semibold">
            {[
              { id: 1 as const, label: "1. Upload & Sheet" },
              { id: 2 as const, label: "2. Map & Validate" },
              { id: 3 as const, label: "3. Review Diff & Commit" },
            ].map((s) => {
              const active = step === s.id;
              const done = step > s.id;
              const clickable =
                s.id === 1 || (s.id === 2 && sheets.length > 0) || (s.id === 3 && Boolean(preview));
              return (
                <button
                  key={s.id}
                  type="button"
                  disabled={!clickable}
                  onClick={() => clickable && setStep(s.id)}
                  className={`rounded-xl px-2.5 py-2 text-center transition ${
                    active
                      ? "bg-indigo-600 text-white shadow-xs"
                      : done
                        ? "bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                        : "bg-slate-100 text-slate-400"
                  } disabled:cursor-not-allowed`}
                >
                  {s.label}
                </button>
              );
            })}
          </div>

          {/* STEP 1: Upload & Worksheet Selection */}
          {step === 1 && (
            <div className="space-y-3">
              <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300 bg-slate-50/60 px-4 py-7 text-center transition hover:border-indigo-400 hover:bg-indigo-50/30">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white text-indigo-600 shadow-xs ring-1 ring-slate-200/80">
                  <Upload className="h-4.5 w-4.5" />
                </div>
                <div className="text-xs font-semibold text-slate-800">
                  {inspecting
                    ? "Scanning workbook sheets & headers..."
                    : file
                      ? `Loaded: ${file.name} (click to replace)`
                      : "Drop or choose .xlsx, .xls, or .csv file"}
                </div>
                <div className="text-[11px] text-slate-500">
                  Supports multi-tab workbooks, matrix entry forms, flat exports, TTFI/state rankings &amp; team rosters
                </div>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  disabled={inspecting}
                  onChange={(e) => void handleInspectFile(e.target.files?.[0] ?? null)}
                  className="sr-only"
                />
              </label>

              {/* Sample Template Downloads */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3.5 py-2.5 text-[11px]">
                <span className="font-semibold text-slate-600">Download Sample Template:</span>
                <div className="flex flex-wrap gap-1.5">
                  {(["entries", "ranking", "team_rosters"] as const).map((tplKind) => (
                    <span key={tplKind} className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-white">
                      <a
                        href={`/api/v1/tournaments/${encodeURIComponent(activeSlug)}/imports/template?kind=${tplKind}&format=xlsx`}
                        className="inline-flex items-center gap-1 px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Download className="h-3 w-3 text-slate-400" />
                        {tplKind === "entries" ? "Entries" : tplKind === "ranking" ? "Ranking" : "Teams"} .xlsx
                      </a>
                      <a
                        href={`/api/v1/tournaments/${encodeURIComponent(activeSlug)}/imports/template?kind=${tplKind}&format=csv`}
                        className="border-l border-slate-200 px-1.5 py-1 text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                        title={`Download ${tplKind} CSV template`}
                      >
                        .csv
                      </a>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Sheet Selection + Interactive Column Mapping */}
          {step === 2 && activeSheet && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-medium text-slate-700">
                  Worksheet Tab ({sheets.length} found)
                  <select
                    value={selectedSheetName}
                    onChange={(e) => setSelectedSheetName(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  >
                    {sheets.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} ({s.rowCount} rows · {s.detectedLayout})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-medium text-slate-700">
                  Fallback Category (if missing in rows)
                  <select
                    value={defaultCategory}
                    onChange={(e) => setDefaultCategory(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  >
                    <option value="">— Auto-detect from sheet —</option>
                    {DEFAULT_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-indigo-100 px-2 py-0.5 font-bold text-indigo-800">
                    {activeSheet.detectedLayout}
                  </span>
                  <span className="text-slate-600">
                    Header row #{activeSheet.headerRowIndex + 1} · {activeSheet.columnCount} columns · Level:{" "}
                    <strong>{fallbackLevel}</strong>
                  </span>
                </div>
                {activeSheet.detectedLayout === "MATRIX" && (
                  <span className="text-emerald-700 font-medium">
                    Auto-unpivoting matrix event columns
                  </span>
                )}
              </div>

              {activeSheet.detectedLayout !== "MATRIX" && (
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {fieldDefs.map((def) => (
                    <label key={def.key} className="block text-[11px] font-medium text-slate-700">
                      <span>
                        {def.label}
                        {def.required && <span className="ml-0.5 text-rose-500">*</span>}
                      </span>
                      <select
                        value={columnMapping[def.key] ?? -1}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setUseManualMapping(true);
                          setColumnMapping((prev) => ({
                            ...prev,
                            [def.key]: v >= 0 ? v : null,
                          }));
                        }}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                      >
                        <option value={-1}>— Ignore / Auto —</option>
                        {activeSheet.headers.map((h, idx) => (
                          <option key={`${idx}-${h}`} value={idx}>
                            Col {idx + 1}: {h || "(blank)"}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              )}

              {/* Sample rows preview */}
              {activeSheet.sampleRows.length > 0 && (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        {activeSheet.headers.slice(0, 8).map((h, idx) => (
                          <th key={idx} className="whitespace-nowrap px-2.5 py-1.5 font-semibold">
                            {h || `Col ${idx + 1}`}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {activeSheet.sampleRows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.slice(0, 8).map((cell, cIdx) => (
                            <td key={cIdx} className="max-w-[140px] truncate px-2.5 py-1.5 text-slate-600">
                              {cell || "—"}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Change File
                </button>
                <button
                  type="button"
                  disabled={validating}
                  onClick={() => void handleValidatePreview()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
                >
                  {validating ? "Validating..." : "Validate & Review Diff"}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: Diff Impact Summary, Diagnostic Filters, Error CSV & Safe Commit */}
          {step === 3 && preview && diff && (
            <div className="space-y-4">
              {/* Impact Summary Cards */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {kind === "ranking" ? (
                  <>
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3">
                      <div className="text-[10px] font-bold uppercase text-indigo-700">Seeds Updated</div>
                      <div className="mt-0.5 text-xl font-extrabold text-indigo-950 tabular-nums">
                        {diff.updatedCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div className="text-[10px] font-bold uppercase text-amber-700">Unmatched Ranks</div>
                      <div className="mt-0.5 text-xl font-extrabold text-amber-950 tabular-nums">
                        {diff.unmatchedCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                      <div className="text-[10px] font-bold uppercase text-emerald-700">Entries Preserved</div>
                      <div className="mt-0.5 text-xl font-extrabold text-emerald-950 tabular-nums">
                        {diff.existingEntriesPreserved}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="text-[10px] font-bold uppercase text-slate-600">Tied / Flagged</div>
                      <div className="mt-0.5 text-xl font-extrabold text-slate-900 tabular-nums">
                        {diff.warningCount}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                      <div className="text-[10px] font-bold uppercase text-emerald-700">New Rows</div>
                      <div className="mt-0.5 text-xl font-extrabold text-emerald-950 tabular-nums">
                        {diff.newCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3">
                      <div className="text-[10px] font-bold uppercase text-indigo-700">Updated / Merge</div>
                      <div className="mt-0.5 text-xl font-extrabold text-indigo-950 tabular-nums">
                        {diff.updatedCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div className="text-[10px] font-bold uppercase text-amber-700">Warnings</div>
                      <div className="mt-0.5 text-xl font-extrabold text-amber-950 tabular-nums">
                        {diff.warningCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                      <div className="text-[10px] font-bold uppercase text-rose-700">Blocking Errors</div>
                      <div className="mt-0.5 text-xl font-extrabold text-rose-950 tabular-nums">
                        {diff.blockingErrorCount}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Unmatched Ranking Policy */}
              {kind === "ranking" && diff.unmatchedCount > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 text-xs">
                  <div className="font-semibold text-amber-950">
                    Unmatched Ranked Players ({diff.unmatchedCount})
                  </div>
                  <div className="mt-2 flex flex-wrap gap-4">
                    <label className="flex cursor-pointer items-center gap-2 text-slate-800">
                      <input
                        type="radio"
                        name="unmatchedPolicy"
                        checked={unmatchedPolicy === "SKIP"}
                        onChange={() => {
                          setUnmatchedPolicy("SKIP");
                          setConfirmGuardrail(false);
                        }}
                      />
                      <span>Skip unmatched (safest — keeps existing entries untouched)</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-slate-800">
                      <input
                        type="radio"
                        name="unmatchedPolicy"
                        checked={unmatchedPolicy === "CREATE_PLACEHOLDER"}
                        onChange={() => {
                          setUnmatchedPolicy("CREATE_PLACEHOLDER");
                          setConfirmGuardrail(false);
                        }}
                      />
                      <span>Create placeholder entries (flagged for desk review)</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Diagnostic Filters + Export Error CSV */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
                  {(
                    [
                      { k: "ALL", label: `All (${bucketCounts.ALL})`, active: "bg-slate-900 text-white", idle: "bg-slate-100 text-slate-700" },
                      { k: "VALID", label: `Valid (${bucketCounts.VALID})`, active: "bg-emerald-600 text-white", idle: "bg-emerald-50 text-emerald-700" },
                      { k: "MERGE", label: `Merges (${bucketCounts.MERGE})`, active: "bg-indigo-600 text-white", idle: "bg-indigo-50 text-indigo-700" },
                      { k: "WARNING", label: `Warnings (${bucketCounts.WARNING})`, active: "bg-amber-500 text-white", idle: "bg-amber-50 text-amber-700" },
                      { k: "ERROR", label: `Errors (${bucketCounts.ERROR})`, active: "bg-rose-600 text-white", idle: "bg-rose-50 text-rose-700" },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.k}
                      type="button"
                      onClick={() => setFilter(f.k)}
                      className={`rounded-lg px-2.5 py-1 transition ${filter === f.k ? f.active : f.idle}`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={exportErrorRowsCsv}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3 w-3" /> Export Error Rows (.csv)
                </button>
              </div>

              {/* Scrollable Table */}
              <div className="max-h-60 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Name &amp; Diagnostics</th>
                      <th className="px-3 py-2">Category</th>
                      <th className="px-3 py-2">Club / Unit</th>
                      <th className="px-3 py-2">Info</th>
                      <th className="px-3 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {visibleRows.slice(0, 120).map((row) => (
                      <tr key={row.key} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-400 tabular-nums">
                          {row.sourceRow}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-900">{row.name}</div>
                          {row.issues && (
                            <div className="max-w-[240px] truncate text-[10px] text-slate-500" title={row.issues}>
                              {row.issues}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{row.category}</td>
                        <td className="px-3 py-2 text-slate-600">{row.club}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-600 tabular-nums">
                          {row.extra}
                        </td>
                        <td className="px-3 py-2">
                          <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${badgeStyle[row.bucket]}`}>
                            {row.badge}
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
              </div>

              {/* Safe Merge Guarantee & Guardrail Confirmation */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                <div className="flex items-center gap-2 font-medium text-emerald-800">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span>
                    Safe Merge enabled — existing entries, payments, and non-null seeds are preserved.
                  </span>
                </div>
                {needsGuardrailCheck && (
                  <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-800">
                    <input
                      type="checkbox"
                      checked={confirmGuardrail}
                      onChange={(e) => setConfirmGuardrail(e.target.checked)}
                    />
                    <span>
                      {kind === "ranking" && unmatchedPolicy === "CREATE_PLACEHOLDER"
                        ? `I confirm creating ${diff.unmatchedCount} placeholder entry row(s) flagged for review.`
                        : `I confirm committing valid rows and skipping ${diff.blockingErrorCount} blocking error row(s).`}
                    </span>
                  </label>
                )}
              </div>

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Back to Mapping
                </button>

                <button
                  type="button"
                  disabled={committing || (needsGuardrailCheck && !confirmGuardrail)}
                  onClick={() => void handleCommit()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {committing ? (
                    "Committing..."
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {kind === "ranking"
                        ? `Apply ${diff.updatedCount} Seed Update(s)`
                        : kind === "team_rosters"
                          ? `Commit ${diff.newCount} Valid Team(s)`
                          : `Commit ${diff.newCount + diff.updatedCount} Entry Row(s)`}
                    </>
                  )}
                </button>
              </div>

              {/* Collapsible raw JSON */}
              <details className="rounded-xl border border-slate-200 bg-slate-50">
                <summary className="flex cursor-pointer items-center gap-1.5 px-3 py-2 text-[11px] font-medium text-slate-600 hover:text-slate-900">
                  <Code2 className="h-3.5 w-3.5" /> View raw JSON diff output
                </summary>
                <pre className="max-h-48 overflow-auto rounded-b-xl bg-slate-900 p-3 text-[11px] text-slate-100">
                  {rawJson}
                </pre>
              </details>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
