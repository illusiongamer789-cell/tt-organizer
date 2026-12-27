import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { buildAndSavePressResultAsync } from "@/lib/tournament-store";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, ["DIRECTOR", "CHIEF_REFEREE"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const bulletin = await buildAndSavePressResultAsync(id);
  return Response.json(bulletin);
}
