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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
      <div className="w-full max-w-2xl rounded-lg border border-slate-300 bg-white p-5 shadow-lg">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Chief Referee — Sync Conflict Review ({conflicts.length})
            </h2>
            <p className="text-xs text-slate-600">
              Offline device updates collided with newer server versions. Choose which score is authoritative.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
        </div>

        {error && (
          <div className="mt-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="mt-4 max-h-96 space-y-4 overflow-y-auto">
          {conflicts.map((mut) => {
            const server = mut.conflictDiff?.serverState ?? {};
            const client = mut.conflictDiff?.clientPayload ?? mut.payload;
            return (
              <div
                key={mut.clientMutationId}
                className="rounded border border-amber-300 bg-amber-50/40 p-3 text-xs"
              >
                <div className="mb-2 flex items-center justify-between font-medium text-slate-900">
                  <span>
                    {mut.entityType}: <span className="font-mono">{mut.entityId}</span>
                  </span>
                  <span className="text-slate-500">
                    Client expected v{mut.expectedVersion ?? "?"} · Server v{String(server.version ?? "?")}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded border border-slate-200 bg-white p-2.5">
                    <div className="mb-1 text-[11px] font-semibold uppercase text-slate-500">
                      Server (Authoritative)
                    </div>
                    <div className="font-mono text-slate-900">
                      Score: {String(server.rawScore ?? "—")}
                    </div>
                    <div className="text-slate-600">
                      Winner: {String(server.winnerName ?? "—")} · {String(server.status ?? "—")}
                    </div>
                  </div>
                  <div className="rounded border border-blue-200 bg-blue-50/50 p-2.5">
                    <div className="mb-1 text-[11px] font-semibold uppercase text-blue-700">
                      Offline Device Queue
                    </div>
                    <div className="font-mono text-slate-900">
                      Score: {String(client.rawScore ?? "—")}
                    </div>
                    <div className="text-slate-600">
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
                    className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busyId === mut.id}
                    onClick={() => handleAction(mut, "KEEP_SERVER")}
                    className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Keep Server
                  </button>
                  <button
                    type="button"
                    disabled={busyId === mut.id}
                    onClick={() => handleAction(mut, "FORCE_CLIENT")}
                    className="rounded bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                  >
                    Apply Offline Override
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
