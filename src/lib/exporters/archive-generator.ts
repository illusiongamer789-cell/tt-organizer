import { zipSync, strToU8 } from "fflate";
import * as XLSX from "xlsx";
import {
  buildAndSavePressResultAsync,
  buildTournamentSnapshotAsync,
  listMatchesAndTiesAsync,
} from "@/lib/tournament-store";
import { generatePressResultPdf, generateScoreSheetsPdf } from "./pdf-generator";

/**
 * Builds a 1-click offline backup ZIP archive containing:
 * - `tournament.json` (complete relational snapshot from Postgres when configured)
 * - `tournament.xlsx` (human-readable multi-tab Excel workbook)
 * - `scoresheets.pdf` (exact 2-per-A4 portrait cards)
 * - `press-result.pdf` (Roll of Honour & Key Results bulletin)
 */
export async function buildTournamentArchiveZip(tournamentId: string): Promise<Uint8Array> {
  const [snapshot, pressBulletin, liveData] = await Promise.all([
    buildTournamentSnapshotAsync(tournamentId),
    buildAndSavePressResultAsync(tournamentId),
    listMatchesAndTiesAsync(tournamentId),
  ]);

  const wb = XLSX.utils.book_new();
  const snapEntries = (snapshot as { entries?: Array<Record<string, unknown>> }).entries ?? [];
  const entriesRows = snapEntries.map((e) => ({
    "Entry ID": e.entryCode ?? "",
    "Player Name": e.playerName ?? "",
    Event: e.categoryName ?? "",
    "Club / School": e.clubCanonical ?? "",
    Seed: e.seed ?? "",
    "Phone / WhatsApp": e.phone ?? "",
    "Paid Status": e.paidStatus ?? "",
    "Entry Status": e.entryStatus ?? "",
    DOB: e.dobIso ?? "",
    "Fee (INR)": e.feeInr ?? 0,
    "Tx Refs": Array.isArray(e.txRefs) ? e.txRefs.join(" | ") : "",
    Warnings: Array.isArray(e.warnings)
      ? e.warnings
          .map((w) => (typeof w === "string" ? w : ((w as { code?: string })?.code ?? "")))
          .join(", ")
      : "",
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(entriesRows.length ? entriesRows : [{ Info: "No entries" }]),
    "Entries",
  );

  const scheduleRows = liveData.matches.map((m) => ({
    "Match ID": m.id,
    Category: m.categoryName,
    Stage: m.stage,
    Round: m.roundLabel,
    Table: m.tableNo ?? "",
    "Player 1": m.p1Name,
    "Player 2": m.p2Name,
    Status: m.status,
    Score: m.rawScore ?? "",
    Winner: m.winnerName ?? "",
    DrawRef: m.drawRef,
    NextMatchId: m.nextMatchId ?? "",
    NextSide: m.nextSide ?? "",
    Version: m.version,
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(scheduleRows.length ? scheduleRows : [{ Info: "No matches" }]),
    "Schedule",
  );

  const snapTeams = (snapshot as { teams?: Array<Record<string, unknown>> }).teams ?? [];
  const teamRows = snapTeams.map((tm) => ({
    "Team ID": tm.teamCode ?? tm.id ?? "",
    Name: tm.name ?? "",
    Category: tm.category ?? "",
    "Unit/State": tm.clubCanonical ?? "",
    Seed: tm.seed ?? "",
    "Lineup Status": tm.eligibilityStatus ?? "PENDING",
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(teamRows.length ? teamRows : [{ Info: "No teams" }]),
    "TeamRosters",
  );

  const rubberRows = liveData.teamTies.flatMap((tie) =>
    tie.rubbers.map((rb) => ({
      "Tie ID": tie.tieId,
      Category: tie.category,
      Stage: tie.stage,
      Format: tie.format,
      "Team A": tie.teamA?.name ?? "",
      "Team X": tie.teamX?.name ?? "",
      Rubber: rb.code,
      Pairing: rb.label,
      "Player(s) A": rb.teamAPlayerIds.join(" / "),
      "Player(s) X": rb.teamXPlayerIds.join(" / "),
      "Rubber Score": rb.rawScore ?? "",
      Status: rb.isDead ? "DEAD" : rb.status,
      "Team Score": `${tie.rubbersWonA}-${tie.rubbersWonX}`,
      "Tie Winner": tie.winnerTeam?.name ?? "",
    })),
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(rubberRows.length ? rubberRows : [{ Info: "No rubbers" }]),
    "TeamMatches",
  );

  const pressRows = pressBulletin.keyResults.map((k) => ({
    Category: k.category,
    Round: k.round,
    Winner: k.winner,
    Score: k.score,
    Bulletin: k.bulletinText,
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(pressRows.length ? pressRows : [{ Info: "No press results" }]),
    "PressResult",
  );

  const snapAudits = (snapshot as { auditLogs?: Array<Record<string, unknown>> }).auditLogs ?? [];
  const auditRows = snapAudits.map((a) => ({
    ID: a.id ?? "",
    Action: a.action ?? "",
    Match: a.matchId ?? "",
    MutationID: a.clientMutationId ?? "",
    Reason: a.reason ?? "",
    CreatedAt: a.createdAt ?? "",
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(auditRows.length ? auditRows : [{ Info: "No audit logs" }]),
    "AuditLog",
  );

  const xlsxBytes = new Uint8Array(
    XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer,
  );

  const [scoreSheetsPdf, pressPdf] = await Promise.all([
    generateScoreSheetsPdf(
      liveData.tournament.name,
      liveData.tournament.mode,
      liveData.matches,
      liveData.teamTies,
    ),
    generatePressResultPdf(pressBulletin),
  ]);

  return zipSync({
    "tournament.json": strToU8(JSON.stringify(snapshot, null, 2)),
    "tournament.xlsx": xlsxBytes,
    "scoresheets.pdf": scoreSheetsPdf,
    "press-result.pdf": pressPdf,
  });
}
