"use client";

import React, { useMemo, useState } from "react";
import { AppNav } from "@/components/AppNav";
import { useTournament } from "@/components/TournamentContext";
import { useToast } from "@/components/ToastContext";
import { DEFAULT_CATEGORIES } from "@/config/categories";
import {
  formatTournamentDates,
  TOURNAMENT_LEVEL_LABELS,
} from "@/lib/tournament-types";
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  MapPin,
} from "lucide-react";

export default function PublicRegistrationPage() {
  const { activeSlug, activeTournament } = useTournament();
  const { pushToast } = useToast();

  const [name, setName] = useState("");
  const [club, setClub] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [gender, setGender] = useState<"MALE" | "FEMALE">("MALE");
  const [dob, setDob] = useState("2010-05-15");
  const [utr, setUtr] = useState("");
  const [partnerName, setPartnerName] = useState("");
  const [partnerPhone, setPartnerPhone] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    count: number;
    totalFeeInr: number;
    entries: Array<{ entryCode: string; categoryName: string; feeInr: number }>;
  } | null>(null);

  const eligibility = useMemo(() => {
    const map = new Map<string, { ok: boolean; reason?: string }>();
    for (const c of DEFAULT_CATEGORIES) {
      if (c.gender !== "ALL" && c.gender !== "MIXED" && c.gender !== gender) {
        map.set(c.id, { ok: false, reason: `${c.gender} only` });
      } else if (dob && c.minDob && dob < c.minDob) {
        map.set(c.id, { ok: false, reason: `DOB ≥ ${c.minDob}` });
      } else if (dob && c.maxDob && dob > c.maxDob) {
        map.set(c.id, { ok: false, reason: `Veteran DOB ≤ ${c.maxDob}` });
      } else {
        map.set(c.id, { ok: true });
      }
    }
    return map;
  }, [gender, dob]);

  const needsPartner = selectedIds.some(
    (id) => DEFAULT_CATEGORIES.find((c) => c.id === id)?.eventKind === "DOUBLES",
  );

  const totalFee = selectedIds.reduce((sum, id) => {
    const cat = DEFAULT_CATEGORIES.find((c) => c.id === id);
    return sum + (cat?.feeInr ?? 0);
  }, 0);

  const toggleCat = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setReceipt(null);
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/v1/public/tournaments/${encodeURIComponent(activeSlug)}/register`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            club,
            phone,
            email,
            gender,
            dob,
            utr,
            categoryIds: selectedIds,
            partnerName: needsPartner ? partnerName : undefined,
            partnerPhone: needsPartner ? partnerPhone : undefined,
          }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? `Registration failed (HTTP ${res.status}).`;
        setError(msg);
        pushToast({ variant: "error", title: "Registration error", message: msg });
      } else {
        setReceipt(data);
        setSelectedIds([]);
        setUtr("");
        pushToast({
          variant: "success",
          title: "Entry submitted",
          message: `${data.count} event(s) registered pending UTR verification.`,
        });
      }
    } catch {
      setError("Network error. Please retry.");
    } finally {
      setSubmitting(false);
    }
  };

  const title = activeTournament?.name ?? "Tournament Player Registration";
  const dateRange = formatTournamentDates(
    activeTournament?.startDate,
    activeTournament?.endDate,
  );
  const upiText = activeTournament?.upiId || "Check with organizer desk";

  return (
    <div className="min-h-screen bg-slate-50">
      <AppNav />
      <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs">
          <div className="space-y-2 border-b border-slate-100 pb-4">
            <div className="flex flex-wrap items-center gap-2">
              {activeTournament && (
                <span className="rounded-lg bg-indigo-50 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-700 ring-1 ring-indigo-600/15">
                  {TOURNAMENT_LEVEL_LABELS[activeTournament.level]}
                </span>
              )}
              <span className="text-xs font-medium text-slate-500">
                Player Registration
              </span>
            </div>
            <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
              {title}
            </h1>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
              {activeTournament?.organiser && (
                <span className="inline-flex items-center gap-1">
                  <Building2 className="h-3.5 w-3.5" /> {activeTournament.organiser}
                </span>
              )}
              {activeTournament?.venue && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5" /> {activeTournament.venue}
                </span>
              )}
              {dateRange && (
                <span className="inline-flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5" /> {dateRange}
                </span>
              )}
            </div>
          </div>

          {error && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {receipt && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  Registration submitted ({receipt.count} event(s) · ₹{receipt.totalFeeInr} pending UTR verification)
                </span>
              </div>
              <ul className="mt-2 list-disc pl-5">
                {receipt.entries.map((en) => (
                  <li key={en.entryCode}>
                    <span className="font-mono font-semibold">{en.entryCode}</span> — {en.categoryName} (₹{en.feeInr})
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-700">
                Player Full Name *
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full name as per ID"
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Club / School / District / Unit *
                <input
                  required
                  value={club}
                  onChange={(e) => setClub(e.target.value)}
                  placeholder="e.g., Club, Academy, or District name"
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                WhatsApp / Mobile (10-digit) *
                <input
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="9876543210"
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm tabular-nums outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Email (optional)
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Gender *
                <select
                  value={gender}
                  onChange={(e) => {
                    setGender(e.target.value as "MALE" | "FEMALE");
                    setSelectedIds([]);
                  }}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                >
                  <option value="MALE">Male</option>
                  <option value="FEMALE">Female</option>
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Date of Birth *
                <input
                  required
                  type="date"
                  value={dob}
                  onChange={(e) => {
                    setDob(e.target.value);
                    setSelectedIds([]);
                  }}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm tabular-nums outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </label>
            </div>

            <div>
              <div className="mb-2.5 text-xs font-semibold text-slate-700">
                Select Eligible Categories ({selectedIds.length} selected)
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {DEFAULT_CATEGORIES.map((c) => {
                  const elig = eligibility.get(c.id)!;
                  const checked = selectedIds.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                        !elig.ok
                          ? "cursor-not-allowed border-slate-200 bg-slate-100/70 text-slate-400"
                          : checked
                            ? "border-indigo-500 bg-indigo-50/70 text-slate-900 shadow-xs"
                            : "cursor-pointer border-slate-200 bg-white hover:border-indigo-300"
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!elig.ok}
                        checked={checked}
                        onChange={() => toggleCat(c.id)}
                        className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <div className="flex-1">
                        <div className="font-semibold">{c.name}</div>
                        <div className="mt-0.5 flex items-center justify-between text-[11px]">
                          <span className="tabular-nums">₹{c.feeInr}</span>
                          {!elig.ok && <span className="text-rose-500">{elig.reason}</span>}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {needsPartner && (
              <div className="grid gap-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 sm:grid-cols-2">
                <label className="block text-xs font-medium text-slate-700">
                  Doubles Partner Full Name *
                  <input
                    required
                    value={partnerName}
                    onChange={(e) => setPartnerName(e.target.value)}
                    placeholder="Partner full name"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Partner WhatsApp / Contact
                  <input
                    value={partnerPhone}
                    onChange={(e) => setPartnerPhone(e.target.value)}
                    placeholder="9876543211"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm tabular-nums outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  />
                </label>
              </div>
            )}

            <div className="grid gap-4 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 sm:grid-cols-2 sm:items-end">
              <label className="block text-xs font-medium text-slate-700">
                12-Digit UPI UTR / Reference *{" "}
                <span className="font-normal text-slate-500">
                  (Pay to <code className="rounded bg-white px-1.5 py-0.5 text-[11px]">{upiText}</code>
                  {activeTournament?.payeeName ? ` · ${activeTournament.payeeName}` : ""})
                </span>
                <input
                  required
                  value={utr}
                  onChange={(e) => setUtr(e.target.value)}
                  placeholder="e.g., 625016509559"
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                />
              </label>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Total Fee
                  </div>
                  <div className="text-2xl font-extrabold text-slate-900 tabular-nums">
                    ₹{totalFee}
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={submitting || selectedIds.length === 0}
                  className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-40"
                >
                  {submitting ? "Submitting..." : "Submit Entry"}
                </button>
              </div>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
