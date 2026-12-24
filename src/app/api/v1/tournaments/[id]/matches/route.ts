import { NextRequest } from "next/server";
import { listMatchesAndTiesAsync } from "@/lib/tournament-store";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return Response.json(await listMatchesAndTiesAsync(id));
}
