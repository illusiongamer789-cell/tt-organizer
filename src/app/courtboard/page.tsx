"use client";

import React, { useEffect, useState } from "react";
import { AppNav } from "@/components/AppNav";
import type { StoredMatch } from "@/lib/tournament-store";

interface TableSlot {
  tableNo: number;
  active: StoredMatch | null;
  nextQueued: StoredMatch | null;
}

function formatCountdown(iso?: string | null, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const diff = Math.max(0, Math.floor((new Date(iso).getTime() - nowMs) / 1000));
  const m = String(Math.floor(diff / 60)).padStart(2, "0");
  const s = String(diff % 60).padStart(2, "0");
  return `${m}:${s}`;
}

export default function LiveCourtboardPage() {
  const [connected, setConnected] = useState(false);
  const [tables, setTables] = useState<TableSlot[]>([]);
  const [venue, setVenue] = useState("SAMA Indoor Sports Complex, Vadodara");
  const [tournamentName, setTournamentName] = useState("BDTTC 2026 — Live Courtboard");
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    const es = new EventSource("/api/v1/tournaments/bdttc-2026/stream");

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    const refreshFromApi = async () => {
      try {
        const res = await fetch("/api/v1/tournaments/bdttc-2026/matches");
        if (!res.ok) return;
        const data = (await res.json()) as {
          tournament: { name: string; venue: string };
          tables: TableSlot[];
        };
        setTournamentName(data.tournament.name);
        setVenue(data.tournament.venue);
        setTables(data.tables);
      } catch {
        // Ignore transient fetch errors
      }
    };

    es.addEventListener("snapshot", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        tournament: { name: string; venue: string };
        tables: TableSlot[];
      };
      setTournamentName(data.tournament.name);
      setVenue(data.tournament.venue);
      setTables(data.tables);
    });

    for (const evt of ["match.updated", "rubber.updated", "table.called", "timer.updated"]) {
      es.addEventListener(evt, () => void refreshFromApi());
    }

    return () => es.close();
  }, []);

  return (
    <div className="min-h-screen bg-[#07111f] text-white">
      <AppNav online={connected} />
      <main className="mx-auto max-w-7xl space-y-6 p-5 sm:p-8">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-blue-900/60 pb-4">
          <div>
            <div className="text-xs font-semibold uppercase tracking-widest text-emerald-400">
              Live Stadium TV Courtboard (Read-Only SSE)
            </div>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
              {tournamentName}
            </h1>
            <p className="text-xs text-blue-200">{venue}</p>
          </div>
          <div className="flex items-center gap-3 text-sm tabular-nums">
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                connected
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
                  : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/40"
              }`}
            >
              {connected ? "SSE STREAM CONNECTED" : "RECONNECTING..."}
            </span>
          </div>
        </header>

        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tables.map((slot) => {
            const active = slot.active;
            const knockup = formatCountdown(active?.knockupEndsAt, nowMs);
            const noShow = formatCountdown(active?.walkoverDeadlineAt, nowMs);
            const isCalled = active?.status === "CALLED";
            const isOnCourt = active?.status === "ON_COURT";

            return (
              <div
                key={slot.tableNo}
                className={`rounded-xl border p-5 ${
                  isOnCourt
                    ? "border-emerald-500/60 bg-emerald-950/25"
                    : isCalled
                      ? "border-amber-500/60 bg-amber-950/25"
                      : "border-blue-900/60 bg-slate-900/60"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-lg font-black tracking-wide text-blue-100">
                    TABLE {slot.tableNo}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase ${
                      isOnCourt
                        ? "bg-emerald-500 text-slate-950"
                        : isCalled
                          ? "bg-amber-400 text-slate-950"
                          : "bg-slate-700 text-slate-200"
                    }`}
                  >
                    {active?.status ?? "OPEN"}
                  </span>
                </div>

                {active ? (
                  <div className="mt-4 space-y-2">
                    <div className="text-xs font-semibold text-blue-300">
                      {active.id} · {active.categoryName} · {active.roundLabel}
                    </div>
                    <div className="space-y-1 text-base font-bold">
                      <div className="flex justify-between">
                        <span>{active.p1Name}</span>
                        <span className="text-xs font-normal text-blue-200">{active.p1Club}</span>
                      </div>
                      <div className="text-xs font-semibold text-slate-400">vs</div>
                      <div className="flex justify-between">
                        <span>{active.p2Name}</span>
                        <span className="text-xs font-normal text-blue-200">{active.p2Club}</span>
                      </div>
                    </div>

                    {knockup && (
                      <div className="mt-3 rounded bg-emerald-500/20 px-3 py-1.5 text-center font-mono text-sm font-bold text-emerald-300 tabular-nums">
                        KNOCK-UP: {knockup}
                      </div>
                    )}
                    {noShow && (
                      <div className="mt-3 rounded bg-amber-500/20 px-3 py-1.5 text-center font-mono text-sm font-bold text-amber-300 tabular-nums">
                        NO-SHOW WALKOVER IN: {noShow}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="py-10 text-center text-sm text-slate-400">
                    Waiting for next match assignment
                  </div>
                )}

                {slot.nextQueued && (
                  <div className="mt-4 border-t border-slate-700/70 pt-2 text-[11px] text-slate-300">
                    NEXT: {slot.nextQueued.p1Name} vs {slot.nextQueued.p2Name}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      </main>
    </div>
  );
}
