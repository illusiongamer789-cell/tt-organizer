import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { generatePressResultPdf } from "@/lib/exporters/pdf-generator";
import { buildAndSavePressResult, getOrCreateTournament } from "@/lib/tournament-store";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, ["PUBLIC"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const t = getOrCreateTournament(id);
  const bulletin = t.latestPressResult ?? buildAndSavePressResult(id);
  const pdf = await generatePressResultPdf(bulletin);
  return new Response(Buffer.from(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${id}-press-result.pdf"`,
    },
  });
}
