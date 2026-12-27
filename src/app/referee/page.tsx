"use client";

import React, { useState } from "react";
import { AppNav } from "@/components/AppNav";
import { StaffAuthGate, type ActiveStaffAuth } from "@/components/StaffAuthGate";
import { staffFetch } from "@/lib/supabase-client";
import { Wrench, Send, Copy, Check } from "lucide-react";

const TOURNAMENT_ID = "bdttc-2026";

function RefereeWorkspace({ auth }: { auth: ActiveStaffAuth }) {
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
          body: JSON.stringify({ tournamentId: TOURNAMENT_ID, scores }),
        },
        { getHeaders: auth.getAuthHeaders },
      );
      setOutput(JSON.stringify(await res.json().catch(() => ({ error: `HTTP ${res.status}` })), null, 2));
    } catch (err) {
      setOutput(JSON.stringify({ error: err instanceof Error ? err.message : "Network error." }, null, 2));
    }
  };

  const triggerAction = async (url: string, body: Record<string, unknown>) => {
    try {
      const res = await staffFetch(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tournamentId: TOURNAMENT_ID, ...body }),
        },
        { getHeaders: auth.getAuthHeaders },
      );
      const data = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as {
        whatsappMarkdown?: string;
      };
      setOutput(JSON.stringify(data, null, 2));
      if (data.whatsappMarkdown) setWhatsapp(data.whatsappMarkdown);
    } catch (err) {
      setOutput(JSON.stringify({ error: err instanceof Error ? err.message : "Network error." }, null, 2));
    }
  };

  const copyWhatsapp = async () => {
    await navigator.clipboard.writeText(whatsapp);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <main className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h1 className="text-lg font-bold text-[#0f2447]">Chief Referee Control Desk</h1>
        <p className="text-xs text-slate-600">
          Atomic bulk-score paste (replaces legacy <code>onEdit</code> drops) · Draw link repair · Stage 1 TeamGroups → TeamDraw promotion · PressResult &amp; WhatsApp bulletin.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-bold text-[#0f2447]">Bulk Score Paste</h2>
          <p className="mt-0.5 text-xs text-slate-500">One match per line: <code>MATCH_ID | SCORE</code></p>
          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            className="mt-3 h-36 w-full rounded-md border border-slate-300 bg-slate-50 p-3 font-mono text-xs"
          />
          <button
            type="button"
            onClick={runBulkScore}
            className="mt-3 flex items-center gap-1.5 rounded-md bg-blue-900 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
          >
            <Send className="h-3.5 w-3.5" /> Submit Bulk Scores
          </button>
        </section>

        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-bold text-[#0f2447]">Draw Pipeline &amp; Team Promotion</h2>
          <label className="block text-xs font-medium text-slate-700">
            Target Category
            <input
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <div className="flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              onClick={() =>
                triggerAction(`/api/v1/categories/${encodeURIComponent(categoryId)}/groups/generate`, {
                  groupSize: 4,
                  qualifiersPerGroup: 2,
                })
              }
              className="rounded-md bg-blue-700 px-3 py-2 font-semibold text-white hover:bg-blue-800"
            >
              1. Generate Stage 1 Groups
            </button>
            <button
              type="button"
              onClick={() =>
                triggerAction(`/api/v1/categories/${encodeURIComponent(categoryId)}/draws/generate`, {
                  qualifiersPerGroup: 2,
                  playThirdPlace: true,
                })
              }
              className="rounded-md bg-emerald-700 px-3 py-2 font-semibold text-white hover:bg-emerald-800"
            >
              2. Promote Groups → KO Draw
            </button>
            <button
              type="button"
              onClick={() =>
                triggerAction(`/api/v1/categories/${encodeURIComponent(categoryId)}/draws/repair`, {})
              }
              className="flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-2 font-medium text-slate-800 hover:bg-slate-50"
            >
              <Wrench className="h-3.5 w-3.5" /> Repair NextMatch Links
            </button>
          </div>
          <div className="border-t border-slate-200 pt-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-800">PressResult &amp; WhatsApp Bulletin</h3>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() =>
                    triggerAction(`/api/v1/tournaments/${TOURNAMENT_ID}/press-results/generate`, {})
                  }
                  className="rounded border border-slate-300 px-2.5 py-1 text-xs hover:bg-slate-50"
                >
                  Generate
                </button>
                <button
                  type="button"
                  disabled={!whatsapp}
                  onClick={copyWhatsapp}
                  className="flex items-center gap-1 rounded bg-[#0f2447] px-2.5 py-1 text-xs text-white disabled:opacity-40"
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
              className="mt-2 h-24 w-full rounded border border-slate-300 bg-slate-50 p-2 font-mono text-xs"
            />
          </div>
        </section>
      </div>

      {output && (
        <section className="rounded-xl border border-slate-200 bg-slate-900 p-4 text-slate-100">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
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
