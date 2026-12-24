import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  parseTeamPlayerCell,
  previewTeamRostersImport,
} from "../src/importers/team-rosters-importer";

function buildCsvBuffer(rows: string[][]): Buffer {
  const csv = rows
    .map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(","))
    .join("\n");
  return Buffer.from(csv, "utf8");
}

function buildXlsxBuffer(rows: unknown[][]): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, "TeamRosters");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("TeamRosters Importer", () => {
  it("parses inline Player Name (ID / DOB / Gender) and reserve tags", () => {
    const p1 = parseTeamPlayerCell("Ved Panchal (TTAB-2026-101 / 2008-04-12 / M)", 1);
    expect(p1).not.toBeNull();
    expect(p1!.name).toBe("Ved Panchal");
    expect(p1!.externalId).toBe("TTAB-2026-101");
    expect(p1!.dobIso).toBe("2008-04-12");
    expect(p1!.gender).toBe("MALE");
    expect(p1!.isReserve).toBe(false);

    const res = parseTeamPlayerCell("Rohan Shah (R) [TTAB-2026-102 / 15 May 2010]", 4);
    expect(res!.name).toBe("Rohan Shah");
    expect(res!.isReserve).toBe(true);
    expect(res!.dobIso).toBe("2010-05-15");
  });

  it("validates min/max 3-5 players, within-team & cross-team duplicates, and DOB/gender cutoffs (CSV)", () => {
    const headers = [
      "Team ID",
      "Team Name",
      "Category",
      "Unit/District/State",
      "Seed",
      "Captain",
      "Contact",
      "Paid Status",
      "Fee",
      "Player 1 (ID/DOB)",
      "Player 2 (ID/DOB)",
      "Player 3 (ID/DOB)",
      "Player 4 (ID/DOB)",
      "Player 5 (ID/DOB)",
      "Reserve Flag",
      "Lineup Status",
    ];

    const rows = [
      headers,
      // Valid team (4 main + 1 reserve via Reserve Flag = P5)
      [
        "T-01", "Baroda Lions", "U-19 Boys Singles", "Parul", "1", "Ved Panchal", "9876543210", "Paid", "1500",
        "Ved Panchal (TTAB-2026-001 / 2008-05-10 / M)",
        "Jalay Mehta (TTAB-2026-002 / 2009-02-14 / M)",
        "Tirth Soni (TTAB-2026-003 / 2009-09-21 / M)",
        "Aum Dave (TTAB-2026-004 / 2010-01-01 / M)",
        "Rohan Shah (TTAB-2026-005 / 2010-03-04 / M)",
        "P5",
        "VALID",
      ],
      // Invalid: only 2 main players + cross-team duplicate (Ved Panchal) + declared VALID mismatch
      [
        "T-02", "City Challengers", "U-19 Boys Singles", "City TT", "2", "Karan Patel", "9876543211", "Pending", "1500",
        "Ved Panchal (TTAB-2026-001 / 2008-05-10 / M)",
        "Karan Patel (TTAB-2026-010 / 2009-07-01 / M)",
        "",
        "",
        "",
        "",
        "VALID",
      ],
      // Invalid: within-team duplicate + over-age player + wrong gender for U-19 Boys
      [
        "T-03", "Alpha Mixed", "U-19 Boys Singles", "Shakti club of sports", "3", "Senior A", "9876543212", "Paid", "1500",
        "Senior A (TTAB-2026-020 / 2005-01-01 / M)",
        "Senior A (TTAB-2026-020 / 2005-01-01 / M)",
        "Priya Shah (TTAB-2026-021 / 2009-04-04 / F)",
        "Dev Joshi (TTAB-2026-022 / 2009-06-06 / M)",
        "",
        "",
        "PENDING",
      ],
    ];

    const preview = previewTeamRostersImport(buildCsvBuffer(rows), {
      referenceDate: "2026-09-11",
    });

    expect(preview.teamsCount).toBe(3);
    expect(preview.validTeamsCount).toBe(1);
    expect(preview.invalidTeamsCount).toBe(2);
    expect(preview.duplicateCrossTeamCount).toBe(1);

    const t1 = preview.teams[0]!;
    expect(t1.computedEligibilityStatus).toBe("VALID");
    expect(t1.unitCanonical).toBe("Parul University"); // club alias resolved!
    expect(t1.seed).toBe(1);
    expect(t1.players.filter((p) => !p.isReserve)).toHaveLength(4);
    expect(t1.players.filter((p) => p.isReserve)).toHaveLength(1);
    expect(t1.players[4]!.name).toBe("Rohan Shah");

    const t2 = preview.teams[1]!;
    expect(t2.computedEligibilityStatus).toBe("INVALID");
    expect(t2.eligibilityErrors.some((e) => e.includes("minimum required is 3"))).toBe(true);
    expect(t2.eligibilityErrors.some((e) => e.includes("already registered on \"Baroda Lions\""))).toBe(true);
    expect(t2.warnings.some((w) => w.code === "DECLARED_STATUS_MISMATCH")).toBe(true);

    const t3 = preview.teams[2]!;
    expect(t3.computedEligibilityStatus).toBe("INVALID");
    expect(t3.unitCanonical).toBe("Shakti Sports Club");
    expect(t3.eligibilityErrors.some((e) => e.includes("multiple times inside"))).toBe(true);
    expect(t3.eligibilityErrors.some((e) => e.includes("over-age"))).toBe(true);
    expect(t3.eligibilityErrors.some((e) => e.includes("gender (FEMALE)"))).toBe(true);
  });

  it("parses XLSX buffer with standalone Reserve player name and veteran maxDob check", () => {
    const rows = [
      ["Team ID", "Name", "Category", "Unit/State", "Seed", "Captain", "Contact", "Paid", "Fee", "Player 1", "Player 2", "Player 3", "Reserve", "Lineup Status"],
      ["V-1", "Vet Masters", "Veteran 49+ Men's Singles", "TTAB", "1", "Paresh", "9824018464", "Paid", "1200", "Paresh Dhruva (1959-04-27)", "Trushar Upadhyay (1970-12-25)", "Himanshu Patel (1975-05-18)", "Arvind (1965-01-01)", "VALID"],
      ["V-2", "Too Young Vet", "Veteran 49+ Men's Singles", "Deesha", "2", "Young", "9999999999", "Paid", "1200", "Young Guy (1990-01-01)", "Vet Two (1970-01-01)", "Vet Three (1969-01-01)", "", "PENDING"],
    ];

    const preview = previewTeamRostersImport(buildXlsxBuffer(rows), {
      referenceDate: "2026-09-11",
    });

    expect(preview.teams[0]!.computedEligibilityStatus).toBe("VALID");
    expect(preview.teams[0]!.players.some((p) => p.isReserve && p.name === "Arvind")).toBe(true);
    expect(preview.teams[1]!.computedEligibilityStatus).toBe("INVALID");
    expect(preview.teams[1]!.eligibilityErrors.some((e) => e.includes("under-age for veteran"))).toBe(true);
  });
});
