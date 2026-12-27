import { NextRequest } from "next/server";
import { generateSampleTemplate, type IntakeKind } from "@/importers";

export async function GET(request: NextRequest) {
  try {
    const kindRaw = request.nextUrl.searchParams.get("kind") ?? "entries";
    const formatRaw = request.nextUrl.searchParams.get("format") ?? "xlsx";
    if (!["entries", "ranking", "team_rosters"].includes(kindRaw)) {
      return Response.json({ error: "Invalid template kind." }, { status: 400 });
    }
    const format = formatRaw === "csv" ? "csv" : "xlsx";
    const tpl = generateSampleTemplate(kindRaw as IntakeKind, format);
    return new Response(new Uint8Array(tpl.buffer), {
      status: 200,
      headers: {
        "Content-Type": tpl.contentType,
        "Content-Disposition": `attachment; filename="${tpl.filename}"`,
      },
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to generate template." },
      { status: 500 },
    );
  }
}
