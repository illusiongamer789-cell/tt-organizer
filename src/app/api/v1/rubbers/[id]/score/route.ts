import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { ConflictError, recordRubberScoreAsync } from "@/lib/tournament-store";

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
    const { id: rubberId } = await context.params;
    const body = (await request.json()) as {
      tournamentId?: string;
      tieId?: string;
      rubberCode?: string;
      rawScore: string;
      winnerSide?: 1 | 2 | null;
      expectedVersion?: number;
      clientMutationId?: string;
    };
    if (!body.tournamentId) {
      return Response.json({ error: "Missing tournamentId." }, { status: 400 });
    }

    const clientMutationId =
      request.headers.get("idempotency-key") ??
      body.clientMutationId ??
      `rubber-${rubberId}-${Date.now()}`;

    const res = await recordRubberScoreAsync(body.tournamentId, rubberId, {
      tieId: body.tieId,
      rubberCode: body.rubberCode,
      rawScore: body.rawScore,
      winnerSide: body.winnerSide,
      expectedVersion: body.expectedVersion,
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
    const status = (err as { status?: number })?.status ?? 400;
    return Response.json(
      { error: err instanceof Error ? err.message : "Rubber score failed." },
      { status },
    );
  }
}
