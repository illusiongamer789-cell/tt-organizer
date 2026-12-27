import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { runImportPreviewAsync, type ImportKind } from "@/lib/tournament-store";

async function extractUpload(request: NextRequest): Promise<{
  kind: ImportKind;
  buffer: Buffer;
  referenceDate?: string;
  fuzzyThreshold?: number;
  defaultCategory?: string;
}> {
  const ct = request.headers.get("content-type") ?? "";
  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const kind = String(form.get("kind") ?? "entries") as ImportKind;
    const file = form.get("file");
    if (!file || typeof file === "string") {
      throw new Error("Missing file in multipart form data.");
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    return {
      kind,
      buffer,
      referenceDate: form.get("referenceDate") ? String(form.get("referenceDate")) : undefined,
      fuzzyThreshold: form.get("fuzzyThreshold") ? Number(form.get("fuzzyThreshold")) : undefined,
      defaultCategory: form.get("defaultCategory") ? String(form.get("defaultCategory")) : undefined,
    };
  }

  const body = (await request.json()) as {
    kind: ImportKind;
    base64Data: string;
    referenceDate?: string;
    fuzzyThreshold?: number;
    defaultCategory?: string;
  };
  if (!body.base64Data) throw new Error("Missing base64Data.");
  return {
    kind: body.kind ?? "entries",
    buffer: Buffer.from(body.base64Data, "base64"),
    referenceDate: body.referenceDate,
    fuzzyThreshold: body.fuzzyThreshold,
    defaultCategory: body.defaultCategory,
  };
}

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
    const { id } = await context.params;
    const upload = await extractUpload(request);
    if (!["entries", "ranking", "team_rosters"].includes(upload.kind)) {
      return Response.json({ error: "Invalid import kind." }, { status: 400 });
    }
    const preview = await runImportPreviewAsync(id, upload.kind, upload.buffer, {
      referenceDate: upload.referenceDate,
      fuzzyThreshold: upload.fuzzyThreshold,
      defaultCategory: upload.defaultCategory,
    });
    return Response.json({ dryRun: true, kind: upload.kind, preview });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to preview import." },
      { status: 400 },
    );
  }
}
