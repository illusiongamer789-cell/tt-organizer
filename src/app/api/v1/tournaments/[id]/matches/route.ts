import { NextRequest } from "next/server";
import { listMatchesAndTiesAsync } from "@/lib/tournament-store";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const sp = request.nextUrl.searchParams;
    const limitParam = sp.get("limit");
    const limit = limitParam ? Number(limitParam) : undefined;
    const data = await listMatchesAndTiesAsync(id, {
      limit: limit && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : undefined,
      status: sp.get("status") || undefined,
      stage: sp.get("stage") || undefined,
      categoryId: sp.get("categoryId") || undefined,
    });
    return Response.json(data, {
      headers: {
        "Cache-Control": "private, max-age=0, must-revalidate",
      },
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to load matches." },
      { status: 500 },
    );
  }
}
