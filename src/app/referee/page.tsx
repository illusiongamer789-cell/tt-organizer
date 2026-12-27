"use client";

import React, { useState } from "react";
import { AppNav } from "@/components/AppNav";
import { StaffAuthGate, type ActiveStaffAuth } from "@/components/StaffAuthGate";
import { useTournament } from "@/components/TournamentContext";
import { useToast } from "@/components/ToastContext";
import { staffFetch } from "@/lib/supabase-client";
import { Check, Copy, Send, Wrench } from "lucide-react";

function RefereeWorkspace({ auth }: { auth: ActiveStaffAuth }) {
  const { activeSlug, activeTournament } = useTournament();
  const { pushToast } = useToast();

  const [bulkText, setBulkText] = useState("MS-R1-M1 | 11-7, 11-5, 11-8\nMS-R1-M2 | 3-1");
  const [categoryId, setCategoryId] = useState("Men's Team");
  const [output, setOutput] = useState<string>("");
  const [whatsapp, setWhatsapp] = useState<string>("");
  const [copied, setCopied] = useState(false);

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
            <input
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
            />
          </label>
          <div className="flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              onClick={() =>
                void triggerAction(
                  `/api/v1/categories/${encodeURIComponent(categoryId)}/groups/generate`,
                  { groupSize: 4, qualifiersPerGroup: 2 },
                  "Stage 1 groups",
                )
              }
              className="rounded-xl bg-indigo-600 px-3 py-2 font-semibold text-white transition hover:bg-indigo-700"
            >
              1. Generate Stage 1 Groups
            </button>
            <button
              type="button"
              onClick={() =>
                void triggerAction(
                  `/api/v1/categories/${encodeURIComponent(categoryId)}/draws/generate`,
                  { qualifiersPerGroup: 2, playThirdPlace: true },
                  "KO promotion",
                )
              }
              className="rounded-xl bg-emerald-600 px-3 py-2 font-semibold text-white transition hover:bg-emerald-700"
            >
              2. Promote Groups → KO Draw
            </button>
            <button
              type="button"
              onClick={() =>
                void triggerAction(
                  `/api/v1/categories/${encodeURIComponent(categoryId)}/draws/repair`,
                  {},
                  "Link repair",
                )
              }
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 font-semibold text-slate-700 transition hover:bg-slate-50"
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

      {output && (
        <section className="rounded-2xl border border-slate-200 bg-slate-900 p-4 text-slate-100 shadow-xs">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            API Response
          </div>
          <pre className="max-h-64 overflow-auto font-mono text-xs">{output}</pre>
        </section>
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
