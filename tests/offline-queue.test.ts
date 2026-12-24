import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TTOrganizerOfflineDb } from "../src/lib/offline/db";
import {
  enqueueOfflineMutation,
  flushOfflineQueue,
  resolveConflictMutation,
} from "../src/lib/offline/sync-engine";

describe("Offline PWA Dexie Queue & Conflict Resolution", () => {
  let db: TTOrganizerOfflineDb;

  beforeEach(async () => {
    db = new TTOrganizerOfflineDb(`tt-test-${Math.random().toString(36).slice(2)}`);
  });

  it("queues mutations offline, keeps PENDING on network failure, and syncs idempotently on reconnect", async () => {
    await enqueueOfflineMutation(
      {
        endpoint: "/api/v1/matches/MS-R1-M1/score",
        entityType: "MATCH_SCORE",
        entityId: "MS-R1-M1",
        expectedVersion: 1,
        payload: { rawScore: "11-7, 11-5, 11-8" },
      },
      db,
    );

    // Simulate offline network error
    const offlineFetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const r1 = await flushOfflineQueue({ db, fetchImpl: offlineFetch });
    expect(r1.remainingPending).toBe(1);
    expect(r1.synced).toBe(0);

    // Simulate reconnect -> 200 OK
    const onlineFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const r2 = await flushOfflineQueue({ db, fetchImpl: onlineFetch });
    expect(r2.synced).toBe(1);
    expect(onlineFetch).toHaveBeenCalledTimes(1);
    const headers = onlineFetch.mock.calls[0]![1].headers;
    expect(headers["Idempotency-Key"]).toMatch(/^match_score-/);

    const all = await db.mutations.toArray();
    expect(all[0]!.status).toBe("SYNCED");
  });

  it("captures 409 Conflict diff and lets Chief Referee keep server OR force client override with mandatory reason", async () => {
    const queued = await enqueueOfflineMutation(
      {
        endpoint: "/api/v1/matches/MS-R1-M2/score",
        entityType: "MATCH_SCORE",
        entityId: "MS-R1-M2",
        expectedVersion: 1,
        payload: { rawScore: "3-0" },
      },
      db,
    );

    const conflictFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "Version conflict: expected v1, server v2",
          serverState: { version: 2, rawScore: "3-2", winnerName: "Player B", status: "DONE" },
          clientPayload: { rawScore: "3-0", expectedVersion: 1 },
        }),
        { status: 409 },
      ),
    );

    const res = await flushOfflineQueue({ db, fetchImpl: conflictFetch });
    expect(res.conflicts).toBe(1);

    const saved = await db.mutations.get(queued.id!);
    expect(saved!.status).toBe("CONFLICT");
    expect(saved!.conflictDiff!.serverState.rawScore).toBe("3-2");

    // Reject override without reason
    const denied = await resolveConflictMutation(queued.id!, "FORCE_CLIENT", {
      db,
      reason: "   ",
    });
    expect(denied.ok).toBe(false);

    // Approve override with reason
    const overrideFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const approved = await resolveConflictMutation(queued.id!, "FORCE_CLIENT", {
      db,
      reason: "Verified signed physical score card",
      fetchImpl: overrideFetch,
    });
    expect(approved.ok).toBe(true);
    const sentBody = JSON.parse(overrideFetch.mock.calls[0]![1].body);
    expect(sentBody.forceOverride).toBe(true);
    expect(sentBody.reason).toBe("Verified signed physical score card");

    const resolved = await db.mutations.get(queued.id!);
    expect(resolved!.status).toBe("SYNCED");
  });
});
