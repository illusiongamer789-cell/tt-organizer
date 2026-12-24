import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { buildTournamentArchiveZip } from "@/lib/exporters/archive-generator";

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
  const zipBytes = await buildTournamentArchiveZip(id);
  return new Response(Buffer.from(zipBytes), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${id}-archive.zip"`,
    },
  });
}
