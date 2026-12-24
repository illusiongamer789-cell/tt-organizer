import { zipSync, strToU8 } from "fflate";
import * as XLSX from "xlsx";
import {
  buildAndSavePressResult,
  buildTournamentJsonSnapshot,
  getOrCreateTournament,
} from "@/lib/tournament-store";
import { generatePressResultPdf, generateScoreSheetsPdf } from "./pdf-generator";

/**
 * Builds a 1-click offline backup ZIP archive containing:
 * - `tournament.json` (complete relational snapshot for exact restore)
 * - `tournament.xlsx` (human-readable multi-tab Excel workbook)
 * - `scoresheets.pdf` (exact 2-per-A4 portrait cards)
 * - `press-result.pdf` (Roll of Honour & Key Results bulletin)
 */
export async function buildTournamentArchiveZip(tournamentId: string): Promise<Uint8Array> {
  const t = getOrCreateTournament(tournamentId);
  const snapshot = buildTournamentJsonSnapshot(tournamentId);
  const pressBulletin = t.latestPressResult ?? buildAndSavePressResult(tournamentId);

  // Build Excel workbook mirroring legacy workbook tabs
  const wb = XLSX.utils.book_new();

  const entriesRows = t.entries.map((e) => ({
    "Entry ID": e.entryCode,
    "Player Name": e.playerName,
    Event: e.categoryName,
    "Club / School": e.clubCanonical,
    Seed: e.seed ?? "",
    "Phone / WhatsApp": e.phone,
    "Paid Status": e.paidStatus,
    "Entry Status": e.entryStatus,
    DOB: e.dobIso ?? "",
    "Fee (INR)": e.feeInr,
    "Tx Refs": e.transactions.map((tx) => tx.referenceCode).join(" | "),
    Warnings: e.warnings.map((w) => w.code).join(", "),
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(entriesRows.length ? entriesRows : [{ Info: "No entries" }]),
    "Entries",
  );

  const scheduleRows = [...t.matches.values()].map((m) => ({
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

  const teamRows = t.teams.map((tm) => ({
    "Team ID": tm.id,
    Name: tm.name,
    Category: tm.category,
    "Unit/State": tm.clubCanonical,
    Seed: tm.seed ?? "",
    "Lineup Status": tm.eligibilityStatus ?? "PENDING",
    Players: tm.players.map((p) => `${p.name}${p.isReserve ? " (R)" : ""}`).join(", "),
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(teamRows.length ? teamRows : [{ Info: "No teams" }]),
    "TeamRosters",
  );

  const rubberRows = [...t.teamTies.values()].flatMap((tie) =>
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

  const auditRows = t.auditLogs.map((a) => ({
    ID: a.id,
    Time: a.createdAt,
    Actor: `${a.actorId} (${a.actorRole})`,
    Action: a.action,
    Match: a.matchId ?? "",
    Rubber: a.rubberId ?? "",
    Reason: a.reason ?? "",
  }));
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(auditRows.length ? auditRows : [{ Info: "No audit logs" }]),
    "AuditLog",
  );

  const xlsxBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  const scoresPdf = await generateScoreSheetsPdf(
    t.name,
    t.mode,
    [...t.matches.values()],
    [...t.teamTies.values()],
  );
  const pressPdf = await generatePressResultPdf(pressBulletin);

  return zipSync(
    {
      "tournament.json": strToU8(JSON.stringify(snapshot, null, 2)),
      "tournament.xlsx": new Uint8Array(xlsxBuf),
      "scoresheets.pdf": scoresPdf,
      "press-result.pdf": pressPdf,
    },
    { level: 6 },
  );
}
