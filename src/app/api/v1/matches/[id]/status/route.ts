import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { updateMatchStatusAndTimer } from "@/lib/tournament-store";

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
      status?: "QUEUED" | "CALLED" | "ON_COURT" | "WALKOVER";
      tableNo?: number | null;
      startKnockupMins?: number;
      startNoShowMins?: number;
      winnerSide?: 1 | 2;
    };
    const updated = updateMatchStatusAndTimer(body.tournamentId ?? "bdttc-2026", matchId, body);
    return Response.json({ match: updated });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Status update failed." },
      { status: 400 },
    );
  }
}
