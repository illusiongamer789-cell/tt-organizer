"use client";

import React, { useState } from "react";
import type { OfflineMutation } from "@/lib/offline/db";

interface ConflictDiffModalProps {
  conflicts: OfflineMutation[];
  onResolve: (
    mutationId: number,
    decision: "KEEP_SERVER" | "FORCE_CLIENT",
    reason?: string,
  ) => Promise<void>;
  onClose: () => void;
}

export function ConflictDiffModal({
  conflicts,
  onResolve,
  onClose,
}: ConflictDiffModalProps) {
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (conflicts.length === 0) return null;

  const handleAction = async (
    mut: OfflineMutation,
    decision: "KEEP_SERVER" | "FORCE_CLIENT",
  ) => {
    if (!mut.id) return;
    const reason = (reasons[mut.id] ?? "").trim();
    if (decision === "FORCE_CLIENT" && !reason) {
      setError("Enter a referee override reason before applying the offline score.");
      return;
    }
    setError(null);
    setBusyId(mut.id);
    try {
      await onResolve(mut.id, decision, reason);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Resolution failed.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Sync Conflict Review ({conflicts.length})
            </h2>
            <p className="text-[11px] text-slate-500">
              Choose whether the server score or queued offline score is authoritative.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Close
          </button>
        </div>

        {error && (
          <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="mt-4 max-h-96 space-y-3 overflow-y-auto">
          {conflicts.map((mut) => {
            const server = mut.conflictDiff?.serverState ?? {};
            const client = mut.conflictDiff?.clientPayload ?? mut.payload;
            return (
              <div
                key={mut.clientMutationId}
                className="rounded-xl border border-amber-200 bg-amber-50/50 p-3.5 text-xs"
              >
                <div className="mb-2 flex items-center justify-between font-semibold text-slate-900">
                  <span>
                    {mut.entityType}: <span className="font-mono">{mut.entityId}</span>
                  </span>
                  <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                    Client v{mut.expectedVersion ?? "?"} · Server v{String(server.version ?? "?")}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-slate-200 bg-white p-2.5">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Server (Current)
                    </div>
                    <div className="font-mono text-slate-900">
                      Score: {String(server.rawScore ?? "—")}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Winner: {String(server.winnerName ?? "—")} · {String(server.status ?? "—")}
                    </div>
                  </div>
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-2.5">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-indigo-700">
                      Offline Queue
                    </div>
                    <div className="font-mono text-slate-900">
                      Score: {String(client.rawScore ?? "—")}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Queued: {new Date(mut.createdAt).toLocaleTimeString()}
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    type="text"
                    placeholder="Override reason (required to apply offline score)..."
                    value={mut.id ? (reasons[mut.id] ?? "") : ""}
                    onChange={(e) =>
                      mut.id &&
                      setReasons((prev) => ({ ...prev, [mut.id!]: e.target.value }))
                    }
                    className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <button
                    type="button"
                    disabled={busyId === mut.id}
                    onClick={() => handleAction(mut, "KEEP_SERVER")}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    Keep Server
                  </button>
                  <button
                    type="button"
                    disabled={busyId === mut.id}
                    onClick={() => handleAction(mut, "FORCE_CLIENT")}
                    className="rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
                  >
                    Apply Offline
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
