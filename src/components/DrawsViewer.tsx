"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Award, Filter, Layers, Printer, RefreshCw, Search, Trophy, Users } from "lucide-react";

interface DrawCategorySummary {
  id: string;
  code: string;
  name: string;
  eventKind: "SINGLES" | "DOUBLES" | "TEAM";
  activeEntries: number;
  seededEntries: number;
  groupMatches: number;
  koMatches: number;
  directSeeds: number;
}

interface DrawMatchCard {
  id: string;
  stage: string;
  roundNum: number;
  roundLabel: string;
  drawRef: string;
  tableNo: number | null;
  scheduledTime: string | null;
  status: string;
  rawScore: string | null;
  p1Name: string;
  p1Club: string;
  p1Seed: number | null;
  p2Name: string;
  p2Club: string;
  p2Seed: number | null;
  p1Games: number;
  p2Games: number;
  winnerSide: number | null;
  nextMatchId: string | null;
  nextSide: string | null;
}

interface DrawStandingRow {
  name: string;
  club: string;
  seed: number | null;
  played: number;
  won: number;
  lost: number;
  gamesFor: number;
  gamesAgainst: number;
  gameRatio: number;
  pointsFor: number;
  pointsAgainst: number;
  pointsRatio: number;
  standingsPts: number;
  position: number;
  qualTag: string | null;
}

interface DrawGroupView {
  id: string;
  groupNum: number;
  groupLetter: string;
  stage: string;
  qualifiersCount: number;
  standings: DrawStandingRow[];
  matches: DrawMatchCard[];
}

interface DrawRoundView {
  roundNum: number;
  roundLabel: string;
  matches: DrawMatchCard[];
}

interface DrawTeamTieView {
  tieId: string;
  stage: string;
  roundLabel: string;
  teamAName: string;
  teamXName: string;
  score: string;
  status: string;
  tableNo: number | null;
  lineupAStatus: string;
  lineupXStatus: string;
  rubbers: Array<{
    code: string;
    label: string;
    rawScore: string | null;
    status: string;
    isDead: boolean;
    winnerSide: number | null;
  }>;
}

interface DrawsPayload {
  tournament: {
    slug: string;
    name: string;
    mode: string;
    venue: string;
    tablesCount: number;
  };
  categories: DrawCategorySummary[];
  selectedCategory: DrawCategorySummary | null;
  directSeeds: Array<{ id: string; name: string; club: string; seed: number | null }>;
  groups: DrawGroupView[];
  bracketRounds: DrawRoundView[];
  teamTies: DrawTeamTieView[];
}

type StageTab = "GROUPS" | "KO" | "TEAM";

const STATUS_BADGE: Record<string, string> = {
  DONE: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  WALKOVER: "bg-amber-50 text-amber-700 ring-amber-600/20",
  RETIRED: "bg-amber-50 text-amber-700 ring-amber-600/20",
  ON_COURT: "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
  CALLED: "bg-sky-50 text-sky-700 ring-sky-600/20",
  QUEUED: "bg-slate-100 text-slate-700 ring-slate-300/60",
  WAITING: "bg-slate-50 text-slate-500 ring-slate-200",
  BYE: "bg-slate-50 text-slate-400 ring-slate-200",
};

function formatStatusLabel(status: string): string {
  switch (status) {
    case "ON_COURT":
      return "On Court";
    case "QUEUED":
      return "Queued";
    case "WAITING":
      return "Waiting";
    case "CALLED":
      return "Called";
    case "DONE":
      return "Done";
    case "WALKOVER":
      return "Walkover";
    case "RETIRED":
      return "Retired";
    case "BYE":
      return "BYE";
    default:
      return status;
  }
}

export function DrawsViewer({
  activeSlug,
  selectedCategoryName,
  refreshKey = 0,
  onSelectCategory,
}: {
  activeSlug: string;
  selectedCategoryName?: string;
  refreshKey?: number;
  onSelectCategory?: (name: string) => void;
}) {
  const [data, setData] = useState<DrawsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [stageTab, setStageTab] = useState<StageTab>("GROUPS");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const loadDraws = useCallback(
    async (slug: string, cat?: string) => {
      if (!slug) {
        setLoading(false);
        return;
      }
      const cacheKey = `tt-draws-cache:${slug}:${cat ?? "default"}`;
      let hadCached = false;
      try {
        const cached = localStorage.getItem(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached) as DrawsPayload;
          if (parsed && parsed.tournament?.slug === slug) {
            setData(parsed);
            setLoading(false);
            hadCached = true;
          }
        }
      } catch {
        // Ignore storage errors
      }
      if (!hadCached) setLoading(true);

      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const qs = cat ? `?category=${encodeURIComponent(cat)}` : "";
        const res = await fetch(`/api/v1/tournaments/${encodeURIComponent(slug)}/draws${qs}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          setError(body.error ?? `Failed to load draws (HTTP ${res.status}).`);
          return;
        }
        const payload = (await res.json()) as DrawsPayload;
        setData(payload);
        setError("");
        try {
          localStorage.setItem(cacheKey, JSON.stringify(payload));
        } catch {
          // Ignore quota errors
        }
        // Smart default stage tab when switching categories
        if (payload.groups.length === 0 && payload.bracketRounds.length > 0) {
          setStageTab("KO");
        } else if (payload.groups.length === 0 && payload.teamTies.length > 0) {
          setStageTab("TEAM");
        } else if (payload.groups.length > 0 && stageTab === "TEAM" && payload.teamTies.length === 0) {
          setStageTab("GROUPS");
        }
      } catch (err) {
        const isTimeout = (err as { name?: string })?.name === "AbortError";
        setError(
          isTimeout
            ? "Timed out loading draws — tap Retry."
            : err instanceof Error
              ? err.message
              : "Network error loading draws.",
        );
      } finally {
        window.clearTimeout(timer);
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    void loadDraws(activeSlug, selectedCategoryName || undefined);
  }, [activeSlug, selectedCategoryName, refreshKey, loadDraws]);

  const query = searchQuery.trim().toLowerCase();
  const matchFilter = useCallback(
    (m: DrawMatchCard) => {
      if (statusFilter !== "ALL" && m.status !== statusFilter) return false;
      if (!query) return true;
      return (
        m.id.toLowerCase().includes(query) ||
        m.p1Name.toLowerCase().includes(query) ||
        m.p2Name.toLowerCase().includes(query) ||
        m.p1Club.toLowerCase().includes(query) ||
        m.p2Club.toLowerCase().includes(query) ||
        (m.tableNo != null && `table ${m.tableNo}`.includes(query))
      );
    },
    [query, statusFilter],
  );

  const filteredGroups = useMemo(() => {
    if (!data) return [];
    if (!query && statusFilter === "ALL") return data.groups;
    return data.groups
      .map((g) => {
        const matches = g.matches.filter(matchFilter);
        const standingHit =
          query.length > 0 &&
          g.standings.some(
            (s) => s.name.toLowerCase().includes(query) || s.club.toLowerCase().includes(query),
          );
        if (matches.length === 0 && !standingHit) return null;
        return { ...g, matches };
      })
      .filter((x): x is DrawGroupView => x !== null);
  }, [data, matchFilter, query, statusFilter]);

  const filteredRounds = useMemo(() => {
    if (!data) return [];
    return data.bracketRounds
      .map((r) => ({ ...r, matches: r.matches.filter(matchFilter) }))
      .filter((r) => r.matches.length > 0);
  }, [data, matchFilter]);

  const renderMatchCard = (m: DrawMatchCard) => (
    <div
      key={m.id}
      className="rounded-xl border border-slate-200 bg-white p-2.5 text-xs shadow-2xs transition hover:border-slate-300"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-bold text-slate-600">{m.id}</span>
        <div className="flex items-center gap-1.5">
          {m.tableNo != null && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 tabular-nums">
              T{m.tableNo}
            </span>
          )}
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${
              STATUS_BADGE[m.status] ?? "bg-slate-100 text-slate-600 ring-slate-200"
            }`}
          >
            {formatStatusLabel(m.status)}
          </span>
        </div>
      </div>

      <div className="space-y-1">
        <div
          className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 ${
            m.winnerSide === 1 ? "bg-emerald-50 font-semibold text-emerald-950" : "bg-slate-50/70 text-slate-800"
          }`}
        >
          <div className="min-w-0 truncate">
            {m.p1Seed != null && (
              <span className="mr-1 font-mono text-[10px] font-bold text-indigo-600">#{m.p1Seed}</span>
            )}
            <span>{m.p1Name}</span>
            {m.p1Club && <span className="ml-1.5 text-[10px] text-slate-400">{m.p1Club}</span>}
          </div>
          <span className="shrink-0 font-mono text-[11px] font-bold tabular-nums">
            {m.status === "DONE" || m.status === "WALKOVER" ? m.p1Games : ""}
          </span>
        </div>
        <div
          className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 ${
            m.winnerSide === 2 ? "bg-emerald-50 font-semibold text-emerald-950" : "bg-slate-50/70 text-slate-800"
          }`}
        >
          <div className="min-w-0 truncate">
            {m.p2Seed != null && (
              <span className="mr-1 font-mono text-[10px] font-bold text-indigo-600">#{m.p2Seed}</span>
            )}
            <span>{m.p2Name}</span>
            {m.p2Club && <span className="ml-1.5 text-[10px] text-slate-400">{m.p2Club}</span>}
          </div>
          <span className="shrink-0 font-mono text-[11px] font-bold tabular-nums">
            {m.status === "DONE" || m.status === "WALKOVER" ? m.p2Games : ""}
          </span>
        </div>
      </div>

      {(m.rawScore || m.nextMatchId) && (
        <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-500">
          <span className="font-mono truncate">{m.rawScore ?? ""}</span>
          {m.nextMatchId && (
            <span className="shrink-0 font-mono text-slate-400">
              → {m.nextMatchId}
            </span>
          )}
        </div>
      )}
    </div>
  );

  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <Trophy className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Draws &amp; Brackets</h2>
            <p className="text-[11px] text-slate-500">
              {data?.selectedCategory
                ? `${data.selectedCategory.name} · ${data.selectedCategory.activeEntries} active · ${data.selectedCategory.seededEntries} seeded`
                : `Live view for ${activeSlug}`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {data && data.categories.length > 0 && (
            <select
              aria-label="Draws category"
              value={data.selectedCategory?.name ?? ""}
              onChange={(e) => {
                const next = e.target.value;
                onSelectCategory?.(next);
                void loadDraws(activeSlug, next);
              }}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
            >
              {data.categories.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name} ({c.groupMatches}G · {c.koMatches}KO)
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void loadDraws(activeSlug, selectedCategoryName || undefined)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="no-print inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-3 w-3" /> Print
          </button>
        </div>
      </div>

      {/* Stage Switcher + Search & Status Filter */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex gap-1 rounded-xl bg-slate-100 p-1 text-[11px] font-semibold">
          {(
            [
              { id: "GROUPS" as const, label: `Groups (${data?.groups.length ?? 0})`, icon: Layers },
              { id: "KO" as const, label: `Knockout (${data?.bracketRounds.reduce((s, r) => s + r.matches.length, 0) ?? 0})`, icon: Trophy },
              { id: "TEAM" as const, label: `Team Ties (${data?.teamTies.length ?? 0})`, icon: Users },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = stageTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStageTab(tab.id)}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition ${
                  active ? "bg-white text-indigo-700 shadow-2xs" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Icon className="h-3 w-3" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search player, club, table..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="inline-flex items-center gap-1">
            <Filter className="h-3.5 w-3.5 text-slate-400" />
            <select
              aria-label="Filter match status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs outline-none focus:border-indigo-500"
            >
              <option value="ALL">All Statuses</option>
              <option value="ON_COURT">On Court</option>
              <option value="CALLED">Called</option>
              <option value="QUEUED">Queued</option>
              <option value="WAITING">Waiting</option>
              <option value="DONE">Done</option>
              <option value="WALKOVER">Walkover</option>
              <option value="BYE">BYE</option>
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => void loadDraws(activeSlug, selectedCategoryName || undefined)}
            className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
          >
            Retry
          </button>
        </div>
      )}

      {loading && !data && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-40 animate-pulse rounded-xl bg-slate-100" />
          ))}
        </div>
      )}

      {/* Direct KO Seeds Strip */}
      {data && data.directSeeds.length > 0 && stageTab === "KO" && (
        <div className="mt-3 rounded-xl border border-indigo-100 bg-indigo-50/60 px-3.5 py-2.5 text-xs">
          <div className="mb-1.5 flex items-center gap-1.5 font-bold text-indigo-900">
            <Award className="h-3.5 w-3.5 text-indigo-600" />
            Direct KO Seeds ({data.directSeeds.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {data.directSeeds.map((ds) => (
              <span
                key={ds.id}
                className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-0.5 text-[11px] font-medium text-slate-800 ring-1 ring-indigo-200/70"
              >
                <span className="font-mono font-bold text-indigo-600">#{ds.seed ?? "?"}</span>
                <span>{ds.name}</span>
                {ds.club && <span className="text-[10px] text-slate-400">({ds.club})</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* GROUPS TAB */}
      {data && stageTab === "GROUPS" && (
        <div className="mt-4">
          {filteredGroups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
              No group stage tables found for this category yet. Click <strong>1. Generate Stage 1 Groups</strong> above to create them.
            </div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {filteredGroups.map((g) => (
                <div key={g.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-bold text-slate-900">
                      Group {g.groupLetter || g.groupNum}
                    </h3>
                    <span className="text-[10px] font-medium text-slate-500">
                      Top {g.qualifiersCount} qualify
                    </span>
                  </div>

                  {g.standings.length > 0 && (
                    <div className="mb-3 overflow-x-auto rounded-lg border border-slate-200 bg-white">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-slate-50 text-[10px] font-semibold uppercase text-slate-500">
                          <tr>
                            <th className="px-2 py-1.5">#</th>
                            <th className="px-2 py-1.5">Player / Unit</th>
                            <th className="px-2 py-1.5 text-center">P</th>
                            <th className="px-2 py-1.5 text-center">W-L</th>
                            <th className="px-2 py-1.5 text-center">G</th>
                            <th className="px-2 py-1.5 text-center">Pts</th>
                            <th className="px-2 py-1.5 text-right">Qual</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {g.standings.map((s, idx) => (
                            <tr key={`${s.name}-${idx}`} className={s.qualTag ? "bg-emerald-50/40" : ""}>
                              <td className="px-2 py-1 font-mono text-slate-500 tabular-nums">{s.position}</td>
                              <td className="px-2 py-1">
                                <span className="font-medium text-slate-900">
                                  {s.seed != null && (
                                    <span className="mr-1 font-mono text-[10px] text-indigo-600">#{s.seed}</span>
                                  )}
                                  {s.name}
                                </span>
                                {s.club && <span className="ml-1 text-[10px] text-slate-400">{s.club}</span>}
                              </td>
                              <td className="px-2 py-1 text-center tabular-nums">{s.played}</td>
                              <td className="px-2 py-1 text-center tabular-nums">
                                {s.won}-{s.lost}
                              </td>
                              <td className="px-2 py-1 text-center tabular-nums">
                                {s.gamesFor}:{s.gamesAgainst}
                              </td>
                              <td className="px-2 py-1 text-center font-semibold tabular-nums">
                                {s.standingsPts}
                              </td>
                              <td className="px-2 py-1 text-right">
                                {s.qualTag && (
                                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800">
                                    {s.qualTag}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="grid gap-2 sm:grid-cols-2">
                    {g.matches.map(renderMatchCard)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* KNOCKOUT TAB */}
      {data && stageTab === "KO" && (
        <div className="mt-4">
          {filteredRounds.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
              No knockout bracket matches found. Click <strong>2. Promote Groups → KO Draw</strong> above to generate the bracket.
            </div>
          ) : (
            <div className="flex gap-3 overflow-x-auto pb-2">
              {filteredRounds.map((round) => (
                <div key={`${round.roundNum}-${round.roundLabel}`} className="w-64 shrink-0 space-y-2">
                  <div className="rounded-lg bg-slate-100 px-3 py-1.5 text-center text-[11px] font-bold text-slate-800">
                    {round.roundLabel} ({round.matches.length})
                  </div>
                  <div className="space-y-2">
                    {round.matches.map(renderMatchCard)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TEAM TIES TAB */}
      {data && stageTab === "TEAM" && (
        <div className="mt-4">
          {data.teamTies.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
              No team ties found for this category.
            </div>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {data.teamTies.map((tie) => (
                <div key={tie.tieId} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-slate-800">{tie.tieId}</span>
                    <span className="text-[11px] font-semibold text-slate-600">
                      {tie.roundLabel} · {tie.tableNo ? `T${tie.tableNo}` : "Unassigned"}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between font-semibold text-slate-900">
                    <span>{tie.teamAName} vs {tie.teamXName}</span>
                    <span className="font-mono tabular-nums">{tie.score}</span>
                  </div>
                  <div className="mt-1.5 flex gap-2 text-[10px] text-slate-500">
                    <span>Lineup A: {tie.lineupAStatus}</span>
                    <span>Lineup X: {tie.lineupXStatus}</span>
                  </div>
                  {tie.rubbers.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {tie.rubbers.map((rb) => (
                        <div key={rb.code} className="flex items-center justify-between rounded bg-white px-2 py-1 text-[11px]">
                          <span>
                            <strong className="font-mono">{rb.code}</strong> {rb.label}
                          </span>
                          <span className={rb.isDead ? "font-bold text-slate-400" : "font-mono text-slate-700"}>
                            {rb.isDead ? "DEAD" : (rb.rawScore ?? formatStatusLabel(rb.status))}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
