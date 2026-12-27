import { NextRequest } from "next/server";
import { getTournamentCategoriesAsync } from "@/lib/tournament-store";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const data = await getTournamentCategoriesAsync(id);
    return Response.json(data);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to load categories." },
      { status: 500 },
    );
  }
}
