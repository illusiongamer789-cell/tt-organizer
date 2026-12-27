"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AppNav } from "@/components/AppNav";
import { StaffAuthGate, type ActiveStaffAuth } from "@/components/StaffAuthGate";
import { useTournament } from "@/components/TournamentContext";
import { useToast } from "@/components/ToastContext";
import { staffFetch } from "@/lib/supabase-client";
import { DrawsViewer } from "@/components/DrawsViewer";
import { AlertTriangle, Check, Code2, Copy, RefreshCw, Send, Wrench } from "lucide-react";

interface CategoryOption {
  id: string;
  code: string;
  name: string;
  eventKind: "SINGLES" | "DOUBLES" | "TEAM";
  gender: "MALE" | "FEMALE" | "MIXED" | "ALL";
  activeEntries: number;
  totalEntries: number;
  seededEntries: number;
  teamsCount: number;
  matchesCount: number;
}

function getParticipantCount(c: CategoryOption, mode: string): number {
  return mode === "TEAM" || c.eventKind === "TEAM" ? c.teamsCount || c.activeEntries : c.activeEntries;
}

function formatCategoryLabel(c: CategoryOption, mode: string): string {
  const isTeam = mode === "TEAM" || c.eventKind === "TEAM";
  const count = getParticipantCount(c, mode);
  const unit = isTeam ? (count === 1 ? "team" : "teams") : count === 1 ? "entry" : "entries";
  const seedInfo = !isTeam && c.seededEntries > 0 ? `, ${c.seededEntries} seeded` : "";
  return `${c.name} (${count} ${unit}${seedInfo})`;
}

function RefereeWorkspace({ auth }: { auth: ActiveStaffAuth }) {
  const { activeSlug, activeTournament, withTournamentQuery } = useTournament();
  const { pushToast } = useToast();

  const [bulkText, setBulkText] = useState("MS-R1-M1 | 11-7, 11-5, 11-8\nMS-R1-M2 | 3-1");
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [tournamentMode, setTournamentMode] = useState<string>(
    activeTournament?.mode ?? "GROUPS_TO_KO",
  );
  const [loadingCats, setLoadingCats] = useState<boolean>(true);
  const [catsError, setCatsError] = useState<string>("");
  const [selectedCategory, setSelectedCategory] = useState<string>("");
  const [drawsRefreshKey, setDrawsRefreshKey] = useState<number>(0);
  const [output, setOutput] = useState<string>("");
  const [whatsapp, setWhatsapp] = useState<string>("");
  const [copied, setCopied] = useState(false);

  const loadCategories = useCallback(
    async (slug: string) => {
      if (!slug) {
        setLoadingCats(false);
        return;
      }
      const cacheKey = `tt-cats-cache:${slug}`;
      let hadCached = false;
      try {
        const cached = localStorage.getItem(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached) as { mode?: string; categories?: CategoryOption[] };
          const list = Array.isArray(parsed.categories) ? parsed.categories : [];
          if (list.length > 0) {
            const mode = parsed.mode ?? activeTournament?.mode ?? "GROUPS_TO_KO";
            setTournamentMode(mode);
            setCategories(list);
            const firstEligible = list.find((c) => getParticipantCount(c, mode) >= 2);
            setSelectedCategory((prev) =>
              prev && list.some((c) => c.name === prev) ? prev : (firstEligible?.name ?? list[0]?.name ?? ""),
            );
            setLoadingCats(false);
            hadCached = true;
          }
        }
      } catch {
        // Ignore storage errors
      }
      if (!hadCached) setLoadingCats(true);

      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await fetch(`/api/v1/tournaments/${encodeURIComponent(slug)}/categories`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          setCatsError(err.error ?? `Failed to load categories (HTTP ${res.status}).`);
          if (!hadCached) setCategories([]);
          return;
        }
        const data = (await res.json()) as {
          mode?: string;
          categories?: CategoryOption[];
        };
        const mode = data.mode ?? activeTournament?.mode ?? "GROUPS_TO_KO";
        const list = Array.isArray(data.categories) ? data.categories : [];
        setTournamentMode(mode);
        setCategories(list);
        setCatsError("");
        try {
          localStorage.setItem(cacheKey, JSON.stringify({ mode, categories: list }));
        } catch {
          // Ignore quota errors
        }

        const firstEligible = list.find((c) => getParticipantCount(c, mode) >= 2);
        setSelectedCategory((prev) => {
          if (prev && list.some((c) => c.name === prev && getParticipantCount(c, mode) >= 2)) {
            return prev;
          }
          return firstEligible?.name ?? list[0]?.name ?? "";
        });
      } catch (err) {
        const isTimeout = (err as { name?: string })?.name === "AbortError";
        setCatsError(
          isTimeout
            ? "Timed out loading categories — tap Retry."
            : err instanceof Error
              ? err.message
              : "Network error loading categories.",
        );
      } finally {
        window.clearTimeout(timer);
        setLoadingCats(false);
      }
    },
    [activeTournament?.mode],
  );

  useEffect(() => {
    setSelectedCategory("");
    setCatsError("");
    void loadCategories(activeSlug);
  }, [activeSlug, loadCategories]);

  const eligibleCategories = useMemo(
    () => categories.filter((c) => getParticipantCount(c, tournamentMode) >= 2),
    [categories, tournamentMode],
  );

  const activeCategoryObj = useMemo(
    () => categories.find((c) => c.name === selectedCategory) ?? null,
    [categories, selectedCategory],
  );

  const selectedCount = activeCategoryObj
    ? getParticipantCount(activeCategoryObj, tournamentMode)
    : 0;
  const canGenerateForSelected = Boolean(selectedCategory) && selectedCount >= 2;

  const runBulkScore = async () => {
    const scores = bulkText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [matchId, rawScore] = line.split(/[|,]/).map((s) => s.trim());
        return { matchId: matchId ?? "", rawScore: rawScore ?? "" };
      });
    try {
      const res = await staffFetch(
        "/api/v1/matches/bulk-score",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tournamentId: activeSlug, scores }),
        },
        { getHeaders: auth.getAuthHeaders },
      );
      const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      setOutput(JSON.stringify(data, null, 2));
      pushToast({
        variant: res.ok ? "success" : "error",
        title: res.ok ? "Bulk scores processed" : `Bulk score error (HTTP ${res.status})`,
        message: data.error,
      });
      if (res.ok) {
        setDrawsRefreshKey((k) => k + 1);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network error.";
      setOutput(JSON.stringify({ error: msg }, null, 2));
      pushToast({ variant: "error", title: "Bulk score failed", message: msg });
    }
  };

  const triggerAction = async (url: string, body: Record<string, unknown>, label: string) => {
    try {
      const res = await staffFetch(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tournamentId: activeSlug, ...body }),
        },
        { getHeaders: auth.getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as {
        whatsappMarkdown?: string;
        error?: string;
      };
      setOutput(JSON.stringify(data, null, 2));
      if (data.whatsappMarkdown) setWhatsapp(data.whatsappMarkdown);
      pushToast({
        variant: res.ok ? "success" : "error",
        title: res.ok ? `${label} complete` : `${label} failed (HTTP ${res.status})`,
        message: data.error,
      });
      if (res.ok) {
        void loadCategories(activeSlug);
        setDrawsRefreshKey((k) => k + 1);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network error.";
      setOutput(JSON.stringify({ error: msg }, null, 2));
      pushToast({ variant: "error", title: `${label} failed`, message: msg });
    }
  };

  const copyWhatsapp = async () => {
    await navigator.clipboard.writeText(whatsapp);
    setCopied(true);
    pushToast({ variant: "success", title: "Copied WhatsApp bulletin" });
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
        <h1 className="text-lg font-extrabold tracking-tight text-slate-900">
          Chief Referee Desk
        </h1>
        <p className="text-xs text-slate-500">
          {activeTournament?.name ?? activeSlug} · Bulk score entry · Draw link repair · Group → KO promotion · Press bulletin
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <h2 className="text-sm font-bold text-slate-900">Bulk Score Entry</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            One match per line: <code className="rounded bg-slate-100 px-1.5 py-0.5">MATCH_ID | SCORE</code>
          </p>
          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            className="mt-3 h-40 w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
          />
          <button
            type="button"
            onClick={() => void runBulkScore()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
          >
            <Send className="h-3.5 w-3.5" /> Submit Bulk Scores
          </button>
        </section>

        <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <h2 className="text-sm font-bold text-slate-900">Draw Pipeline &amp; Team Promotion</h2>

          <label className="block text-xs font-medium text-slate-700">
            Target Category
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              disabled={loadingCats || categories.length === 0}
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60"
            >
              {loadingCats && <option value="">Loading categories...</option>}
              {!loadingCats && categories.length === 0 && (
                <option value="">No categories configured</option>
              )}
              {!loadingCats &&
                categories.map((cat) => (
                  <option key={cat.id} value={cat.name}>
                    {formatCategoryLabel(cat, tournamentMode)}
                  </option>
                ))}
            </select>
          </label>

          {catsError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
              <span className="inline-flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {catsError}
              </span>
              <button
                type="button"
                onClick={() => void loadCategories(activeSlug)}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
              >
                <RefreshCw className="h-3 w-3" /> Retry
              </button>
            </div>
          )}

          {!loadingCats && !catsError && eligibleCategories.length === 0 && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div>
                <div className="font-semibold">
                  No categories have at least 2 active entries yet
                </div>
                <p className="mt-0.5 text-[11px] text-amber-800">
                  Import and commit player entries (or register players) for{" "}
                  <span className="font-mono">{activeSlug}</span> on the{" "}
                  <Link
                    href={withTournamentQuery("/")}
                    className="font-semibold underline hover:text-amber-950"
                  >
                    Control Desk
                  </Link>{" "}
                  before generating groups or knockout draws.
                </p>
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              disabled={!canGenerateForSelected}
              onClick={() =>
                void triggerAction(
                  `/api/v1/categories/${encodeURIComponent(selectedCategory)}/groups/generate`,
                  { groupSize: 4, qualifiersPerGroup: 2 },
                  "Stage 1 groups",
                )
              }
              className="rounded-xl bg-indigo-600 px-3 py-2 font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-45"
            >
              1. Generate Stage 1 Groups
            </button>
            <button
              type="button"
              disabled={!canGenerateForSelected}
              onClick={() =>
                void triggerAction(
                  `/api/v1/categories/${encodeURIComponent(selectedCategory)}/draws/generate`,
                  { qualifiersPerGroup: 2, playThirdPlace: true },
                  "KO promotion",
                )
              }
              className="rounded-xl bg-emerald-600 px-3 py-2 font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45"
            >
              2. Promote Groups → KO Draw
            </button>
            <button
              type="button"
              disabled={!selectedCategory}
              onClick={() =>
                void triggerAction(
                  `/api/v1/categories/${encodeURIComponent(selectedCategory)}/draws/repair`,
                  {},
                  "Link repair",
                )
              }
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Wrench className="h-3.5 w-3.5" /> Repair Draw Links
            </button>
          </div>

          <div className="border-t border-slate-100 pt-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-800">Press Results &amp; WhatsApp Bulletin</h3>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void triggerAction(
                      `/api/v1/tournaments/${encodeURIComponent(activeSlug)}/press-results/generate`,
                      {},
                      "Bulletin generation",
                    )
                  }
                  className="rounded-xl border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  Generate
                </button>
                <button
                  type="button"
                  disabled={!whatsapp}
                  onClick={() => void copyWhatsapp()}
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-40"
                >
                  {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
            <textarea
              readOnly
              value={whatsapp}
              placeholder="Click Generate to preview newspaper & WhatsApp bulletin..."
              className="mt-2 h-24 w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs outline-none"
            />
          </div>
        </section>
      </div>

      <DrawsViewer
        activeSlug={activeSlug}
        selectedCategoryName={selectedCategory}
        refreshKey={drawsRefreshKey}
        onSelectCategory={(catName) => setSelectedCategory(catName)}
      />

      {output && (
        <details className="rounded-2xl border border-slate-200 bg-slate-50 shadow-xs">
          <summary className="flex cursor-pointer items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-slate-600 hover:text-slate-900">
            <Code2 className="h-3.5 w-3.5" /> Raw API Response
          </summary>
          <pre className="max-h-64 overflow-auto rounded-b-2xl bg-slate-900 p-4 font-mono text-xs text-slate-100">
            {output}
          </pre>
        </details>
      )}
    </main>
  );
}

export default function RefereeDeskPage() {
  return (
    <div className="min-h-screen bg-slate-50">
      <AppNav />
      <StaffAuthGate
        title="Chief Referee Sign-In"
        allowedRoles={["CHIEF_REFEREE", "DIRECTOR"]}
        defaultDevRole="CHIEF_REFEREE"
      >
        {(auth) => <RefereeWorkspace auth={auth} />}
      </StaffAuthGate>
    </div>
  );
}
