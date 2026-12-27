import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuthResponse } from "@/lib/auth";
import { createTournamentAsync, listTournamentsAsync } from "@/lib/tournament-store";

const createTournamentSchema = z.object({
  name: z.string().trim().min(2, "Tournament name is required.").max(140),
  slug: z.string().trim().max(64).optional(),
  organiser: z.string().trim().max(140).optional(),
  venue: z.string().trim().max(180).optional(),
  level: z.enum(["DISTRICT", "STATE", "NATIONAL", "OPEN"]).default("DISTRICT"),
  mode: z.enum(["DIRECT_KO", "GROUPS_TO_KO", "TEAM"]).default("GROUPS_TO_KO"),
  tablesCount: z.coerce.number().int().min(1).max(64).default(6),
  startDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  endDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  playAllRubbersInGroups: z.boolean().default(false),
  upiId: z.string().trim().max(120).optional(),
  payeeName: z.string().trim().max(120).optional(),
});

export async function GET() {
  try {
    const tournaments = await listTournamentsAsync();
    return Response.json({ tournaments });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to load tournaments." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthResponse(request.headers, ["DIRECTOR"]);
  if (!auth.ok) return auth.response;

  try {
    const raw = await request.json();
    const parsed = createTournamentSchema.safeParse(raw);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid tournament details.",
          issues: parsed.error.issues,
        },
        { status: 400 },
      );
    }

    const d = parsed.data;
    const created = await createTournamentAsync({
      name: d.name,
      slug: d.slug,
      organiser: d.organiser,
      venue: d.venue,
      level: d.level,
      mode: d.mode,
      tablesCount: d.tablesCount,
      startDate: d.startDate || null,
      endDate: d.endDate || null,
      playAllRubbersInGroups: d.playAllRubbersInGroups,
      upiId: d.upiId,
      payeeName: d.payeeName,
    });
    return Response.json({ tournament: created }, { status: 201 });
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 400;
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to create tournament." },
      { status },
    );
  }
}
