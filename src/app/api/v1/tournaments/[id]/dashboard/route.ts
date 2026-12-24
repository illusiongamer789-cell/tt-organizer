import { NextRequest } from "next/server";
import { requireAuthResponse } from "@/lib/auth";
import {
  getDashboardKPIsAsync,
  updateTournamentSettingsAsync,
} from "@/lib/tournament-store";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, ["PUBLIC"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const kpis = await getDashboardKPIsAsync(id);
  return Response.json(kpis);
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthResponse(request.headers, ["DIRECTOR", "CHIEF_REFEREE"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const body = (await request.json()) as {
    mode?: "DIRECT_KO" | "GROUPS_TO_KO" | "TEAM";
    playAllRubbersInGroups?: boolean;
    directKoSeeds?: number;
    tablesCount?: number;
  };
  const kpis = await updateTournamentSettingsAsync(id, body);
  return Response.json(kpis);
}
