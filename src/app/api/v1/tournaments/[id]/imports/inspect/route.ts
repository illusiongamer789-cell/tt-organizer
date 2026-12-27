import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { inspectWorkbookSheets, type IntakeKind } from "@/importers";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, [
    "DIRECTOR",
    "CHIEF_REFEREE",
    "REGISTRATION_DESK",
  ]);
  if (!auth.ok) return auth.response;

  try {
    await context.params;
    const form = await request.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") {
      return Response.json({ error: "Missing workbook file." }, { status: 400 });
    }
    const kindRaw = String(form.get("kind") ?? "").trim();
    const kindHint =
      kindRaw === "entries" || kindRaw === "ranking" || kindRaw === "team_rosters"
        ? (kindRaw as IntakeKind)
        : undefined;

    const buffer = Buffer.from(await file.arrayBuffer());
    const result = inspectWorkbookSheets(buffer, kindHint);
    return Response.json({
      fileName: file.name,
      ...result,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to inspect workbook." },
      { status: 400 },
    );
  }
}
