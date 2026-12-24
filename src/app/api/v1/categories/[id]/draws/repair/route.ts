import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { repairDrawsForCategory } from "@/lib/tournament-store";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, ["DIRECTOR", "CHIEF_REFEREE"]);
  if (!auth.ok) return auth.response;
  try {
    const { id: categoryId } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { tournamentId?: string };
    const res = repairDrawsForCategory(body.tournamentId ?? "bdttc-2026", categoryId);
    return Response.json(res);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Draw repair failed." },
      { status: 400 },
    );
  }
}
