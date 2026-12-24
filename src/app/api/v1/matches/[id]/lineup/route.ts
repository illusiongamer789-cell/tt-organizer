import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { manageTieLineup } from "@/lib/tournament-store";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, [
    "DIRECTOR",
    "CHIEF_REFEREE",
    "UMPIRE",
    "REGISTRATION_DESK",
  ]);
  if (!auth.ok) return auth.response;
  try {
    const { id: tieId } = await context.params;
    const body = (await request.json()) as {
      tournamentId?: string;
      action?: "SUBMIT" | "LOCK" | "SUB";
      side?: "A" | "X";
      assignments?: Record<string, string | string[]>;
      slotKey?: string;
      inPlayerId?: string;
      reason?: string;
    };

    const actionType = body.action ?? "SUBMIT";
    if (actionType === "SUB" && auth.session.role !== "CHIEF_REFEREE" && auth.session.role !== "DIRECTOR") {
      return Response.json(
        { error: "Only CHIEF_REFEREE or DIRECTOR can perform reserve substitutions." },
        { status: 403 },
      );
    }

    const tId = body.tournamentId ?? "bdttc-2026";
    if (actionType === "LOCK") {
      return Response.json(
        manageTieLineup(tId, tieId, { type: "LOCK", reason: "MANUAL_LOCK" }),
      );
    }
    if (actionType === "SUB") {
      if (!body.side || !body.slotKey || !body.inPlayerId || !body.reason) {
        return Response.json({ error: "Missing side, slotKey, inPlayerId, or reason." }, { status: 400 });
      }
      return Response.json(
        manageTieLineup(tId, tieId, {
          type: "SUB",
          side: body.side,
          slotKey: body.slotKey,
          inPlayerId: body.inPlayerId,
          reason: body.reason,
          approvedBy: auth.session.name,
          actorRole: auth.session.role,
        }),
      );
    }

    if (!body.side || !body.assignments) {
      return Response.json({ error: "Missing side or assignments." }, { status: 400 });
    }
    return Response.json(
      manageTieLineup(tId, tieId, {
        type: "SUBMIT",
        side: body.side,
        assignments: body.assignments,
      }),
    );
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Lineup operation failed." },
      { status: 400 },
    );
  }
}
