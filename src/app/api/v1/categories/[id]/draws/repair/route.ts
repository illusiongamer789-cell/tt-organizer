import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { repairDrawsForCategoryAsync } from "@/lib/tournament-store";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, ["DIRECTOR", "CHIEF_REFEREE"]);
  if (!auth.ok) return auth.response;
  try {
    const { id: categoryId } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { tournamentId?: string };
    if (!body.tournamentId) {
      return Response.json({ error: "Missing tournamentId." }, { status: 400 });
    }
    const res = await repairDrawsForCategoryAsync(body.tournamentId, categoryId);
    return Response.json(res);
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 400;
    return Response.json(
      { error: err instanceof Error ? err.message : "Draw repair failed." },
      { status },
    );
  }
}
