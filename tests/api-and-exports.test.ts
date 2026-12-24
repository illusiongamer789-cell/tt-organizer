import { unzipSync, strFromU8 } from "fflate";
import { PDFDocument } from "pdf-lib";
import * as XLSX from "xlsx";
import { beforeEach, describe, expect, it } from "vitest";
import { getRequiredRolesForApi, requireAuthResponse } from "../src/lib/auth";
import { buildTournamentArchiveZip } from "../src/lib/exporters/archive-generator";
import {
  generatePressResultPdf,
  generateScoreSheetsPdf,
} from "../src/lib/exporters/pdf-generator";
import {
  buildAndSavePressResult,
  commitImportBatch,
  ConflictError,
  generateDrawForCategory,
  generateGroupsForCategory,
  getDashboardKPIs,
  getOrCreateTournament,
  manageTieLineup,
  recordMatchScore,
  recordRubberScore,
  repairDrawsForCategory,
  resetTournamentStore,
} from "../src/lib/tournament-store";
import { readFileSync } from "node:fs";

const ENTRIES_XLSX = "/home/antigravity/upload/Entries - BDTTC-2026 (2).xlsx";
const RANKING_XLSX = "/home/antigravity/upload/Ranking 2026-27 TTAB.xlsx";

describe("RBAC Auth Guards", () => {
  it("protects mutating endpoints and allows public read endpoints", async () => {
    expect(getRequiredRolesForApi("GET", "/api/v1/tournaments/x/dashboard")).toEqual(["PUBLIC"]);
    expect(getRequiredRolesForApi("GET", "/api/v1/tournaments/x/exports/scoresheets-pdf")).toContain("DIRECTOR");
    expect(getRequiredRolesForApi("POST", "/api/v1/matches/bulk-score")).toEqual(["DIRECTOR", "CHIEF_REFEREE"]);

    const anon = await requireAuthResponse(new Headers(), ["DIRECTOR", "CHIEF_REFEREE"]);
    expect(anon.ok).toBe(false);
    if (!anon.ok) expect(anon.response.status).toBe(401);

    const umpireHeaders = new Headers({ "x-tt-role": "UMPIRE" });
    const umpireBulk = await requireAuthResponse(umpireHeaders, ["DIRECTOR", "CHIEF_REFEREE"]);
    expect(umpireBulk.ok).toBe(false);
    if (!umpireBulk.ok) expect(umpireBulk.response.status).toBe(403);

    const refHeaders = new Headers({ "x-tt-role": "CHIEF_REFEREE" });
    const refOk = await requireAuthResponse(refHeaders, ["DIRECTOR", "CHIEF_REFEREE"]);
    expect(refOk.ok).toBe(true);
  });
});

describe("End-to-End Store API, PDF (2-per-A4) & ZIP Archive", () => {
  beforeEach(() => {
    resetTournamentStore("test-t");
  });

  it("imports real Entries + Ranking, generates groups/draws, scores with 409 conflict & idempotent replay, and exports valid 2-per-A4 PDF + ZIP", async () => {
    const entriesBuf = readFileSync(ENTRIES_XLSX);
    const rankingBuf = readFileSync(RANKING_XLSX);

    const impE = commitImportBatch("test-t", "entries", entriesBuf, {
      actorId: "u1",
      actorRole: "DIRECTOR",
      clientMutationId: "imp-entries-1",
      referenceDate: "2026-09-11",
    });
    expect(impE.committedCount).toBe(377);

    const impR = commitImportBatch("test-t", "ranking", rankingBuf, {
      actorId: "u1",
      actorRole: "DIRECTOR",
      clientMutationId: "imp-ranking-1",
    });
    expect(impR.committedCount).toBeGreaterThan(100);

    // Generate Men's Open Singles Stage 1 groups (47 entries -> 16 direct seeds + 31 in groups)
    const grp = generateGroupsForCategory("test-t", "Men's Open Singles");
    expect(grp.fallbackToDirectKo).toBe(false);
    expect(grp.groupsCount).toBeGreaterThanOrEqual(7);

    // Generate Women's Open Singles Direct KO (14 entries)
    const wsDraw = generateDrawForCategory("test-t", "Women's Open Singles", {
      forceDirectKo: true,
      playThirdPlace: true,
    });
    expect(wsDraw.drawSize).toBe(16);

    // Score first playable match + verify idempotent replay + optimistic 409 conflict
    const t = getOrCreateTournament("test-t");
    const playable = [...t.matches.values()].find(
      (m) => m.categoryName === "Women's Open Singles" && m.status === "QUEUED",
    )!;

    const first = recordMatchScore("test-t", playable.id, {
      rawScore: "11-6, 11-8, 11-9",
      expectedVersion: 1,
      clientMutationId: "score-mut-1",
      actorId: "ump1",
      actorRole: "UMPIRE",
    });
    expect(first.replayed).toBe(false);
    expect(first.match.version).toBe(2);

    // Replay same clientMutationId -> idempotent, does NOT bump version
    const replay = recordMatchScore("test-t", playable.id, {
      rawScore: "11-6, 11-8, 11-9",
      expectedVersion: 1,
      clientMutationId: "score-mut-1",
      actorId: "ump1",
      actorRole: "UMPIRE",
    });
    expect(replay.replayed).toBe(true);

    // Stale version with NEW mutationId -> 409 ConflictError!
    expect(() =>
      recordMatchScore("test-t", playable.id, {
        rawScore: "3-0",
        expectedVersion: 1,
        clientMutationId: "score-mut-stale",
        actorId: "ump2",
        actorRole: "UMPIRE",
      }),
    ).toThrow(ConflictError);

    // Force override succeeds for CHIEF_REFEREE
    const overridden = recordMatchScore("test-t", playable.id, {
      rawScore: "3-1",
      expectedVersion: 1,
      forceOverride: true,
      reason: "Signed paper card verified",
      clientMutationId: "score-mut-override",
      actorId: "ref1",
      actorRole: "CHIEF_REFEREE",
    });
    expect(overridden.match.version).toBe(3);

    // Repair draws check
    const rep = repairDrawsForCategory("test-t", "Women's Open Singles");
    expect(rep.repairedLinks).toBe(0);

    // Dashboard KPIs
    const kpis = getDashboardKPIs("test-t");
    expect(kpis.mode).toBe("GROUPS_TO_KO");
    expect(kpis.counts.activeEntries).toBe(376);
    expect(kpis.counts.matchesDone).toBe(1);

    // Exact 2-per-A4 Score Sheets PDF verification
    const wsMatches = [...t.matches.values()].filter(
      (m) => m.categoryName === "Women's Open Singles" && m.status !== "BYE" && m.status !== "DIRECT_SEED",
    );
    const pdfBytes = await generateScoreSheetsPdf(t.name, "GROUPS_TO_KO", wsMatches, []);
    expect(Buffer.from(pdfBytes).subarray(0, 5).toString("ascii")).toBe("%PDF-");
    const parsedPdf = await PDFDocument.load(pdfBytes);
    expect(parsedPdf.getPageCount()).toBe(Math.ceil(wsMatches.length / 2));

    // PressResult PDF
    const bulletin = buildAndSavePressResult("test-t");
    const pressPdf = await generatePressResultPdf(bulletin);
    expect(Buffer.from(pressPdf).subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // 1-Click ZIP archive verification
    const zipBytes = await buildTournamentArchiveZip("test-t");
    const files = unzipSync(zipBytes);
    expect(Object.keys(files).sort()).toEqual([
      "press-result.pdf",
      "scoresheets.pdf",
      "tournament.json",
      "tournament.xlsx",
    ]);

    const snapshot = JSON.parse(strFromU8(files["tournament.json"]!));
    expect(snapshot.entries).toHaveLength(377);
    expect(snapshot.auditLogs.length).toBeGreaterThanOrEqual(4);

    const wb = XLSX.read(files["tournament.xlsx"]!, { type: "buffer" });
    expect(wb.SheetNames).toContain("Entries");
    expect(wb.SheetNames).toContain("Schedule");
    expect(wb.SheetNames).toContain("PressResult");
    expect(wb.SheetNames).toContain("AuditLog");
  });

  it("handles Team mode dashboard, lineup lock, reserve sub, dead rubbers, and Team 2-per-A4 PDF", async () => {
    const t = getOrCreateTournament("test-t");
    t.mode = "TEAM";
    t.playAllRubbersInGroups = false;

    const csv = [
      "Team ID,Team Name,Category,Unit/State,Seed,Captain,Contact,Paid Status,Fee,Player 1,Player 2,Player 3,Player 4,Reserve Flag,Lineup Status",
      "T1,TTAB A,Men's Team,TTAB,1,P1,9000000001,Paid,1500,A1,A2,A3,A4,P4,VALID",
      "T2,Deesha A,Men's Team,Deesha,2,X1,9000000002,Paid,1500,X1,X2,X3,X4,P4,VALID",
    ].join("\n");

    commitImportBatch("test-t", "team_rosters", Buffer.from(csv, "utf8"), {
      actorId: "u1",
      actorRole: "DIRECTOR",
      clientMutationId: "imp-team-1",
    });

    generateGroupsForCategory("test-t", "Men's Team", { groupSize: 2 });
    const tie = [...t.teamTies.values()][0]!;

    manageTieLineup("test-t", tie.tieId, {
      type: "SUBMIT",
      side: "A",
      assignments: { A: "T1-P1", B: "T1-P2", C: "T1-P3" },
    });
    manageTieLineup("test-t", tie.tieId, {
      type: "SUBMIT",
      side: "X",
      assignments: { X: "T2-P1", Y: "T2-P2", Z: "T2-P3" },
    });

    // Score R1..R3 -> clinch 3-0, auto-lock lineups, mark R4/R5 DEAD
    recordRubberScore("test-t", `${tie.tieId}::R1`, {
      rawScore: "3-0",
      clientMutationId: "rb-1",
      actorId: "ump1",
      actorRole: "UMPIRE",
    });
    const r2 = recordRubberScore("test-t", `${tie.tieId}::R2`, {
      rawScore: "3-1",
      clientMutationId: "rb-2",
      actorId: "ump1",
      actorRole: "UMPIRE",
    });
    expect(r2.result.lineupLockedA).toBe(true);

    const r3 = recordRubberScore("test-t", `${tie.tieId}::R3`, {
      rawScore: "3-0",
      clientMutationId: "rb-3",
      actorId: "ump1",
      actorRole: "UMPIRE",
    });
    expect(r3.result.deadRubbers).toEqual(["R4", "R5"]);
    expect(r3.result.winnerTeam).toBe("TTAB A");

    const kpis = getDashboardKPIs("test-t");
    expect(kpis.mode).toBe("TEAM");
    expect(kpis.counts.deadRubbers).toBe(2);
    expect(kpis.counts.tiesDone).toBe(1);

    const teamPdf = await generateScoreSheetsPdf(t.name, "TEAM", [], [...t.teamTies.values()]);
    const parsed = await PDFDocument.load(teamPdf);
    expect(parsed.getPageCount()).toBe(1); // 1 tie card fits on 1 A4 portrait page (2/A4 layout)
  });
});
