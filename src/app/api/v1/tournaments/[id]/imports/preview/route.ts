import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { runImportPreviewWithDiffAsync, type ImportKind } from "@/lib/tournament-store";

function parseColumnMapping(raw: unknown): Record<string, number | null> | undefined {
  if (!raw) return undefined;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return typeof raw === "object" ? (raw as Record<string, number | null>) : undefined;
}

async function extractUpload(request: NextRequest): Promise<{
  kind: ImportKind;
  buffer: Buffer;
  sourceFileName?: string;
  sheetName?: string;
  headerRowIndex?: number;
  columnMapping?: Record<string, number | null>;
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
    const hdrRaw = form.get("headerRowIndex");
    const hdrNum = hdrRaw !== null && hdrRaw !== "" ? Number(hdrRaw) : NaN;
    return {
      kind,
      buffer,
      sourceFileName: file.name || undefined,
      sheetName: form.get("sheetName") ? String(form.get("sheetName")) : undefined,
      headerRowIndex: Number.isFinite(hdrNum) && hdrNum >= 0 ? Math.floor(hdrNum) : undefined,
      columnMapping: parseColumnMapping(form.get("columnMapping")),
      referenceDate: form.get("referenceDate") ? String(form.get("referenceDate")) : undefined,
      fuzzyThreshold: form.get("fuzzyThreshold") ? Number(form.get("fuzzyThreshold")) : undefined,
      defaultCategory: form.get("defaultCategory") ? String(form.get("defaultCategory")) : undefined,
    };
  }

  const body = (await request.json()) as {
    kind: ImportKind;
    base64Data: string;
    fileName?: string;
    sheetName?: string;
    headerRowIndex?: number;
    columnMapping?: Record<string, number | null>;
    referenceDate?: string;
    fuzzyThreshold?: number;
    defaultCategory?: string;
  };
  if (!body.base64Data) throw new Error("Missing base64Data.");
  return {
    kind: body.kind ?? "entries",
    buffer: Buffer.from(body.base64Data, "base64"),
    sourceFileName: body.fileName,
    sheetName: body.sheetName,
    headerRowIndex: body.headerRowIndex,
    columnMapping: parseColumnMapping(body.columnMapping),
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
    const { preview, diff } = await runImportPreviewWithDiffAsync(
      id,
      upload.kind,
      upload.buffer,
      {
        sourceFileName: upload.sourceFileName,
        sheetName: upload.sheetName,
        headerRowIndex: upload.headerRowIndex,
        columnMapping: upload.columnMapping,
        referenceDate: upload.referenceDate,
        fuzzyThreshold: upload.fuzzyThreshold,
        defaultCategory: upload.defaultCategory,
      },
    );
    return Response.json({ dryRun: true, kind: upload.kind, preview, diff });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to preview import." },
      { status: 400 },
    );
  }
}
