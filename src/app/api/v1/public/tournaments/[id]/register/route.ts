import { NextRequest } from "next/server";
import { registerPublicPlayerAsync } from "@/lib/tournament-store";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      name: string;
      club: string;
      phone: string;
      email?: string;
      gender: "MALE" | "FEMALE";
      dob: string;
      utr: string;
      categoryIds: string[];
      partnerName?: string;
      partnerPhone?: string;
    };
    const result = await registerPublicPlayerAsync(id, body);
    return Response.json(result, { status: 201 });
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 400;
    return Response.json(
      { error: err instanceof Error ? err.message : "Registration failed." },
      { status },
    );
  }
}
