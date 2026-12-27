"use client";

import React, { useEffect, useState } from "react";
import { AppNav } from "@/components/AppNav";
import { StaffAuthGate, type ActiveStaffAuth } from "@/components/StaffAuthGate";
import { getOfflineDb } from "@/lib/offline/db";
import { enqueueOfflineMutation, flushOfflineQueue } from "@/lib/offline/sync-engine";
import { staffFetch } from "@/lib/supabase-client";
import type { StoredMatch } from "@/lib/tournament-store";
import type { TeamTieState } from "@/engine";
import { Lock, RefreshCw, WifiOff } from "lucide-react";

const TOURNAMENT_ID = "bdttc-2026";

function UmpireWorkspace({ auth }: { auth: ActiveStaffAuth }) {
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
  const [notice, setNotice] = useState("");

  const loadData = async (): Promise<boolean> => {
    setLoadingMatches(true);
    let ok = false;
    try {
      const res = await staffFetch(
        `/api/v1/tournaments/${TOURNAMENT_ID}/matches`,
        { method: "GET", cache: "no-store" },
        { getHeaders: auth.getAuthHeaders },
      );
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
      setLoadError(
        typeof navigator !== "undefined" && !navigator.onLine
          ? "Offline — showing cached/queued state."
          : err instanceof Error
            ? `Failed to load matches: ${err.message}`
            : "Network error loading matches.",
      );
    } finally {
      setLoadingMatches(false);
    }
    try {
      const db = getOfflineDb();
      setPendingQueue(await db.mutations.where("status").equals("PENDING").count());
    } catch {
      // IndexedDB unavailable or blocked
      setPendingQueue(0);
    }
    return ok;
  };

  useEffect(() => {
    setOnline(navigator.onLine);
    void loadData();
    const onOnline = async () => {
      setOnline(true);
      try {
        const r = await flushOfflineQueue({ getHeaders: auth.getAuthHeaders });
        setNotice(
          `Back online — synced ${r.synced}, conflicts ${r.conflicts}, failed ${r.failed}.`,
        );
      } catch {
        setNotice("Back online — sync failed. Please tap Sync to retry.");
      }
      await loadData();
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.accessToken, auth.role]);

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
        payload: { tournamentId: TOURNAMENT_ID, rawScore },
      });

      if (online) {
        const res = await flushOfflineQueue({ getHeaders: auth.getAuthHeaders });
        setNotice(
          res.conflicts > 0
            ? "Conflict detected! Escalated to Chief Referee queue."
            : res.synced > 0
              ? `Saved score "${rawScore}" for ${selectedMatch.id}.`
              : `Queued (${mut.clientMutationId}) — check score format or auth (${res.failed} failed).`,
        );
      } else {
        setNotice(`Offline: queued score "${rawScore}" locally in IndexedDB.`);
      }
    } catch (err) {
      setNotice(err instanceof Error ? `Score error: ${err.message}` : "Failed to save score.");
    }
    await loadData();
  };

  const scoreRubber = async (tieId: string, rubberCode: string) => {
    const rawScore = rubberScores[`${tieId}::${rubberCode}`] ?? "3-0";
    try {
      const res = await staffFetch(
        `/api/v1/rubbers/${tieId}::${rubberCode}/score`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tournamentId: TOURNAMENT_ID, tieId, rubberCode, rawScore }),
        },
        { getHeaders: auth.getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        result?: { rubbersWonA: number; rubbersWonX: number; deadRubbers: string[] };
      };
      if (!res.ok || !data.result) {
        setNotice(`Rubber error (HTTP ${res.status}): ${data.error ?? "Request failed."}`);
      } else {
        setNotice(
          `Scored ${rubberCode} (${rawScore}) → Tie ${data.result.rubbersWonA}-${data.result.rubbersWonX}${
            data.result.deadRubbers.length ? ` · Dead: ${data.result.deadRubbers.join(", ")}` : ""
          }`,
        );
        await loadData();
      }
    } catch (err) {
      setNotice(err instanceof Error ? `Rubber error: ${err.message}` : "Network error scoring rubber.");
    }
  };

  const lockTieLineup = async (tieId: string) => {
    try {
      const res = await staffFetch(
        `/api/v1/matches/${tieId}/lineup`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tournamentId: TOURNAMENT_ID, action: "LOCK" }),
        },
        { getHeaders: auth.getAuthHeaders },
      );
      if (res.ok) {
        setNotice(`Lineups LOCKED for tie ${tieId}.`);
        await loadData();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setNotice(`Lineup error (HTTP ${res.status}): ${err.error ?? "Failed to lock lineups."}`);
      }
    } catch (err) {
      setNotice(err instanceof Error ? `Lineup error: ${err.message}` : "Network error locking lineups.");
    }
  };

  return (
    <main className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <h1 className="text-lg font-bold text-[#0f2447]">Umpire Table Scoring PWA</h1>
          <p className="text-xs text-slate-600">
            Game-by-game score entry · Auto-queued to IndexedDB when Wi-Fi drops · Lineup locks &amp; dead-rubber badges.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span
            className={`flex items-center gap-1 rounded-full px-3 py-1 font-semibold ${
              pendingQueue > 0 ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"
            }`}
          >
            {!online && <WifiOff className="h-3.5 w-3.5" />}
            Queue: {pendingQueue} pending
          </span>
          <button
            type="button"
            onClick={async () => {
              try {
                const r = await flushOfflineQueue({ getHeaders: auth.getAuthHeaders });
                const reloaded = await loadData();
                setNotice(
                  `Synced ${r.synced}, conflicts ${r.conflicts}, failed ${r.failed}.${
                    reloaded ? "" : " Match refresh failed — see warning below."
                  }`,
                );
              } catch (err) {
                setNotice(err instanceof Error ? `Sync failed: ${err.message}` : "Sync failed.");
                await loadData();
              }
            }}
            className="flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sync
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
          {notice}
        </div>
      )}

      {loadError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          {loadError}
        </div>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[#0f2447]">
            Individual Match Score Entry
            <span className="ml-2 text-xs font-normal text-slate-500">
              {loadingMatches ? "(loading...)" : `(${matches.length} matches)`}
            </span>
          </h2>
          <select
            value={selectedMatchId}
            onChange={(e) => setSelectedMatchId(e.target.value)}
            disabled={loadingMatches || matches.length === 0}
            className="max-w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs disabled:opacity-60"
          >
            {loadingMatches && matches.length === 0 && (
              <option value="">Loading matches...</option>
            )}
            {!loadingMatches && matches.length === 0 && (
              <option value="">
                {loadError ? "Failed to load matches — tap Sync to retry" : "No matches found"}
              </option>
            )}
            {matches.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} · Table {m.tableNo ?? "-"} · {m.p1Name} vs {m.p2Name} ({m.status})
              </option>
            ))}
          </select>
        </div>

        {selectedMatch && (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-3 items-center rounded-lg bg-slate-100 p-3 text-center text-xs font-semibold">
              <div>{selectedMatch.p1Name} ({selectedMatch.p1Club})</div>
              <div className="font-mono text-slate-500">v{selectedMatch.version} · {selectedMatch.status}</div>
              <div>{selectedMatch.p2Name} ({selectedMatch.p2Club})</div>
            </div>

            <div className="space-y-2">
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
                    className="rounded-md border border-slate-300 px-3 py-2 text-center font-mono text-base tabular-nums"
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
                    className="rounded-md border border-slate-300 px-3 py-2 text-center font-mono text-base tabular-nums"
                  />
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={() => setGames((prev) => [...prev, { p1: "", p2: "" }])}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs hover:bg-slate-50"
              >
                + Add Game
              </button>
              <button
                type="button"
                onClick={submitGameScore}
                className="rounded-md bg-emerald-700 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                Submit Score (Offline-Safe)
              </button>
            </div>
          </div>
        )}
      </section>

      {ties.map((tie) => (
        <section key={tie.tieId} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-sm font-bold text-[#0f2447]">
                Team Tie: {tie.tieId} — {tie.teamA?.name} vs {tie.teamX?.name}
              </h2>
              <div className="text-xs text-slate-600">
                {tie.format} · Score: <strong className="tabular-nums">{tie.rubbersWonA}-{tie.rubbersWonX}</strong> · Winner: <strong>{tie.winnerTeam?.name ?? "In Progress"}</strong>
              </div>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span
                className={`flex items-center gap-1 rounded-full px-2.5 py-1 font-semibold ${
                  tie.lineupA?.status === "LOCKED"
                    ? "bg-purple-100 text-purple-800"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                <Lock className="h-3 w-3" />
                Lineup: {tie.lineupA?.status ?? "DRAFT"}
              </span>
              <button
                type="button"
                disabled={tie.lineupA?.status === "LOCKED"}
                onClick={() => lockTieLineup(tie.tieId)}
                className="rounded-md border border-purple-300 bg-purple-50 px-2.5 py-1 font-medium text-purple-800 hover:bg-purple-100 disabled:opacity-40"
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
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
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
                      <span className="rounded bg-slate-700 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                        DEAD RUBBER
                      </span>
                    )}
                    {rb.winnerSide && !isDead && (
                      <span className="rounded bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white">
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
                        className="w-24 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => scoreRubber(tie.tieId, rb.code)}
                        className="rounded bg-blue-800 px-2.5 py-1 font-medium text-white hover:bg-blue-900"
                      >
                        Save
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 text-xs text-slate-600">
            <span>Reserve sub requires Chief Referee override when locked:</span>
            <input
              type="text"
              placeholder="Reason (e.g. injury)"
              value={subReason}
              onChange={(e) => setSubReason(e.target.value)}
              className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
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
