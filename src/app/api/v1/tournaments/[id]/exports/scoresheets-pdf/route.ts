import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { generateScoreSheetsPdf } from "@/lib/exporters/pdf-generator";
import { getOrCreateTournament } from "@/lib/tournament-store";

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
  const t = getOrCreateTournament(id);
  const pdf = await generateScoreSheetsPdf(
    t.name,
    t.mode,
    [...t.matches.values()],
    [...t.teamTies.values()],
  );
  return new Response(Buffer.from(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${id}-scoresheets-2perA4.pdf"`,
    },
  });
}
