import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { ConflictError, recordMatchScoreAsync } from "@/lib/tournament-store";

export async function POST(request: NextRequest) {
  const auth = await requireAuthResponse(request.headers, ["DIRECTOR", "CHIEF_REFEREE"]);
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      tournamentId?: string;
      scores: Array<{
        matchId: string;
        rawScore: string;
        winnerSide?: 1 | 2 | null;
        expectedVersion?: number;
        clientMutationId?: string;
      }>;
    };
    const tId = body.tournamentId ?? "bdttc-2026";
    const results: Array<{ matchId: string; ok: boolean; error?: string; conflict?: unknown; replayed?: boolean }> = [];

    for (let i = 0; i < (body.scores ?? []).length; i++) {
      const s = body.scores[i]!;
      try {
        const res = await recordMatchScoreAsync(tId, s.matchId, {
          rawScore: s.rawScore,
          winnerSide: s.winnerSide,
          expectedVersion: s.expectedVersion,
          clientMutationId: s.clientMutationId ?? `bulk-${s.matchId}-${Date.now()}-${i}`,
          actorId: auth.session.userId,
          actorRole: auth.session.role,
        });
        results.push({ matchId: s.matchId, ok: true, replayed: res.replayed });
      } catch (err) {
        if (err instanceof ConflictError) {
          results.push({
            matchId: s.matchId,
            ok: false,
            error: err.message,
            conflict: { serverState: err.serverState, clientPayload: err.clientPayload },
          });
        } else {
          results.push({
            matchId: s.matchId,
            ok: false,
            error: err instanceof Error ? err.message : "Failed",
          });
        }
      }
    }

    return Response.json({
      processed: results.length,
      succeeded: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Bulk score failed." },
      { status: 400 },
    );
  }
}
