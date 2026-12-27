"use client";

import React, { useEffect, useState } from "react";
import { AppNav } from "@/components/AppNav";
import { useTournament } from "@/components/TournamentContext";
import type { StoredMatch } from "@/lib/tournament-store";
import { TOURNAMENT_LEVEL_LABELS } from "@/lib/tournament-types";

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
  const { activeSlug, activeTournament } = useTournament();
  const [connected, setConnected] = useState(false);
  const [tables, setTables] = useState<TableSlot[]>([]);
  const [venue, setVenue] = useState("");
  const [organiser, setOrganiser] = useState("");
  const [tournamentName, setTournamentName] = useState("");
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    if (!activeSlug) return;
    setTables([]);
    setTournamentName(activeTournament?.name ?? "");
    setVenue(activeTournament?.venue ?? "");
    setOrganiser(activeTournament?.organiser ?? "");

    const encoded = encodeURIComponent(activeSlug);
    const es = new EventSource(`/api/v1/tournaments/${encoded}/stream`);

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    const refreshFromApi = async () => {
      try {
        const res = await fetch(`/api/v1/tournaments/${encoded}/matches`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          tournament: { name: string; venue: string; organiser?: string };
          tables: TableSlot[];
        };
        setTournamentName(data.tournament.name);
        setVenue(data.tournament.venue);
        setOrganiser(data.tournament.organiser ?? "");
        setTables(data.tables);
      } catch {
        // Ignore transient fetch errors
      }
    };

    es.addEventListener("snapshot", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        tournament: { name: string; venue: string; organiser?: string };
        tables: TableSlot[];
      };
      setTournamentName(data.tournament.name);
      setVenue(data.tournament.venue);
      setOrganiser(data.tournament.organiser ?? "");
      setTables(data.tables);
    });

    for (const evt of ["match.updated", "rubber.updated", "table.called", "timer.updated"]) {
      es.addEventListener(evt, () => void refreshFromApi());
    }

    return () => es.close();
  }, [activeSlug, activeTournament?.name, activeTournament?.venue, activeTournament?.organiser]);

  const displayTitle = tournamentName || activeTournament?.name || "Live Courtboard";
  const displaySubtitle = [organiser || activeTournament?.organiser, venue || activeTournament?.venue]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <AppNav online={connected} />
      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-5">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-emerald-400">
              <span>Live Courtboard</span>
              {activeTournament && (
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] tracking-wider text-slate-300">
                  {TOURNAMENT_LEVEL_LABELS[activeTournament.level]}
                </span>
              )}
            </div>
            <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
              {displayTitle}
            </h1>
            {displaySubtitle && (
              <p className="mt-0.5 text-xs text-slate-400">{displaySubtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-3 text-sm tabular-nums">
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                connected
                  ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/30"
                  : "bg-amber-500/15 text-amber-300 ring-1 ring-amber-400/30"
              }`}
            >
              {connected ? "LIVE STREAM" : "RECONNECTING..."}
            </span>
          </div>
        </header>

        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tables.map((slot) => {
            const m = slot.active;
            const knockup = formatCountdown(m?.knockupEndsAt, nowMs);
            const noshow = formatCountdown(m?.walkoverDeadlineAt, nowMs);
            return (
              <article
                key={slot.tableNo}
                className={`flex flex-col justify-between rounded-2xl border p-5 transition ${
                  m?.status === "ON_COURT"
                    ? "border-emerald-500/50 bg-slate-900"
                    : m?.status === "CALLED"
                      ? "border-amber-500/50 bg-slate-900"
                      : "border-slate-800 bg-slate-900/60"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div className="text-lg font-black tracking-wide text-slate-100 tabular-nums">
                      TABLE {slot.tableNo}
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                        m?.status === "ON_COURT"
                          ? "bg-emerald-500 text-slate-950"
                          : m?.status === "CALLED"
                            ? "bg-amber-400 text-slate-950"
                            : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {m?.status ?? "FREE"}
                    </span>
                  </div>

                  {m ? (
                    <div className="mt-4 space-y-2.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        {m.categoryName} · {m.roundLabel}
                      </div>
                      <div className="space-y-1.5 text-base font-bold text-white">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate">{m.p1Name}</span>
                          <span className="shrink-0 text-xs font-normal text-slate-400">
                            {m.p1Club}
                          </span>
                        </div>
                        <div className="text-[10px] font-semibold uppercase text-slate-500">vs</div>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate">{m.p2Name}</span>
                          <span className="shrink-0 text-xs font-normal text-slate-400">
                            {m.p2Club}
                          </span>
                        </div>
                      </div>
                      {m.rawScore && (
                        <div className="rounded-xl bg-slate-950 px-3 py-1.5 font-mono text-sm font-bold text-emerald-300 tabular-nums">
                          {m.rawScore}
                        </div>
                      )}
                      {knockup && (
                        <div className="flex items-center justify-between rounded-xl bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 tabular-nums ring-1 ring-indigo-400/20">
                          <span>Knock-up Timer</span>
                          <span className="font-mono text-sm">{knockup}</span>
                        </div>
                      )}
                      {noshow && (
                        <div className="flex items-center justify-between rounded-xl bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 tabular-nums ring-1 ring-amber-400/20">
                          <span>No-Show Call</span>
                          <span className="font-mono text-sm">{noshow}</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="py-10 text-center text-sm text-slate-600">
                      Available — awaiting next call
                    </div>
                  )}
                </div>

                {slot.nextQueued && (
                  <div className="mt-4 border-t border-slate-800 pt-3 text-[11px] text-slate-400">
                    <span className="font-semibold uppercase text-slate-500">Up Next: </span>
                    <span className="text-slate-200">
                      {slot.nextQueued.p1Name} vs {slot.nextQueued.p2Name}
                    </span>{" "}
                    <span>({slot.nextQueued.categoryName})</span>
                  </div>
                )}
              </article>
            );
          })}
        </section>
      </main>
    </div>
  );
}
