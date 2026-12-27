import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { generateScoreSheetsPdf } from "@/lib/exporters/pdf-generator";
import { listMatchesAndTiesAsync } from "@/lib/tournament-store";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, [
    "DIRECTOR",
    "CHIEF_REFEREE",
    "REGISTRATION_DESK",
  ]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const data = await listMatchesAndTiesAsync(id);
  const pdf = await generateScoreSheetsPdf(
    data.tournament.name,
    data.tournament.mode,
    data.matches,
    data.teamTies,
  );
  return new Response(Buffer.from(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${id}-scoresheets-2perA4.pdf"`,
    },
  });
}
