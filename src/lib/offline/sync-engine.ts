import {
  getOfflineDb,
  type OfflineMutation,
  type TTOrganizerOfflineDb,
} from "./db";

export function generateClientMutationId(prefix = "mut"): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export async function enqueueOfflineMutation(
  input: {
    endpoint: string;
    method?: "POST" | "PATCH";
    entityType: OfflineMutation["entityType"];
    entityId: string;
    expectedVersion?: number;
    payload: Record<string, unknown>;
    clientMutationId?: string;
  },
  db: TTOrganizerOfflineDb = getOfflineDb(),
): Promise<OfflineMutation> {
  const now = new Date().toISOString();
  const mutation: OfflineMutation = {
    clientMutationId: input.clientMutationId ?? generateClientMutationId(input.entityType.toLowerCase()),
    endpoint: input.endpoint,
    method: input.method ?? "POST",
    entityType: input.entityType,
    entityId: input.entityId,
    expectedVersion: input.expectedVersion,
    payload: {
      ...input.payload,
      expectedVersion: input.expectedVersion,
    },
    status: "PENDING",
    retries: 0,
    createdAt: now,
    updatedAt: now,
  };
  const id = await db.mutations.add(mutation);
  return { ...mutation, id };
}

export interface FlushResult {
  attempted: number;
  synced: number;
  conflicts: number;
  failed: number;
  remainingPending: number;
}

/**
 * Replays queued offline mutations in FIFO order with `Idempotency-Key`.
 * - 2xx -> marks SYNCED
 * - 409 Conflict -> preserves umpire data & writes `conflictDiff` for Chief Referee review
 * - Network error -> reverts to PENDING for next reconnect
 * - Other 4xx -> marks FAILED
 */
export async function flushOfflineQueue(
  options: {
    db?: TTOrganizerOfflineDb;
    fetchImpl?: typeof fetch;
    headers?: Record<string, string>;
  } = {},
): Promise<FlushResult> {
  const db = options.db ?? getOfflineDb();
  const fetchFn = options.fetchImpl ?? fetch;

  const pending = await db.mutations
    .where("status")
    .equals("PENDING")
    .sortBy("createdAt");

  const summary: FlushResult = {
    attempted: pending.length,
    synced: 0,
    conflicts: 0,
    failed: 0,
    remainingPending: 0,
  };

  for (const mut of pending) {
    if (!mut.id) continue;
    await db.mutations.update(mut.id, {
      status: "SYNCING",
      updatedAt: new Date().toISOString(),
    });

    try {
      const res = await fetchFn(mut.endpoint, {
        method: mut.method,
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": mut.clientMutationId,
          ...(options.headers ?? {}),
        },
        body: JSON.stringify({
          ...mut.payload,
          clientMutationId: mut.clientMutationId,
        }),
      });

      if (res.ok) {
        await db.mutations.update(mut.id, {
          status: "SYNCED",
          lastError: undefined,
          conflictDiff: undefined,
          updatedAt: new Date().toISOString(),
        });
        summary.synced++;
        continue;
      }

      if (res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          serverState?: Record<string, unknown>;
          clientPayload?: Record<string, unknown>;
        };
        await db.mutations.update(mut.id, {
          status: "CONFLICT",
          lastError: body.error ?? "Version conflict detected.",
          conflictDiff: {
            serverState: body.serverState ?? {},
            clientPayload: body.clientPayload ?? mut.payload,
            message: body.error ?? "Server version changed while offline.",
            capturedAt: new Date().toISOString(),
          },
          updatedAt: new Date().toISOString(),
        });
        summary.conflicts++;
        continue;
      }

      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      await db.mutations.update(mut.id, {
        status: "FAILED",
        retries: mut.retries + 1,
        lastError: errBody.error ?? `HTTP ${res.status}`,
        updatedAt: new Date().toISOString(),
      });
      summary.failed++;
    } catch (err) {
      // Offline/network error — keep PENDING for automatic retry on reconnect
      await db.mutations.update(mut.id, {
        status: "PENDING",
        retries: mut.retries + 1,
        lastError: err instanceof Error ? err.message : "Network unavailable",
        updatedAt: new Date().toISOString(),
      });
      summary.remainingPending++;
    }
  }

  return summary;
}

/**
 * Chief Referee conflict resolution:
 * - "KEEP_SERVER": discards offline client mutation, marks SYNCED (resolved)
 * - "FORCE_CLIENT": sends `forceOverride: true` with mandatory reason to server
 */
export async function resolveConflictMutation(
  mutationId: number,
  decision: "KEEP_SERVER" | "FORCE_CLIENT",
  options: {
    reason?: string;
    db?: TTOrganizerOfflineDb;
    fetchImpl?: typeof fetch;
    headers?: Record<string, string>;
  } = {},
): Promise<{ ok: boolean; error?: string }> {
  const db = options.db ?? getOfflineDb();
  const mut = await db.mutations.get(mutationId);
  if (!mut) return { ok: false, error: "Mutation not found." };

  if (decision === "KEEP_SERVER") {
    await db.mutations.update(mutationId, {
      status: "SYNCED",
      lastError: "Resolved: kept server state.",
      updatedAt: new Date().toISOString(),
    });
    return { ok: true };
  }

  if (!options.reason?.trim()) {
    return { ok: false, error: "Mandatory reason required to override server score." };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const overrideMutationId = generateClientMutationId("override");
  const res = await fetchFn(mut.endpoint, {
    method: mut.method,
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": overrideMutationId,
      ...(options.headers ?? {}),
    },
    body: JSON.stringify({
      ...mut.payload,
      forceOverride: true,
      reason: options.reason.trim(),
      clientMutationId: overrideMutationId,
    }),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: errBody.error ?? `HTTP ${res.status}` };
  }

  await db.mutations.update(mutationId, {
    status: "SYNCED",
    lastError: `Resolved: forced offline override (${options.reason.trim()}).`,
    updatedAt: new Date().toISOString(),
  });
  return { ok: true };
}
