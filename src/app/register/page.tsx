"use client";

import React, { useMemo, useState } from "react";
import { AppNav } from "@/components/AppNav";
import { DEFAULT_CATEGORIES } from "@/config/categories";
import { CheckCircle2, AlertTriangle } from "lucide-react";

export default function PublicRegistrationPage() {
  const [name, setName] = useState("");
  const [club, setClub] = useState("TTAB");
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
      const res = await fetch("/api/v1/public/tournaments/bdttc-2026/register", {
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
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Registration failed.");
      } else {
        setReceipt(data);
        setSelectedIds([]);
        setUtr("");
      }
    } catch {
      setError("Network error. Please retry.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <AppNav />
      <main className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-bold text-[#0f2447]">Player Registration — BDTTC 2026</h1>
          <p className="mt-1 text-xs text-slate-600">
            Live age eligibility checks enforce youth cutoffs (<code>min_dob</code>), veteran cutoffs (<code>max_dob</code>), gender rules, doubles partner details, and UPI UTR capture.
          </p>

          {error && (
            <div className="mt-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {receipt && (
            <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4" />
                <span>Registration submitted ({receipt.count} event(s) · ₹{receipt.totalFeeInr} pending UTR verification)</span>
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
                  placeholder="e.g., Ved Panchal"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Club / School / Academy *
                <input
                  required
                  value={club}
                  onChange={(e) => setClub(e.target.value)}
                  placeholder="e.g., TTAB, Deesha, Parul University"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                WhatsApp / Mobile (10-digit) *
                <input
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="9876543210"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Email (optional)
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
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
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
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
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums"
                />
              </label>
            </div>

            <div>
              <div className="mb-2 text-xs font-semibold text-slate-700">
                Select Eligible Categories ({selectedIds.length} selected)
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {DEFAULT_CATEGORIES.map((c) => {
                  const elig = eligibility.get(c.id)!;
                  const checked = selectedIds.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs ${
                        !elig.ok
                          ? "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400"
                          : checked
                            ? "border-blue-600 bg-blue-50 text-[#0f2447]"
                            : "cursor-pointer border-slate-200 bg-white hover:border-blue-300"
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!elig.ok}
                        checked={checked}
                        onChange={() => toggleCat(c.id)}
                        className="mt-0.5"
                      />
                      <div className="flex-1">
                        <div className="font-medium">{c.name}</div>
                        <div className="flex items-center justify-between text-[11px]">
                          <span>₹{c.feeInr}</span>
                          {!elig.ok && <span className="text-red-500">{elig.reason}</span>}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {needsPartner && (
              <div className="grid gap-4 rounded-lg border border-blue-200 bg-blue-50/50 p-4 sm:grid-cols-2">
                <label className="block text-xs font-medium text-slate-700">
                  Doubles Partner Full Name *
                  <input
                    required
                    value={partnerName}
                    onChange={(e) => setPartnerName(e.target.value)}
                    placeholder="Partner full name"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Partner WhatsApp / Contact
                  <input
                    value={partnerPhone}
                    onChange={(e) => setPartnerPhone(e.target.value)}
                    placeholder="9876543211"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums"
                  />
                </label>
              </div>
            )}

            <div className="grid gap-4 rounded-lg border border-emerald-200 bg-emerald-50/40 p-4 sm:grid-cols-2 sm:items-end">
              <label className="block text-xs font-medium text-slate-700">
                12-Digit UPI UTR / Reference Number * (Pay to <code>organizer@okaxis</code>)
                <input
                  required
                  value={utr}
                  onChange={(e) => setUtr(e.target.value)}
                  placeholder="e.g., 625016509559"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                />
              </label>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Total Fee</div>
                  <div className="text-xl font-bold text-[#0f2447] tabular-nums">₹{totalFee}</div>
                </div>
                <button
                  type="submit"
                  disabled={submitting || selectedIds.length === 0}
                  className="rounded-md bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-40"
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
