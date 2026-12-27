import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { commitImportBatchAsync, type ImportKind } from "@/lib/tournament-store";

async function extractCommitUpload(request: NextRequest): Promise<{
  kind: ImportKind;
  buffer: Buffer;
  referenceDate?: string;
  clientMutationId?: string;
}> {
  const ct = request.headers.get("content-type") ?? "";
  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const kind = String(form.get("kind") ?? "") as ImportKind;
    const file = form.get("file");
    if (!file || typeof file === "string") {
      throw new Error("Missing file in multipart form data.");
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    return {
      kind,
      buffer,
      referenceDate: form.get("referenceDate") ? String(form.get("referenceDate")) : undefined,
      clientMutationId: form.get("clientMutationId")
        ? String(form.get("clientMutationId"))
        : undefined,
    };
  }

  const body = (await request.json()) as {
    kind: ImportKind;
    base64Data: string;
    referenceDate?: string;
    clientMutationId?: string;
  };
  if (!body.base64Data) {
    throw new Error("Missing base64Data.");
  }
  return {
    kind: body.kind,
    buffer: Buffer.from(body.base64Data, "base64"),
    referenceDate: body.referenceDate,
    clientMutationId: body.clientMutationId,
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
    const upload = await extractCommitUpload(request);
    if (!["entries", "ranking", "team_rosters"].includes(upload.kind)) {
      return Response.json({ error: "Invalid import kind." }, { status: 400 });
    }
    const clientMutationId =
      request.headers.get("idempotency-key") ??
      upload.clientMutationId ??
      `import-${id}-${upload.kind}-${Date.now()}`;

    const result = await commitImportBatchAsync(id, upload.kind, upload.buffer, {
      actorId: auth.session.userId,
      actorRole: auth.session.role,
      clientMutationId,
      referenceDate: upload.referenceDate,
    });
    return Response.json(result);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to commit import." },
      { status: 400 },
    );
  }
}
