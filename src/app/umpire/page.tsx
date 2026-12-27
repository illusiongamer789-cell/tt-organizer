"use client";

import React, { useEffect, useState } from "react";
import { AppNav } from "@/components/AppNav";
import { StaffAuthGate, type ActiveStaffAuth } from "@/components/StaffAuthGate";
import { useTournament } from "@/components/TournamentContext";
import { useToast } from "@/components/ToastContext";
import { getOfflineDb } from "@/lib/offline/db";
import { enqueueOfflineMutation, flushOfflineQueue } from "@/lib/offline/sync-engine";
import { staffFetch } from "@/lib/supabase-client";
import type { StoredMatch } from "@/lib/tournament-store";
import type { TeamTieState } from "@/engine";
import { AlertTriangle, Lock, Plus, RefreshCw, WifiOff } from "lucide-react";

function UmpireWorkspace({ auth }: { auth: ActiveStaffAuth }) {
  const { activeSlug, activeTournament } = useTournament();
  const { pushToast } = useToast();

  const [online, setOnline] = useState(true);
  const [pendingQueue, setPendingQueue] = useState(0);
  const [matches, setMatches] = useState<StoredMatch[]>([]);
  const [loadingMatches, setLoadingMatches] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [ties, setTies] = useState<TeamTieState[]>([]);
  const [selectedMatchId, setSelectedMatchId] = useState<string>("");
  const [games, setGames] = useState<Array<{ p1: string; p2: string }>>([
    { p1: "11", p2: "7" },
    { p1: "11", p2: "5" },
    { p1: "11", p2: "8" },
  ]);
  const [rubberScores, setRubberScores] = useState<Record<string, string>>({});
  const [subReason, setSubReason] = useState("");

  const [isRefreshing, setIsRefreshing] = useState(false);

  const readMatchesCache = (slug: string) => {
    try {
      const raw = localStorage.getItem(`tt-matches-cache:${slug}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        matches?: StoredMatch[];
        teamTies?: TeamTieState[];
      };
      if (!Array.isArray(parsed.matches)) return null;
      return {
        matches: parsed.matches,
        teamTies: Array.isArray(parsed.teamTies) ? parsed.teamTies : [],
      };
    } catch {
      return null;
    }
  };

  const writeMatchesCache = (
    slug: string,
    nextMatches: StoredMatch[],
    nextTies: TeamTieState[],
  ) => {
    try {
      localStorage.setItem(
        `tt-matches-cache:${slug}`,
        JSON.stringify({ matches: nextMatches, teamTies: nextTies }),
      );
    } catch {
      // Ignore quota errors on very large tournaments
    }
  };

  const loadData = async (slug = activeSlug): Promise<boolean> => {
    if (!slug) {
      setLoadingMatches(false);
      return false;
    }

    const cached = readMatchesCache(slug);
    if (cached && cached.matches.length > 0) {
      setMatches((prev) => (prev.length > 0 ? prev : cached.matches));
      setTies((prev) => (prev.length > 0 ? prev : cached.teamTies));
      setSelectedMatchId((prev) =>
        prev && cached.matches.some((m) => m.id === prev)
          ? prev
          : (cached.matches[0]?.id ?? ""),
      );
      setLoadingMatches(false);
      setIsRefreshing(true);
    } else {
      setLoadingMatches(true);
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 12_000);
    let ok = false;

    const fetchMatchesPromise = fetch(
      `/api/v1/tournaments/${encodeURIComponent(slug)}/matches`,
      { method: "GET", cache: "no-store", signal: controller.signal },
    );
    const countQueuePromise = (async () => {
      try {
        const db = getOfflineDb();
        return await db.mutations.where("status").equals("PENDING").count();
      } catch {
        return 0;
      }
    })();

    try {
      const [res, queueCount] = await Promise.all([
        fetchMatchesPromise,
        countQueuePromise,
      ]);
      setPendingQueue(queueCount);

      if (res.ok) {
        const data = (await res.json()) as {
          matches?: StoredMatch[];
          teamTies?: TeamTieState[];
        };
        const nextMatches = Array.isArray(data.matches) ? data.matches : [];
        const nextTies = Array.isArray(data.teamTies) ? data.teamTies : [];
        setMatches(nextMatches);
        setTies(nextTies);
        setLoadError("");
        writeMatchesCache(slug, nextMatches, nextTies);
        setSelectedMatchId((prev) =>
          prev && nextMatches.some((m) => m.id === prev)
            ? prev
            : (nextMatches[0]?.id ?? ""),
        );
        ok = true;
      } else {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        const msg =
          res.status === 401
            ? `Failed to load matches (HTTP 401): ${errBody.error ?? "Session expired — please sign out and sign back in."}`
            : `Failed to load matches (HTTP ${res.status}): ${errBody.error ?? "Server error."}`;
        setLoadError(msg);
      }
    } catch (err) {
      const q = await countQueuePromise;
      setPendingQueue(q);
      const isTimeout = (err as { name?: string })?.name === "AbortError";
      setLoadError(
        typeof navigator !== "undefined" && !navigator.onLine
          ? "Offline — showing cached matches if available."
          : isTimeout
            ? "Request timed out loading matches — tap Retry."
            : err instanceof Error
              ? `Failed to load matches: ${err.message}`
              : "Network error loading matches.",
      );
    } finally {
      window.clearTimeout(timeoutId);
      setLoadingMatches(false);
      setIsRefreshing(false);
    }
    return ok;
  };

  useEffect(() => {
    setOnline(navigator.onLine);
    setSelectedMatchId("");
    setMatches([]);
    setTies([]);
    setLoadError("");
    void loadData(activeSlug);
    const onOnline = async () => {
      setOnline(true);
      try {
        const r = await flushOfflineQueue({ getHeaders: auth.getAuthHeaders });
        pushToast({
          variant: r.conflicts > 0 || r.failed > 0 ? "warning" : "success",
          title: "Back online — queue synced",
          message: `${r.synced} synced, ${r.conflicts} conflicts, ${r.failed} failed.`,
        });
      } catch {
        pushToast({
          variant: "error",
          title: "Sync failed",
          message: "Tap Sync to retry.",
        });
      }
      await loadData(activeSlug);
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSlug]);

  const selectedMatch = matches.find((m) => m.id === selectedMatchId) ?? null;

  const submitGameScore = async () => {
    if (!selectedMatch) return;
    const rawScore = games
      .filter((g) => g.p1.trim() !== "" && g.p2.trim() !== "")
      .map((g) => `${g.p1.trim()}-${g.p2.trim()}`)
      .join(", ");

    try {
      const mut = await enqueueOfflineMutation({
        endpoint: `/api/v1/matches/${selectedMatch.id}/score`,
        entityType: "MATCH_SCORE",
        entityId: selectedMatch.id,
        expectedVersion: selectedMatch.version,
        payload: { tournamentId: activeSlug, rawScore },
      });

      if (online) {
        const res = await flushOfflineQueue({ getHeaders: auth.getAuthHeaders });
        if (res.conflicts > 0) {
          pushToast({
            variant: "warning",
            title: "Version conflict detected",
            message: "Escalated to Chief Referee review queue.",
          });
        } else if (res.synced > 0) {
          pushToast({
            variant: "success",
            title: "Score saved",
            message: `${selectedMatch.id}: ${rawScore}`,
          });
        } else {
          pushToast({
            variant: "warning",
            title: "Mutation queued",
            message: `${mut.clientMutationId} — check score format or auth (${res.failed} failed).`,
          });
        }
      } else {
        pushToast({
          variant: "info",
          title: "Saved offline",
          message: `Queued "${rawScore}" locally in IndexedDB.`,
        });
      }
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Score error",
        message: err instanceof Error ? err.message : "Failed to save score.",
      });
    }
    await loadData(activeSlug);
  };

  const scoreRubber = async (tieId: string, rubberCode: string) => {
    const rawScore = rubberScores[`${tieId}::${rubberCode}`] ?? "3-0";
    try {
      const res = await staffFetch(
        `/api/v1/rubbers/${tieId}::${rubberCode}/score`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tournamentId: activeSlug, tieId, rubberCode, rawScore }),
        },
        { getHeaders: auth.getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        result?: { rubbersWonA: number; rubbersWonX: number; deadRubbers: string[] };
      };
      if (!res.ok || !data.result) {
        pushToast({
          variant: "error",
          title: `Rubber error (HTTP ${res.status})`,
          message: data.error ?? "Request failed.",
        });
      } else {
        pushToast({
          variant: "success",
          title: `Scored ${rubberCode} (${rawScore})`,
          message: `Tie ${data.result.rubbersWonA}-${data.result.rubbersWonX}${
            data.result.deadRubbers.length ? ` · Dead: ${data.result.deadRubbers.join(", ")}` : ""
          }`,
        });
        await loadData(activeSlug);
      }
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Rubber error",
        message: err instanceof Error ? err.message : "Network error scoring rubber.",
      });
    }
  };

  const lockTieLineup = async (tieId: string) => {
    try {
      const res = await staffFetch(
        `/api/v1/matches/${tieId}/lineup`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tournamentId: activeSlug, action: "LOCK" }),
        },
        { getHeaders: auth.getAuthHeaders },
      );
      if (res.ok) {
        pushToast({ variant: "success", title: "Lineups locked", message: tieId });
        await loadData(activeSlug);
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        pushToast({
          variant: "error",
          title: `Lineup error (HTTP ${res.status})`,
          message: err.error ?? "Failed to lock lineups.",
        });
      }
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Lineup error",
        message: err instanceof Error ? err.message : "Network error locking lineups.",
      });
    }
  };

  return (
    <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
        <div>
          <h1 className="text-lg font-extrabold tracking-tight text-slate-900">
            Umpire Table Scoring
          </h1>
          <p className="text-xs text-slate-500">
            {activeTournament?.name ?? activeSlug} · Offline-safe IndexedDB queue · Lineup locks &amp; dead rubbers
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold tabular-nums ${
              pendingQueue > 0
                ? "bg-amber-50 text-amber-800 ring-1 ring-amber-600/20"
                : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20"
            }`}
          >
            {!online && <WifiOff className="h-3.5 w-3.5" />}
            Queue: {pendingQueue}
          </span>
          <button
            type="button"
            onClick={async () => {
              try {
                const r = await flushOfflineQueue({ getHeaders: auth.getAuthHeaders });
                const reloaded = await loadData(activeSlug);
                pushToast({
                  variant: reloaded && r.failed === 0 && r.conflicts === 0 ? "success" : "warning",
                  title: "Sync complete",
                  message: `${r.synced} synced, ${r.conflicts} conflicts, ${r.failed} failed.${
                    reloaded ? "" : " Match refresh failed."
                  }`,
                });
              } catch (err) {
                pushToast({
                  variant: "error",
                  title: "Sync failed",
                  message: err instanceof Error ? err.message : "Network error.",
                });
                await loadData(activeSlug);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sync
          </button>
        </div>
      </div>

      {loadError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadData(activeSlug)}
            className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
          >
            Retry
          </button>
        </div>
      )}

      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-900">
            Individual Match Score Entry
            <span className="ml-2 text-xs font-normal text-slate-500 tabular-nums">
              {loadingMatches && matches.length === 0
                ? "(loading...)"
                : isRefreshing
                  ? `(${matches.length} · refreshing...)`
                  : `(${matches.length} matches)`}
            </span>
          </h2>
          <select
            value={selectedMatchId}
            onChange={(e) => setSelectedMatchId(e.target.value)}
            disabled={loadingMatches && matches.length === 0}
            className="max-w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60"
          >
            {loadingMatches && matches.length === 0 && (
              <option value="">Loading matches...</option>
            )}
            {!loadingMatches && matches.length === 0 && (
              <option value="">
                {loadError ? "Failed to load — tap Retry" : "No matches found"}
              </option>
            )}
            {matches.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} · Table {m.tableNo ?? "-"} · {m.p1Name} vs {m.p2Name} ({m.status})
              </option>
            ))}
          </select>
        </div>

        {loadingMatches && matches.length === 0 && (
          <div className="mt-4 space-y-3 animate-pulse">
            <div className="h-14 rounded-xl bg-slate-100" />
            <div className="grid grid-cols-3 gap-3">
              <div className="h-11 rounded-xl bg-slate-100" />
              <div className="h-11 rounded-xl bg-slate-100" />
              <div className="h-11 rounded-xl bg-slate-100" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="h-11 rounded-xl bg-slate-100" />
              <div className="h-11 rounded-xl bg-slate-100" />
              <div className="h-11 rounded-xl bg-slate-100" />
            </div>
          </div>
        )}

        {selectedMatch && (
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-3 items-center rounded-xl bg-slate-100 p-3.5 text-center text-xs font-semibold text-slate-900">
              <div>
                <div>{selectedMatch.p1Name}</div>
                <div className="text-[11px] font-normal text-slate-500">{selectedMatch.p1Club}</div>
              </div>
              <div className="font-mono text-[11px] text-slate-500">
                v{selectedMatch.version} · {selectedMatch.status}
              </div>
              <div>
                <div>{selectedMatch.p2Name}</div>
                <div className="text-[11px] font-normal text-slate-500">{selectedMatch.p2Club}</div>
              </div>
            </div>

            <div className="space-y-2.5">
              {games.map((g, idx) => (
                <div key={idx} className="grid grid-cols-3 items-center gap-3 text-xs">
                  <input
                    type="number"
                    min="0"
                    value={g.p1}
                    onChange={(e) =>
                      setGames((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, p1: e.target.value } : row)),
                      )
                    }
                    className="rounded-xl border border-slate-300 px-3 py-2.5 text-center font-mono text-lg font-bold tabular-nums outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <div className="text-center font-semibold text-slate-500">Game {idx + 1}</div>
                  <input
                    type="number"
                    min="0"
                    value={g.p2}
                    onChange={(e) =>
                      setGames((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, p2: e.target.value } : row)),
                      )
                    }
                    className="rounded-xl border border-slate-300 px-3 py-2.5 text-center font-mono text-lg font-bold tabular-nums outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={() => setGames((prev) => [...prev, { p1: "", p2: "" }])}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" /> Add Game
              </button>
              <button
                type="button"
                onClick={() => void submitGameScore()}
                className="rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700"
              >
                Submit Score (Offline-Safe)
              </button>
            </div>
          </div>
        )}
      </section>

      {ties.map((tie) => (
        <section key={tie.tieId} className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Team Tie: {tie.tieId} — {tie.teamA?.name} vs {tie.teamX?.name}
              </h2>
              <div className="text-xs text-slate-500">
                {tie.format} · Score: <strong className="text-slate-900 tabular-nums">{tie.rubbersWonA}-{tie.rubbersWonX}</strong> · Winner: <strong>{tie.winnerTeam?.name ?? "In Progress"}</strong>
              </div>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-semibold ${
                  tie.lineupA?.status === "LOCKED"
                    ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-600/20"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                <Lock className="h-3 w-3" />
                Lineup: {tie.lineupA?.status ?? "DRAFT"}
              </span>
              <button
                type="button"
                disabled={tie.lineupA?.status === "LOCKED"}
                onClick={() => void lockTieLineup(tie.tieId)}
                className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1 font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-40"
              >
                Lock Lineups
              </button>
            </div>
          </div>

          <div className="mt-3 space-y-2">
            {tie.rubbers.map((rb) => {
              const key = `${tie.tieId}::${rb.code}`;
              const isDead = rb.isDead || rb.status === "DEAD";
              return (
                <div
                  key={rb.code}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                    isDead
                      ? "border-slate-200 bg-slate-100 text-slate-400"
                      : rb.winnerSide
                        ? "border-emerald-200 bg-emerald-50/50"
                        : "border-slate-200 bg-white"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono font-bold">{rb.code}</span>
                    <span>{rb.label}</span>
                    {isDead && (
                      <span className="rounded-md bg-slate-700 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                        DEAD RUBBER
                      </span>
                    )}
                    {rb.winnerSide && !isDead && (
                      <span className="rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                        {rb.winnerSide === 1 ? "A WIN" : "X WIN"} ({rb.rawScore})
                      </span>
                    )}
                  </div>
                  {!isDead && (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="3-0"
                        value={rubberScores[key] ?? "3-0"}
                        onChange={(e) =>
                          setRubberScores((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => void scoreRubber(tie.tieId, rb.code)}
                        className="rounded-lg bg-indigo-600 px-3 py-1 font-semibold text-white transition hover:bg-indigo-700"
                      >
                        Save
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
            <span>Reserve sub requires Chief Referee override when locked:</span>
            <input
              type="text"
              placeholder="Reason (e.g. injury)"
              value={subReason}
              onChange={(e) => setSubReason(e.target.value)}
              className="flex-1 rounded-xl border border-slate-300 px-3 py-1.5 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
        </section>
      ))}
    </main>
  );
}

export default function UmpirePwaPage() {
  return (
    <div className="min-h-screen bg-slate-50">
      <AppNav />
      <StaffAuthGate
        title="Umpire Table Sign-In"
        allowedRoles={["UMPIRE", "CHIEF_REFEREE", "DIRECTOR"]}
        defaultDevRole="UMPIRE"
      >
        {(auth) => <UmpireWorkspace auth={auth} />}
      </StaffAuthGate>
    </div>
  );
}
