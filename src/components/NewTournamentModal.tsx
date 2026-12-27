"use client";

import React, { useState } from "react";
import { Plus, Trophy, X } from "lucide-react";
import { staffFetch } from "@/lib/supabase-client";
import {
  slugifyTournamentCode,
  type TournamentLevel,
  type TournamentMode,
  type TournamentSummary,
} from "@/lib/tournament-types";
import { useTournament } from "@/components/TournamentContext";
import { useToast } from "@/components/ToastContext";

interface NewTournamentModalProps {
  open: boolean;
  onClose: () => void;
}

export function NewTournamentModal({ open, onClose }: NewTournamentModalProps) {
  const { refreshTournaments, selectTournament, getAuthHeaders } = useTournament();
  const { pushToast } = useToast();

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [organiser, setOrganiser] = useState("");
  const [venue, setVenue] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [tablesCount, setTablesCount] = useState("6");
  const [level, setLevel] = useState<TournamentLevel>("DISTRICT");
  const [mode, setMode] = useState<TournamentMode>("GROUPS_TO_KO");
  const [playAllRubbersInGroups, setPlayAllRubbersInGroups] = useState(false);
  const [upiId, setUpiId] = useState("");
  const [payeeName, setPayeeName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  const resetAndClose = () => {
    setError("");
    setName("");
    setSlug("");
    setSlugEdited(false);
    setOrganiser("");
    setVenue("");
    setStartDate("");
    setEndDate("");
    setTablesCount("6");
    setLevel("DISTRICT");
    setMode("GROUPS_TO_KO");
    setPlayAllRubbersInGroups(false);
    setUpiId("");
    setPayeeName("");
    onClose();
  };

  const handleNameChange = (val: string) => {
    setName(val);
    if (!slugEdited) {
      setSlug(slugifyTournamentCode(val));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const res = await staffFetch(
        "/api/v1/tournaments",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name.trim(),
            slug: slugifyTournamentCode(slug || name),
            organiser: organiser.trim(),
            venue: venue.trim(),
            startDate: startDate || "",
            endDate: endDate || "",
            tablesCount: Number(tablesCount) || 6,
            level,
            mode,
            playAllRubbersInGroups,
            upiId: upiId.trim(),
            payeeName: payeeName.trim(),
          }),
        },
        { getHeaders: getAuthHeaders },
      );

      const data = (await res.json().catch(() => ({}))) as {
        tournament?: TournamentSummary;
        error?: string;
      };
      if (!res.ok || !data.tournament) {
        setError(data.error ?? `Failed to create tournament (HTTP ${res.status}).`);
        return;
      }

      pushToast({
        variant: "success",
        title: "Tournament created",
        message: `${data.tournament.name} (${data.tournament.slug}) is ready.`,
      });
      await refreshTournaments(data.tournament.slug);
      selectTournament(data.tournament.slug);
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error creating tournament.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
      onClick={resetAndClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
              <Trophy className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">Create New Tournament</h2>
              <p className="text-xs text-slate-500">
                Configure District, State, National, or Open championship settings
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
              Tournament Name *
              <input
                required
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="e.g., State Ranking Table Tennis Championship 2027"
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Short Code / Slug *
              <input
                required
                value={slug}
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(e.target.value);
                }}
                onBlur={() => setSlug(slugifyTournamentCode(slug || name))}
                placeholder="e.g., state-tt-2027"
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Association / Organizer
              <input
                value={organiser}
                onChange={(e) => setOrganiser(e.target.value)}
                placeholder="e.g., TTFI, State Association, Club"
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>

            <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
              Venue &amp; City
              <input
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder="e.g., Indoor Sports Arena, City"
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Start Date
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm tabular-nums outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>

            <label className="block text-xs font-medium text-slate-700">
              End Date
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm tabular-nums outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Level
              <select
                value={level}
                onChange={(e) => setLevel(e.target.value as TournamentLevel)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="DISTRICT">District</option>
                <option value="STATE">State</option>
                <option value="NATIONAL">National</option>
                <option value="OPEN">Open</option>
              </select>
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Format
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as TournamentMode)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="GROUPS_TO_KO">Groups → Knockout</option>
                <option value="DIRECT_KO">Direct Knockout</option>
                <option value="TEAM">Team Championship</option>
              </select>
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Number of Tables
              <input
                type="number"
                min={1}
                max={64}
                value={tablesCount}
                onChange={(e) => setTablesCount(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm tabular-nums outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>

            <label className="block text-xs font-medium text-slate-700">
              UPI ID (optional, for registration)
              <input
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
                placeholder="association@bank"
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>

            <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
              Payee Name (optional)
              <input
                value={payeeName}
                onChange={(e) => setPayeeName(e.target.value)}
                placeholder="e.g., District Table Tennis Association"
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
            <div>
              <div className="font-semibold text-slate-900">
                Play all rubbers in group stage
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Keep off to mark unplayed rubbers dead upon clinch and save table time. Knockout ties always stop on clinch.
              </p>
            </div>
            <input
              type="checkbox"
              checked={playAllRubbersInGroups}
              onChange={(e) => setPlayAllRubbersInGroups(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
          </label>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={resetAndClose}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !name.trim()}
              className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {submitting ? "Creating..." : "Create Tournament"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
