import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import { commitImportBatch, type ImportKind } from "@/lib/tournament-store";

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
    const body = (await request.json()) as {
      kind: ImportKind;
      base64Data: string;
      referenceDate?: string;
      clientMutationId?: string;
    };
    if (!body.base64Data || !["entries", "ranking", "team_rosters"].includes(body.kind)) {
      return Response.json({ error: "Invalid kind or missing base64Data." }, { status: 400 });
    }
    const clientMutationId =
      request.headers.get("idempotency-key") ??
      body.clientMutationId ??
      `import-${id}-${body.kind}-${Date.now()}`;

    const result = commitImportBatch(id, body.kind, Buffer.from(body.base64Data, "base64"), {
      actorId: auth.session.userId,
      actorRole: auth.session.role,
      clientMutationId,
      referenceDate: body.referenceDate,
    });
    return Response.json(result);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to commit import." },
      { status: 400 },
    );
  }
}
