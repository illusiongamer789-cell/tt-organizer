"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AppNav } from "@/components/AppNav";
import { ConflictDiffModal } from "@/components/ConflictDiffModal";
import { getOfflineDb, type OfflineMutation } from "@/lib/offline/db";
import {
  flushOfflineQueue,
  resolveConflictMutation,
} from "@/lib/offline/sync-engine";
import type { UserRole } from "@/lib/auth";
import {
  extractRoleFromSupabaseUser,
  getFreshStaffAuthHeaders,
  getSupabaseBrowserClient,
  isLocalDevHeaderModeEnabled,
  staffFetch,
  syncAccessTokenCookie,
} from "@/lib/supabase-client";
import type { DashboardKPIs } from "@/lib/tournament-store";

const TOURNAMENT_ID = "bdttc-2026";

export default function TournamentDeskPage() {
  const [kpis, setKpis] = useState<DashboardKPIs | null>(null);
  const [role, setRole] = useState<UserRole>("DIRECTOR");
  const [signedInUser, setSignedInUser] = useState<{
    email: string;
    role: UserRole;
  } | null>(null);
  const [online, setOnline] = useState<boolean>(true);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [conflicts, setConflicts] = useState<OfflineMutation[]>([]);
  const [showConflicts, setShowConflicts] = useState<boolean>(false);
  const [importKind, setImportKind] = useState<"entries" | "ranking" | "team_rosters">("entries");
  const [importOutput, setImportOutput] = useState<string>("");
  const [whatsappText, setWhatsappText] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<string>("");
  const allowDevRoleSelect = isLocalDevHeaderModeEnabled();

  const getAuthHeaders = (opts?: { forceRefresh?: boolean }): Promise<Record<string, string>> =>
    getFreshStaffAuthHeaders({
      devRole: role,
      devUserId: `desk-${role.toLowerCase()}`,
      forceRefresh: opts?.forceRefresh,
    });

  const refreshKpis = async () => {
    try {
      const res = await fetch(`/api/v1/tournaments/${TOURNAMENT_ID}/dashboard`);
      if (res.ok) setKpis((await res.json()) as DashboardKPIs);
    } catch {
      // Offline — keep last rendered KPIs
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
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const apply = (
      session: {
        access_token: string;
        expires_at?: number;
        user: { email?: string; app_metadata?: Record<string, unknown> };
      } | null,
    ) => {
      if (!session) {
        syncAccessTokenCookie(null);
        setSignedInUser(null);
        return;
      }
      syncAccessTokenCookie(session.access_token, session.expires_at);
      setSignedInUser({
        email: session.user.email ?? "",
        role: extractRoleFromSupabaseUser(session.user),
      });
    };
    supabase.auth
      .getSession()
      .then(({ data }) => apply(data.session))
      .catch(() => setSignedInUser(null));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      apply(session);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    setOnline(navigator.onLine);
    refreshKpis();
    refreshQueueState();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    const onOnline = async () => {
      setOnline(true);
      try {
        const res = await flushOfflineQueue({ getHeaders: getAuthHeaders });
        setStatusMsg(`Reconnected — synced ${res.synced}, conflicts ${res.conflicts}, failed ${res.failed}.`);
      } catch {
        setStatusMsg("Reconnected — sync failed. Please retry.");
      }
      await refreshQueueState();
      await refreshKpis();
    };
    const onOffline = () => setOnline(false);

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updatePolicy = async (patch: {
    mode?: "DIRECT_KO" | "GROUPS_TO_KO" | "TEAM";
    playAllRubbersInGroups?: boolean;
  }) => {
    try {
      const res = await staffFetch(
        `/api/v1/tournaments/${TOURNAMENT_ID}/dashboard`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
        { getHeaders: getAuthHeaders },
      );
      if (res.ok) {
        setKpis((await res.json()) as DashboardKPIs);
        setStatusMsg("Tournament settings updated.");
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusMsg(err.error ?? `Failed to update settings (HTTP ${res.status}).`);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Network error updating settings.");
    }
  };

  const handlePreviewUpload = async (file: File | null) => {
    if (!file) return;
    try {
      const form = new FormData();
      form.append("kind", importKind);
      form.append("file", file);
      const res = await staffFetch(
        `/api/v1/tournaments/${TOURNAMENT_ID}/imports/preview`,
        { method: "POST", body: form },
        { getHeaders: getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setImportOutput(JSON.stringify(data, null, 2));
      setStatusMsg(
        res.ok
          ? `Dry-run preview ready for ${file.name}.`
          : `Preview error (HTTP ${res.status}): ${data.error ?? "Request failed."}`,
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? `Preview error: ${err.message}` : "Preview upload failed.");
    }
  };

  const handleProtectedDownload = async (url: string, filename: string) => {
    try {
      const res = await staffFetch(url, { method: "GET" }, { getHeaders: getAuthHeaders });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusMsg(`Download error (HTTP ${res.status}): ${err.error ?? "Unauthorized or failed."}`);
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
      setStatusMsg(`Downloaded ${filename}.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? `Download error: ${err.message}` : "Download failed.");
    }
  };

  const handleGeneratePress = async () => {
    try {
      const res = await staffFetch(
        `/api/v1/tournaments/${TOURNAMENT_ID}/press-results/generate`,
        { method: "POST" },
        { getHeaders: getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as { whatsappMarkdown?: string; error?: string };
      if (res.ok && data.whatsappMarkdown) {
        setWhatsappText(data.whatsappMarkdown);
        setStatusMsg("PressResult generated.");
      } else {
        setStatusMsg(data.error ?? `Failed to generate PressResult (HTTP ${res.status}).`);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to generate PressResult.");
    }
  };

  const copyWhatsApp = async () => {
    if (!whatsappText) return;
    await navigator.clipboard.writeText(whatsappText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSyncNow = async () => {
    try {
      const res = await flushOfflineQueue({ getHeaders: getAuthHeaders });
      setStatusMsg(
        `Queue flushed: ${res.synced} synced, ${res.conflicts} conflicts, ${res.failed} failed.`,
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? `Sync failed: ${err.message}` : "Sync failed.");
    }
    await refreshQueueState();
    await refreshKpis();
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
    await refreshKpis();
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <AppNav online={online} />
      <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {kpis?.tournamentName ?? "TT Organizer — BDTTC 2026"}
          </h1>
          <p className="text-xs text-slate-600">
            Phase 2 Control Desk · Cloud-first Supabase/PostgreSQL + Dexie Offline PWA
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {signedInUser ? (
            <span className="rounded-full bg-blue-100 px-2.5 py-1 font-medium text-blue-900">
              {signedInUser.role} · {signedInUser.email}
            </span>
          ) : (
            !allowDevRoleSelect && (
              <Link
                href="/umpire"
                className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100"
              >
                Staff Sign In Required
              </Link>
            )
          )}
          <span
            className={`rounded-full px-2.5 py-1 font-medium ${
              online ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
            }`}
          >
            {online ? "Online" : "Offline (Queue Active)"}
          </span>
          <button
            type="button"
            onClick={handleSyncNow}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-50"
          >
            Queue: {pendingCount} pending
          </button>
          {conflicts.length > 0 && (
            <button
              type="button"
              onClick={() => setShowConflicts(true)}
              className="rounded bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-700"
            >
              Review {conflicts.length} Conflict(s)
            </button>
          )}
          {allowDevRoleSelect && (
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="rounded border border-slate-300 bg-white px-2 py-1"
              aria-label="Active Dev Role"
            >
              <option value="DIRECTOR">DIRECTOR (dev)</option>
              <option value="CHIEF_REFEREE">CHIEF_REFEREE (dev)</option>
              <option value="UMPIRE">UMPIRE (dev)</option>
              <option value="REGISTRATION_DESK">REGISTRATION_DESK (dev)</option>
            </select>
          )}
        </div>
      </header>

      {statusMsg && (
        <div className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
          {statusMsg}
        </div>
      )}

      {/* Mode Selector + Dead-Rubber Policy */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-slate-700">Tournament Mode:</span>
          {(["DIRECT_KO", "GROUPS_TO_KO", "TEAM"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => updatePolicy({ mode: m })}
              className={`rounded px-3 py-1.5 font-medium ${
                kpis?.mode === m
                  ? "bg-blue-900 text-white"
                  : "border border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              {m}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={kpis?.playAllRubbersInGroups ?? false}
            onChange={(e) =>
              updatePolicy({ playAllRubbersInGroups: e.target.checked })
            }
          />
          <span>
            <code>play_all_rubbers_in_groups</code> (KO always marks unplayed rubbers DEAD on clinch)
          </span>
        </label>
      </section>

      {/* KPI Grid */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {(kpis?.cards ?? []).map((card) => (
          <div
            key={card.label}
            className="rounded-lg border border-slate-200 bg-white p-4 text-center"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              {card.label}
            </div>
            <div className="mt-1 text-2xl font-bold text-slate-900">
              {card.value}
            </div>
          </div>
        ))}
      </section>

      {/* Dry-Run Importer + Exports & PressResult */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-slate-900">
            Excel / CSV Importer (Dry-Run Preview)
          </h2>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <select
              value={importKind}
              onChange={(e) =>
                setImportKind(e.target.value as "entries" | "ranking" | "team_rosters")
              }
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            >
              <option value="entries">Entries (Matrix / Flat)</option>
              <option value="ranking">Ranking (Section Headers)</option>
              <option value="team_rosters">TeamRosters</option>
            </select>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => handlePreviewUpload(e.target.files?.[0] ?? null)}
              className="text-xs"
            />
          </div>
          {importOutput && (
            <pre className="mt-3 max-h-56 overflow-auto rounded bg-slate-900 p-3 text-[11px] text-slate-100">
              {importOutput}
            </pre>
          )}
        </div>

        <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Exports &amp; Offline Backup
            </h2>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              <button
                type="button"
                onClick={() =>
                  handleProtectedDownload(
                    `/api/v1/tournaments/${TOURNAMENT_ID}/exports/scoresheets-pdf`,
                    `${TOURNAMENT_ID}-scoresheets-2perA4.pdf`,
                  )
                }
                className="rounded bg-blue-900 px-3 py-1.5 font-medium text-white hover:bg-blue-800"
              >
                Score Sheets PDF (2/A4)
              </button>
              <a
                href={`/api/v1/tournaments/${TOURNAMENT_ID}/exports/press-pdf`}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50"
              >
                PressResult PDF
              </a>
              <button
                type="button"
                onClick={() =>
                  handleProtectedDownload(
                    `/api/v1/tournaments/${TOURNAMENT_ID}/exports/archive`,
                    `${TOURNAMENT_ID}-archive.zip`,
                  )
                }
                className="rounded bg-emerald-700 px-3 py-1.5 font-medium text-white hover:bg-emerald-800"
              >
                1-Click Archive ZIP (JSON+XLSX+PDF)
              </button>
            </div>
          </div>

          <div className="border-t border-slate-200 pt-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                WhatsApp Bulletin
              </h3>
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={handleGeneratePress}
                  className="rounded border border-slate-300 px-2.5 py-1 hover:bg-slate-50"
                >
                  Generate
                </button>
                <button
                  type="button"
                  onClick={copyWhatsApp}
                  disabled={!whatsappText}
                  className="rounded bg-slate-900 px-2.5 py-1 text-white disabled:opacity-40"
                >
                  {copied ? "Copied!" : "Copy WhatsApp Text"}
                </button>
              </div>
            </div>
            <textarea
              readOnly
              value={whatsappText}
              placeholder="Click Generate to build Roll of Honour & Key Results..."
              className="mt-2 h-28 w-full rounded border border-slate-300 bg-slate-50 p-2 font-mono text-xs"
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
