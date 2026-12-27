import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import {
  autoMapHeaders,
  buildErrorRowsCsv,
  computeMergeDiff,
  generateSampleTemplate,
  inspectWorkbookSheets,
  previewEntriesImport,
  previewRankingImport,
} from "../src/importers";
import {
  commitImportBatchAsync,
  getOrCreateTournament,
  resetTournamentStore,
  runImportPreviewWithDiffAsync,
} from "../src/lib/tournament-store";

describe("Multi-Step Intake Pipeline: Multi-Sheet, Alias Mapping, Diff & Error CSV", () => {
  it("auto-maps common Indian TT association column aliases accurately", () => {
    const headers = [
      "Sr. No.",
      "Athlete",
      "YoB",
      "District",
      "Age Group",
      "Ranking",
      "Mobile",
      "Amount",
      "Payment Status",
      "UTR",
    ];
    const { mapping, matchedCount } = autoMapHeaders(headers, "entries");
    expect(matchedCount).toBeGreaterThanOrEqual(9);
    expect(mapping.playerName).toBe(1);
    expect(mapping.dob).toBe(2);
    expect(mapping.club).toBe(3);
    expect(mapping.category).toBe(4);
    expect(mapping.seed).toBe(5);
    expect(mapping.phone).toBe(6);
    expect(mapping.fee).toBe(7);
    expect(mapping.paidStatus).toBe(8);
    expect(mapping.utr).toBe(9);
  });

  it("inspects multi-sheet workbooks and auto-selects the most relevant tab per kind", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([["Notes"], ["District Championship Guidelines"]]),
      "Instructions",
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { Athlete: "Aarav Patel", District: "Surat", "Age Group": "Men's Open Singles", Mobile: "9876543210", Amount: 500 },
      ]),
      "Player Entries",
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { Category: "Men's Open Singles", "Players Name": "Aarav Patel", "Total Points": 620, "Final Ranking": 1 },
      ]),
      "Seedings",
    );
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const entriesScan = inspectWorkbookSheets(buf, "entries");
    expect(entriesScan.sheets).toHaveLength(3);
    expect(entriesScan.recommendedSheet).toBe("Player Entries");

    const rankingScan = inspectWorkbookSheets(buf, "ranking");
    expect(rankingScan.recommendedSheet).toBe("Seedings");
  });

  it("computes accurate ranking-to-entry merge diffs and supports optional placeholder creation", async () => {
    const slug = "intake-diff-2027";
    resetTournamentStore(slug);

    // Commit 2 entries using Indian TT aliases with manual mapping
    const entriesWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      entriesWb,
      XLSX.utils.json_to_sheet([
        { Athlete: "Aarav Patel", District: "Surat", "Age Group": "Men's Open Singles", Mobile: "9876543210", Amount: 500, "Payment Status": "VERIFIED" },
        { Athlete: "Vivaan Shah", District: "Ahmedabad", "Age Group": "Men's Open Singles", Mobile: "", Amount: 500, "Payment Status": "VERIFIED" },
      ]),
      "Entries",
    );
    const entriesBuf = XLSX.write(entriesWb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const { diff: entriesDiff } = await runImportPreviewWithDiffAsync(slug, "entries", entriesBuf, {
      sheetName: "Entries",
    });
    expect(entriesDiff.newCount).toBe(2);
    expect(entriesDiff.updatedCount).toBe(0);
    expect(entriesDiff.warningCount).toBe(1); // Vivaan missing phone

    await commitImportBatchAsync(slug, "entries", entriesBuf, {
      actorId: "dir-1",
      actorRole: "DIRECTOR",
      clientMutationId: "intake-entries-1",
      sheetName: "Entries",
    });

    // Now preview flat ranking sheet with 1 matched + 1 unmatched player
    const rankWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      rankWb,
      XLSX.utils.json_to_sheet([
        { Category: "Men's Open Singles", "Players Name": "Aarav Patel", "Total Points": 620, "Final Ranking": 1 },
        { Category: "Men's Open Singles", "Players Name": "Kabir Mehta", "Total Points": 550, "Final Ranking": 2 },
      ]),
      "Seedings",
    );
    const rankBuf = XLSX.write(rankWb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const { preview: rPreview, diff: rDiff } = await runImportPreviewWithDiffAsync(
      slug,
      "ranking",
      rankBuf,
      { sheetName: "Seedings" },
    );
    expect(rDiff.updatedCount).toBe(1);
    expect(rDiff.unmatchedCount).toBe(1);
    expect(rDiff.existingEntriesPreserved).toBe(2);

    // Direct helper check
    const rawPreview = previewRankingImport(rankBuf, {
      sheetName: "Seedings",
      existingEntries: [{ id: "E-001", playerName: "Aarav Patel", categoryName: "Men's Open Singles", clubCanonical: "Surat" }],
    });
    expect(rawPreview.exactMatchesCount).toBe(1);
    expect(rawPreview.unmatchedCount).toBe(1);
    expect(
      computeMergeDiff("ranking", rPreview, [
        { entryCode: "E-001", playerName: "Aarav Patel", categoryName: "Men's Open Singles", clubCanonical: "Surat", seed: null },
      ]).updatedCount,
    ).toBe(1);

    // Commit with SKIP policy preserves both existing entries and sets Aarav seed=1
    const skipCommit = await commitImportBatchAsync(slug, "ranking", rankBuf, {
      actorId: "dir-1",
      actorRole: "DIRECTOR",
      clientMutationId: "intake-rank-skip",
      sheetName: "Seedings",
      unmatchedRankingPolicy: "SKIP",
    });
    expect(skipCommit.updatedEntriesCount).toBe(1);
    expect(skipCommit.placeholdersCreatedCount).toBe(0);
    expect(getOrCreateTournament(slug).entries).toHaveLength(2);

    // Commit with CREATE_PLACEHOLDER adds Kabir Mehta without deleting anyone
    const phCommit = await commitImportBatchAsync(slug, "ranking", rankBuf, {
      actorId: "dir-1",
      actorRole: "DIRECTOR",
      clientMutationId: "intake-rank-ph",
      sheetName: "Seedings",
      unmatchedRankingPolicy: "CREATE_PLACEHOLDER",
    });
    expect(phCommit.placeholdersCreatedCount).toBe(1);
    const store = getOrCreateTournament(slug);
    expect(store.entries).toHaveLength(3);
    expect(store.entries.find((e) => e.playerName === "Kabir Mehta")?.seed).toBe(2);
  });

  it("exports RFC-4180 escaped error CSV and generates valid sample templates", () => {
    const csv = buildErrorRowsCsv([
      {
        sourceRow: 5,
        name: 'Patel, "Aarav"',
        category: "Under-15 Boys Singles",
        club: "City Club",
        status: "Warning",
        issues: "Missing phone; DOB over age",
        extra: "Seed #1",
      },
    ]);
    expect(csv).toContain("Source Row,Name,Category,Club / Unit,Status,Diagnostic Issues,Details");
    expect(csv).toContain('"Patel, ""Aarav"""');

    for (const kind of ["entries", "ranking", "team_rosters"] as const) {
      const xlsx = generateSampleTemplate(kind, "xlsx");
      expect(xlsx.buffer.length).toBeGreaterThan(100);
      expect(xlsx.filename).toBe(`${kind}-sample-template.xlsx`);

      const csvTpl = generateSampleTemplate(kind, "csv");
      expect(csvTpl.buffer.toString("utf8").length).toBeGreaterThan(20);
      expect(csvTpl.filename).toBe(`${kind}-sample-template.csv`);
    }

    // Confirm generated entries template parses cleanly through previewEntriesImport
    const tpl = generateSampleTemplate("entries", "xlsx");
    const parsed = previewEntriesImport(tpl.buffer);
    expect(parsed.entries.length).toBe(3);
  });

  it("parses flat 32-row seeding sheets without section headers, with snake_case headers and formatted ranks", () => {
    const firstNames = [
      "Aarav", "Vivaan", "Aditya", "Vihaan", "Arjun", "Reyansh", "Krishna", "Ishaan",
      "Shaurya", "Atharv", "Advik", "Pranav", "Kabir", "Dhruv", "Ritvik", "Darsh",
      "Kian", "Rudra", "Yash", "Samar", "Rohan", "Nikhil", "Siddharth", "Tanmay",
      "Karan", "Dev", "Om", "Jay", "Manav", "Harsh", "Varun", "Kunal",
    ];
    const lastNames = [
      "Patel", "Shah", "Desai", "Mehta", "Joshi", "Trivedi", "Pandya", "Bhatt",
      "Parikh", "Dave", "Rathod", "Solanki", "Kulkarni", "Nair", "Iyer", "Menon",
    ];
    const fullName = (i: number) => `${firstNames[i]!} ${lastNames[i % lastNames.length]!}`;

    const existing = Array.from({ length: 20 }, (_, i) => ({
      id: `MS-${i + 1}`,
      playerName: fullName(i),
      categoryName: "Men's Open Singles",
      clubCanonical: "TTAB",
    }));

    // 1) No Category column, snake_case headers, formatted ranks ("#1", "Seed 2", "3rd", "Pos 4", "S5")
    const formatSeed = (n: number) =>
      n === 1 ? "#1" : n === 2 ? "Seed 2" : n === 3 ? "3rd" : n === 4 ? "Pos 4" : n === 5 ? "S5" : n;

    const wb1 = XLSX.utils.book_new();
    const ws1 = XLSX.utils.json_to_sheet(
      Array.from({ length: 32 }, (_, i) => ({
        seed_no: formatSeed(i + 1),
        player_name: fullName(i),
        club: "TTAB",
      })),
    );
    XLSX.utils.book_append_sheet(wb1, ws1, "Sheet1");
    const buf1 = XLSX.write(wb1, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const p1 = previewRankingImport(buf1, {
      sourceFileName: "Dummy_Mens_Singles_Seeding_32.xlsx",
      existingEntries: existing,
    });
    expect(p1.totalRowsImported).toBe(32);
    expect(p1.rows.filter((r) => r.rank !== null && r.rank > 0)).toHaveLength(32);
    expect(p1.exactMatchesCount).toBe(20);
    expect(p1.unmatchedCount).toBe(12);
    expect(p1.rows[0]?.rank).toBe(1);
    expect(p1.rows[1]?.rank).toBe(2);
    expect(p1.rows[2]?.rank).toBe(3);
    expect(p1.rows[3]?.rank).toBe(4);
    expect(p1.rows[4]?.rank).toBe(5);
    expect(p1.rows[0]?.categoryName).toBe("Men's Open Singles");

    // 2) Flat sheet with "Event" column using vertical merged cell + "pos" header
    const wb2 = XLSX.utils.book_new();
    const aoa2: unknown[][] = [
      ["Event", "pos", "Name"],
      ...Array.from({ length: 32 }, (_, i) => [i === 0 ? "Men's Singles" : "", i + 1, fullName(i)]),
    ];
    const ws2 = XLSX.utils.aoa_to_sheet(aoa2);
    ws2["!merges"] = [{ s: { r: 1, c: 0 }, e: { r: 32, c: 0 } }];
    XLSX.utils.book_append_sheet(wb2, ws2, "Ranking");
    const buf2 = XLSX.write(wb2, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const p2 = previewRankingImport(buf2, { existingEntries: existing });
    expect(p2.totalRowsImported).toBe(32);
    expect(p2.rows.filter((r) => r.rank !== null && r.rank > 0)).toHaveLength(32);
    expect(p2.exactMatchesCount).toBe(20);
    expect(p2.unmatchedCount).toBe(12);
    expect(p2.rows[31]?.categoryName).toBe("Men's Open Singles");

    // 3) sr_no-only seeding sheet fallback when filename clearly indicates seeding
    const wb3 = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb3,
      XLSX.utils.json_to_sheet(
        Array.from({ length: 32 }, (_, i) => ({
          sr_no: i + 1,
          player: fullName(i),
        })),
      ),
      "Sheet1",
    );
    const buf3 = XLSX.write(wb3, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const p3 = previewRankingImport(buf3, {
      sourceFileName: "Dummy_Mens_Singles_Seeding_32.xlsx",
      existingEntries: existing,
    });
    expect(p3.totalRowsImported).toBe(32);
    expect(p3.rows.filter((r) => r.rank !== null && r.rank > 0)).toHaveLength(32);
    expect(p3.warnings.some((w) => w.code === "SR_NO_USED_AS_SEED")).toBe(true);
    expect(autoMapHeaders(["seed_no", "player_name", "pos"], "ranking").mapping.seed).toBe(0);
    expect(autoMapHeaders(["pos", "player_name"], "ranking").mapping.seed).toBe(0);
  });
});
