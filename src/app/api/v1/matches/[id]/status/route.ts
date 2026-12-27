import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { updateMatchStatusAndTimerAsync } from "@/lib/tournament-store";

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
    if (!body.tournamentId) {
      return Response.json({ error: "Missing tournamentId." }, { status: 400 });
    }
    const updated = await updateMatchStatusAndTimerAsync(body.tournamentId, matchId, body);
    return Response.json({ match: updated });
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 400;
    return Response.json(
      { error: err instanceof Error ? err.message : "Status update failed." },
      { status },
    );
  }
}
