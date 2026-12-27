import { NextRequest } from "next/server";
import { getDrawsAndBracketsAsync } from "@/lib/tournament-store";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const category = request.nextUrl.searchParams.get("category") || undefined;
    const data = await getDrawsAndBracketsAsync(id, { category });
    return Response.json(data, {
      headers: {
        "Cache-Control": "private, max-age=0, must-revalidate",
      },
    });
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 500;
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to load draws." },
      { status },
    );
  }
}
