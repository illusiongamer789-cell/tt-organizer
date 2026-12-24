import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { ConflictError, recordMatchScoreAsync } from "@/lib/tournament-store";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, [
    "DIRECTOR",
    "CHIEF_REFEREE",
    "UMPIRE",
  ]);
  if (!auth.ok) return auth.response;
  try {
    const { id: matchId } = await context.params;
    const body = (await request.json()) as {
      tournamentId?: string;
      rawScore: string;
      winnerSide?: 1 | 2 | null;
      expectedVersion?: number;
      forceOverride?: boolean;
      reason?: string;
      clientMutationId?: string;
    };

    if (body.forceOverride && auth.session.role === "UMPIRE") {
      return Response.json(
        { error: "Only CHIEF_REFEREE or DIRECTOR can force-override a conflict." },
        { status: 403 },
      );
    }

    const clientMutationId =
      request.headers.get("idempotency-key") ??
      body.clientMutationId ??
      `score-${matchId}-${Date.now()}`;

    const res = await recordMatchScoreAsync(body.tournamentId ?? "bdttc-2026", matchId, {
      rawScore: body.rawScore,
      winnerSide: body.winnerSide,
      expectedVersion: body.expectedVersion,
      forceOverride: body.forceOverride,
      reason: body.reason,
      clientMutationId,
      actorId: auth.session.userId,
      actorRole: auth.session.role,
    });
    return Response.json(res);
  } catch (err) {
    if (err instanceof ConflictError) {
      return Response.json(
        {
          error: err.message,
          code: "VERSION_CONFLICT",
          serverState: err.serverState,
          clientPayload: err.clientPayload,
        },
        { status: 409 },
      );
    }
    return Response.json(
      { error: err instanceof Error ? err.message : "Score update failed." },
      { status: 400 },
    );
  }
}
