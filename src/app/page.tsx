"use client";

import React, { useEffect, useState } from "react";
import {
  Activity,
  Award,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Layers,
  Lock,
  MapPin,
  RefreshCw,
  Send,
  Table2,
  Trophy,
  Upload,
  Users,
  WifiOff,
  Building2,
} from "lucide-react";
import { AppNav } from "@/components/AppNav";
import { ConflictDiffModal } from "@/components/ConflictDiffModal";
import { ImportPreviewTable } from "@/components/ImportPreviewTable";
import { useTournament } from "@/components/TournamentContext";
import { useToast } from "@/components/ToastContext";
import { getOfflineDb, type OfflineMutation } from "@/lib/offline/db";
import {
  flushOfflineQueue,
  resolveConflictMutation,
} from "@/lib/offline/sync-engine";
import {
  isLocalDevHeaderModeEnabled,
  staffFetch,
} from "@/lib/supabase-client";
import {
  formatTournamentDates,
  TOURNAMENT_LEVEL_LABELS,
  TOURNAMENT_MODE_LABELS,
  type TournamentMode,
} from "@/lib/tournament-types";
import type { DashboardKPIs } from "@/lib/tournament-store";
import type {
  EntriesImportPreview,
  RankingImportPreview,
  TeamRostersImportPreview,
} from "@/importers";

function parseRatio(value: string | number): { done: number; total: number } | null {
  if (typeof value !== "string") return null;
  const m = value.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!m) return null;
  return { done: Number(m[1]), total: Number(m[2]) };
}

function getKpiIcon(label: string) {
  const up = label.toUpperCase();
  if (up.includes("SEED")) return Award;
  if (up.includes("GROUP")) return Layers;
  if (up.includes("KO") || up.includes("TIES") || up.includes("COMPLETE")) return Trophy;
  if (up.includes("CAT")) return FileText;
  if (up.includes("TABLE")) return Table2;
  if (up.includes("ENTR") || up.includes("TEAM") || up.includes("LINEUP")) return Users;
  return Activity;
}

export default function TournamentDeskPage() {
  const {
    activeSlug,
    activeTournament,
    authUser,
    getAuthHeaders,
    openSignIn,
    refreshTournaments,
  } = useTournament();
  const { pushToast } = useToast();

  const [kpis, setKpis] = useState<DashboardKPIs | null>(null);
  const [loadingKpis, setLoadingKpis] = useState<boolean>(true);
  const [online, setOnline] = useState<boolean>(true);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [conflicts, setConflicts] = useState<OfflineMutation[]>([]);
  const [showConflicts, setShowConflicts] = useState<boolean>(false);

  const [importKind, setImportKind] = useState<"entries" | "ranking" | "team_rosters">("entries");
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [committingImport, setCommittingImport] = useState<boolean>(false);
  const [lastCommitSummary, setLastCommitSummary] = useState<string>("");
  const [previewResult, setPreviewResult] = useState<{
    kind: "entries" | "ranking" | "team_rosters";
    data: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview;
    rawJson: string;
    fileName: string;
    file: File;
  } | null>(null);

  const [whatsappText, setWhatsappText] = useState<string>("");
  const [generatingPress, setGeneratingPress] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const allowDevMode = isLocalDevHeaderModeEnabled();
  const canPreviewImport = Boolean(authUser) || allowDevMode;

  const refreshKpis = async (slug = activeSlug) => {
    if (!slug) return;
    setLoadingKpis(true);
    try {
      const res = await fetch(`/api/v1/tournaments/${encodeURIComponent(slug)}/dashboard`, {
        cache: "no-store",
      });
      if (res.ok) {
        setKpis((await res.json()) as DashboardKPIs);
      } else {
        pushToast({
          variant: "error",
          title: "Could not load dashboard",
          message: `HTTP ${res.status} loading ${slug}.`,
        });
      }
    } catch {
      // Offline — keep last rendered KPIs
    } finally {
      setLoadingKpis(false);
    }
  };

  const refreshQueueState = async () => {
    try {
      const db = getOfflineDb();
      const pending = await db.mutations.where("status").equals("PENDING").count();
      const conflicted = await db.mutations.where("status").equals("CONFLICT").toArray();
      setPendingCount(pending);
      setConflicts(conflicted);
    } catch {
      // IndexedDB unavailable or blocked
    }
  };

  useEffect(() => {
    setPreviewResult(null);
    setLastCommitSummary("");
    setWhatsappText("");
    void refreshKpis(activeSlug);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSlug]);

  useEffect(() => {
    setOnline(navigator.onLine);
    void refreshQueueState();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    const onOnline = async () => {
      setOnline(true);
      try {
        const res = await flushOfflineQueue({ getHeaders: getAuthHeaders });
        pushToast({
          variant: res.conflicts > 0 || res.failed > 0 ? "warning" : "success",
          title: "Back online — queue synced",
          message: `${res.synced} synced, ${res.conflicts} conflicts, ${res.failed} failed.`,
        });
      } catch {
        pushToast({
          variant: "error",
          title: "Reconnect sync failed",
          message: "Tap Queue Sync to retry.",
        });
      }
      await refreshQueueState();
      await refreshKpis(activeSlug);
    };
    const onOffline = () => {
      setOnline(false);
      pushToast({
        variant: "warning",
        title: "You are offline",
        message: "Scores will be queued locally in IndexedDB until reconnected.",
      });
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSlug, getAuthHeaders]);

  const updatePolicy = async (patch: {
    mode?: TournamentMode;
    playAllRubbersInGroups?: boolean;
  }) => {
    try {
      const res = await staffFetch(
        `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/dashboard`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
        { getHeaders: getAuthHeaders },
      );
      if (res.ok) {
        setKpis((await res.json()) as DashboardKPIs);
        pushToast({ variant: "success", title: "Tournament settings updated" });
        void refreshTournaments(activeSlug);
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        pushToast({
          variant: "error",
          title: res.status === 401 ? "Sign in required" : "Update failed",
          message: err.error ?? `HTTP ${res.status}`,
        });
      }
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Network error",
        message: err instanceof Error ? err.message : "Could not update settings.",
      });
    }
  };

  const handlePreviewUpload = async (file: File | null) => {
    if (!file) return;
    setPreviewLoading(true);
    setLastCommitSummary("");
    try {
      const form = new FormData();
      form.append("kind", importKind);
      form.append("file", file);
      const res = await staffFetch(
        `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/imports/preview`,
        { method: "POST", body: form },
        { getHeaders: getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as {
        preview?: EntriesImportPreview | RankingImportPreview | TeamRostersImportPreview;
        error?: string;
      };
      if (!res.ok || !data.preview) {
        pushToast({
          variant: "error",
          title: res.status === 401 ? "Sign in required" : "Preview failed",
          message: data.error ?? `HTTP ${res.status}`,
        });
        return;
      }
      setPreviewResult({
        kind: importKind,
        data: data.preview,
        rawJson: JSON.stringify(data, null, 2),
        fileName: file.name,
        file,
      });
      pushToast({
        variant: "success",
        title: "Dry-run preview ready",
        message: file.name,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Upload failed",
        message: err instanceof Error ? err.message : "Could not preview file.",
      });
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCommitImport = async () => {
    if (!previewResult) return;
    setCommittingImport(true);
    try {
      const form = new FormData();
      form.append("kind", previewResult.kind);
      form.append("file", previewResult.file);
      const res = await staffFetch(
        `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/imports/commit`,
        {
          method: "POST",
          headers: {
            "Idempotency-Key": `import-${activeSlug}-${previewResult.kind}-${Date.now()}`,
          },
          body: form,
        },
        { getHeaders: getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as {
        kind?: string;
        committedCount?: number;
        existingEntriesPreserved?: number;
        error?: string;
      };
      if (!res.ok) {
        pushToast({
          variant: "error",
          title: res.status === 401 ? "Sign in required" : "Import commit failed",
          message: data.error ?? `HTTP ${res.status}`,
        });
        return;
      }

      const summary =
        previewResult.kind === "ranking"
          ? `Merged ${data.committedCount ?? 0} seed rank(s) onto existing entries (${data.existingEntriesPreserved ?? 0} active entries preserved).`
          : previewResult.kind === "team_rosters"
            ? `Committed ${data.committedCount ?? 0} team roster(s) to ${activeSlug}.`
            : `Committed ${data.committedCount ?? 0} player entry row(s) to ${activeSlug}.`;

      setLastCommitSummary(summary);
      pushToast({
        variant: "success",
        title: "Import committed",
        message: summary,
      });

      // Immediately refresh live KPIs and tournament counts from the database
      await Promise.all([
        refreshKpis(activeSlug),
        refreshTournaments(activeSlug),
      ]);
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Commit error",
        message: err instanceof Error ? err.message : "Could not commit import.",
      });
    } finally {
      setCommittingImport(false);
    }
  };

  const handleProtectedDownload = async (url: string, filename: string) => {
    try {
      const res = await staffFetch(url, { method: "GET" }, { getHeaders: getAuthHeaders });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        pushToast({
          variant: "error",
          title: res.status === 401 ? "Sign in required" : "Download failed",
          message: err.error ?? `HTTP ${res.status}`,
        });
        return;
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
      pushToast({ variant: "success", title: "Export ready", message: filename });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Download error",
        message: err instanceof Error ? err.message : "Network error.",
      });
    }
  };

  const handleGeneratePress = async () => {
    setGeneratingPress(true);
    try {
      const res = await staffFetch(
        `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/press-results/generate`,
        { method: "POST" },
        { getHeaders: getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as {
        whatsappMarkdown?: string;
        error?: string;
      };
      if (res.ok && data.whatsappMarkdown) {
        setWhatsappText(data.whatsappMarkdown);
        pushToast({ variant: "success", title: "Press bulletin generated" });
      } else {
        pushToast({
          variant: "error",
          title: res.status === 401 ? "Sign in required" : "Bulletin error",
          message: data.error ?? `HTTP ${res.status}`,
        });
      }
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Network error",
        message: err instanceof Error ? err.message : "Failed to generate bulletin.",
      });
    } finally {
      setGeneratingPress(false);
    }
  };

  const copyWhatsApp = async () => {
    if (!whatsappText) return;
    await navigator.clipboard.writeText(whatsappText);
    setCopied(true);
    pushToast({ variant: "success", title: "Copied WhatsApp bulletin" });
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSyncNow = async () => {
    try {
      const res = await flushOfflineQueue({ getHeaders: getAuthHeaders });
      pushToast({
        variant: res.conflicts > 0 || res.failed > 0 ? "warning" : "success",
        title: "Queue synced",
        message: `${res.synced} synced, ${res.conflicts} conflicts, ${res.failed} failed.`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Sync failed",
        message: err instanceof Error ? err.message : "Network error.",
      });
    }
    await refreshQueueState();
    await refreshKpis(activeSlug);
  };

  const handleResolveConflict = async (
    mutationId: number,
    decision: "KEEP_SERVER" | "FORCE_CLIENT",
    reason?: string,
  ) => {
    const res = await resolveConflictMutation(mutationId, decision, {
      reason,
      getHeaders: getAuthHeaders,
    });
    if (!res.ok) throw new Error(res.error);
    await refreshQueueState();
    await refreshKpis(activeSlug);
  };

  const tournamentTitle = kpis?.tournamentName ?? activeTournament?.name ?? "Table Tennis Tournament";
  const tournamentOrg = kpis?.organiser || activeTournament?.organiser || "";
  const tournamentVenue = kpis?.venue || activeTournament?.venue || "";
  const tournamentLevel = kpis?.level ?? activeTournament?.level ?? "DISTRICT";
  const tablesTotal = kpis?.tablesCount ?? activeTournament?.tablesCount ?? 6;
  const dateRange = formatTournamentDates(
    kpis?.startDate ?? activeTournament?.startDate,
    kpis?.endDate ?? activeTournament?.endDate,
  );

  return (
    <div className="min-h-screen bg-slate-50">
      <AppNav online={online} />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Hero Overview Band */}
        <header className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs sm:p-6">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex rounded-lg bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-indigo-700 ring-1 ring-indigo-600/15">
                {TOURNAMENT_LEVEL_LABELS[tournamentLevel]}
              </span>
              {kpis?.mode && (
                <span className="inline-flex rounded-lg bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                  {TOURNAMENT_MODE_LABELS[kpis.mode]}
                </span>
              )}
              <span className="font-mono text-[11px] text-slate-400">/{activeSlug}</span>
            </div>

            <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
              {tournamentTitle}
            </h1>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
              {tournamentOrg && (
                <span className="inline-flex items-center gap-1.5">
                  <Building2 className="h-3.5 w-3.5 text-slate-400" />
                  {tournamentOrg}
                </span>
              )}
              {tournamentVenue && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" />
                  {tournamentVenue}
                </span>
              )}
              {dateRange && (
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5 text-slate-400" />
                  {dateRange}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Table2 className="h-3.5 w-3.5 text-slate-400" />
                {tablesTotal} tables
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={handleSyncNow}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 font-semibold transition ${
                pendingCount > 0
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              {!online ? <WifiOff className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
              <span className="tabular-nums">Queue: {pendingCount}</span>
            </button>
            {conflicts.length > 0 && (
              <button
                type="button"
                onClick={() => setShowConflicts(true)}
                className="rounded-xl bg-amber-600 px-3 py-2 font-semibold text-white shadow-xs transition hover:bg-amber-700"
              >
                Review {conflicts.length} Conflict{conflicts.length === 1 ? "" : "s"}
              </button>
            )}
          </div>
        </header>

        {/* Format & Policy Strip */}
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white px-5 py-4 shadow-xs">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="mr-1 font-semibold text-slate-700">Tournament Format</span>
            {(["DIRECT_KO", "GROUPS_TO_KO", "TEAM"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => void updatePolicy({ mode: m })}
                className={`rounded-xl px-3.5 py-1.5 font-semibold transition ${
                  kpis?.mode === m
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100"
                }`}
              >
                {TOURNAMENT_MODE_LABELS[m]}
              </button>
            ))}
          </div>

          <label className="flex cursor-pointer items-center gap-3 rounded-xl bg-slate-50 px-3.5 py-2 text-xs ring-1 ring-slate-200/80 transition hover:bg-slate-100/70">
            <input
              type="checkbox"
              checked={kpis?.playAllRubbersInGroups ?? false}
              onChange={(e) =>
                void updatePolicy({ playAllRubbersInGroups: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <div>
              <span className="font-semibold text-slate-900">
                Play all rubbers in group stage
              </span>
              <span className="ml-1.5 hidden text-[11px] text-slate-500 xl:inline">
                (Knockout ties always stop on clinch)
              </span>
            </div>
          </label>
        </section>

        {/* Upgraded KPI Grid with Icons & Progress Bars */}
        <section className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-6">
          {loadingKpis && !kpis
            ? Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="h-28 animate-pulse rounded-2xl border border-slate-200/80 bg-white p-4"
                />
              ))
            : (kpis?.cards ?? []).map((card) => {
                const Icon = getKpiIcon(card.label);
                const ratio = parseRatio(card.value);
                const isTables = card.label.toUpperCase().includes("TABLE");
                const numericVal = typeof card.value === "number" ? card.value : 0;
                const progressPct = ratio
                  ? ratio.total > 0
                    ? Math.round((ratio.done / ratio.total) * 100)
                    : 0
                  : isTables && tablesTotal > 0
                    ? Math.min(100, Math.round((numericVal / tablesTotal) * 100))
                    : null;

                return (
                  <div
                    key={card.label}
                    className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs transition hover:border-slate-300 hover:shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        {card.label}
                      </span>
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                        <Icon className="h-3.5 w-3.5" />
                      </div>
                    </div>

                    <div className="mt-3">
                      <div className="text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums">
                        {card.value}
                      </div>
                      {progressPct !== null && (
                        <div className="mt-2 space-y-1">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${
                                progressPct === 100
                                  ? "bg-emerald-500"
                                  : isTables
                                    ? "bg-emerald-500"
                                    : "bg-indigo-600"
                              }`}
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                          <div className="flex justify-between text-[10px] font-medium text-slate-400 tabular-nums">
                            <span>{isTables ? `of ${tablesTotal}` : `${progressPct}% done`}</span>
                            {isTables && <span>{progressPct}%</span>}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
        </section>

        {/* Importer + Exports & Bulletin */}
        <section className="grid gap-5 lg:grid-cols-12">
          {/* Excel / CSV Importer */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                  <FileSpreadsheet className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Excel / CSV Importer
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Dry-run validation preview for Entries, Rankings, and Team Rosters
                  </p>
                </div>
              </div>

              <select
                value={importKind}
                onChange={(e) => {
                  setImportKind(e.target.value as "entries" | "ranking" | "team_rosters");
                  setPreviewResult(null);
                }}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="entries">Entries (Matrix / Flat)</option>
                <option value="ranking">Ranking (Section Headers)</option>
                <option value="team_rosters">Team Rosters</option>
              </select>
            </div>

            {!canPreviewImport ? (
              <div className="mt-5 flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
                  <Lock className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-bold text-slate-900">
                  Sign in to preview &amp; import
                </h3>
                <p className="mt-1 max-w-xs text-xs text-slate-500">
                  Director, Chief Referee, or Registration Desk credentials are required to run Excel/CSV dry-run imports.
                </p>
                <button
                  type="button"
                  onClick={openSignIn}
                  className="mt-4 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
                >
                  Sign In to Continue
                </button>
              </div>
            ) : (
              <div className="mt-4">
                <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300 bg-slate-50/60 px-4 py-6 text-center transition hover:border-indigo-400 hover:bg-indigo-50/30">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white text-indigo-600 shadow-xs ring-1 ring-slate-200/80">
                    <Upload className="h-4.5 w-4.5" />
                  </div>
                  <div className="text-xs font-semibold text-slate-800">
                    {previewLoading
                      ? "Parsing spreadsheet..."
                      : previewResult
                        ? `Uploaded: ${previewResult.fileName} (click to replace)`
                        : "Choose .xlsx, .xls, or .csv file"}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Validates DOB cutoffs, duplicates, club aliases, and multi-line payment refs
                  </div>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    disabled={previewLoading}
                    onChange={(e) => void handlePreviewUpload(e.target.files?.[0] ?? null)}
                    className="sr-only"
                  />
                </label>

                {lastCommitSummary && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span>{lastCommitSummary}</span>
                  </div>
                )}

                {previewResult && (
                  <>
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3.5 py-2.5">
                      <span className="text-[11px] text-slate-600">
                        {previewResult.kind === "ranking"
                          ? "Merges matched seed ranks onto existing entries — never deletes entries."
                          : previewResult.kind === "team_rosters"
                            ? `Saves valid team rosters to ${activeSlug}.`
                            : `Merges entries into ${activeSlug} (preserves existing seeds).`}
                      </span>
                      <button
                        type="button"
                        disabled={committingImport}
                        onClick={() => void handleCommitImport()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {committingImport ? "Committing..." : "Commit Import"}
                      </button>
                    </div>
                    <ImportPreviewTable
                      kind={previewResult.kind}
                      data={previewResult.data}
                      rawJson={previewResult.rawJson}
                    />
                  </>
                )}
              </div>
            )}
          </div>

          {/* Exports & WhatsApp Bulletin */}
          <div className="flex flex-col gap-5 lg:col-span-5">
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                  <Download className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Exports &amp; Offline Backup
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Scoped to <span className="font-mono">{activeSlug}</span>
                  </p>
                </div>
              </div>

              <div className="mt-4 grid gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    void handleProtectedDownload(
                      `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/exports/scoresheets-pdf`,
                      `${activeSlug}-scoresheets-2perA4.pdf`,
                    )
                  }
                  className="flex items-center justify-between rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
                >
                  <span className="inline-flex items-center gap-2">
                    <FileText className="h-4 w-4" /> Score Sheets PDF (2-per-A4)
                  </span>
                  <Download className="h-3.5 w-3.5 opacity-80" />
                </button>

                <a
                  href={`/api/v1/tournaments/${encodeURIComponent(activeSlug)}/exports/press-pdf`}
                  className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
                >
                  <span className="inline-flex items-center gap-2">
                    <Award className="h-4 w-4 text-slate-500" /> Press Results PDF
                  </span>
                  <Download className="h-3.5 w-3.5 text-slate-400" />
                </a>

                <button
                  type="button"
                  onClick={() =>
                    void handleProtectedDownload(
                      `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/exports/archive`,
                      `${activeSlug}-archive.zip`,
                    )
                  }
                  className="flex items-center justify-between rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700"
                >
                  <span className="inline-flex items-center gap-2">
                    <FileArchive className="h-4 w-4" /> 1-Click Archive ZIP (JSON + XLSX + PDF)
                  </span>
                  <Download className="h-3.5 w-3.5 opacity-80" />
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">WhatsApp Bulletin</h2>
                  <p className="text-[11px] text-slate-500">
                    Roll of Honour &amp; latest knockout results
                  </p>
                </div>
                <div className="flex gap-1.5 text-xs">
                  <button
                    type="button"
                    disabled={generatingPress}
                    onClick={() => void handleGeneratePress()}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    <Send className="h-3 w-3" />
                    {generatingPress ? "..." : "Generate"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyWhatsApp()}
                    disabled={!whatsappText}
                    className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 font-semibold text-white transition hover:bg-slate-800 disabled:opacity-40"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
              <textarea
                readOnly
                value={whatsappText}
                placeholder="Click Generate to build the formatted results bulletin for this tournament..."
                className="mt-3 h-36 w-full resize-none rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-800 outline-none"
              />
            </div>
          </div>
        </section>

        {showConflicts && (
          <ConflictDiffModal
            conflicts={conflicts}
            onResolve={handleResolveConflict}
            onClose={() => setShowConflicts(false)}
          />
        )}
      </main>
    </div>
  );
}
