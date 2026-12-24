import { describe, expect, it } from "vitest";
import { previewEntriesImport } from "../src/importers/entries-importer";
import { previewRankingImport } from "../src/importers/ranking-importer";
import { nameSimilarity } from "../src/importers/normalize";

const ENTRIES_XLSX = "/home/antigravity/upload/Entries - BDTTC-2026 (2).xlsx";
const RANKING_XLSX = "/home/antigravity/upload/Ranking 2026-27 TTAB.xlsx";

describe("Entries Importer — real BDTTC-2026 XLSX", () => {
  const preview = previewEntriesImport(ENTRIES_XLSX, {
    referenceDate: "2026-09-11",
  });

  it("detects matrix layout and unpivots all active, withdrawn, and partner-only rows", () => {
    expect(preview.layout).toBe("MATRIX");
    expect(preview.sheetName).toBe("Report");
    expect(preview.playerRowsCount).toBe(232);
    expect(preview.withdrawnPlayersCount).toBe(1); // Laxmanrao Thakre below "Removed"
    expect(preview.partnerOnlyCount).toBe(5);
    expect(preview.totalEntriesGenerated).toBeGreaterThan(375);

    const withdrawn = preview.entries.filter((e) => e.entryStatus === "WITHDRAWN");
    expect(withdrawn.length).toBeGreaterThanOrEqual(1);
    expect(withdrawn[0]!.playerName).toMatch(/laxmanrao/i);

    const partnerOnlyWarnings = preview.entries.filter((e) =>
      e.warnings.some((w) => w.code === "PARTNER_ONLY_FLAG_WITH_EVENT"),
    );
    expect(partnerOnlyWarnings.length).toBeGreaterThanOrEqual(5);
  });

  it("splits multi-line Transaction IDs into 1:N payment transactions", () => {
    expect(preview.multiLineTxRowsCount).toBeGreaterThan(100);
    expect(preview.totalTransactionsSplit).toBeGreaterThan(preview.playerRowsCount);

    const dushyant = preview.entries.find((e) =>
      /dushyantsinh/i.test(e.playerName),
    );
    expect(dushyant).toBeDefined();
    expect(dushyant!.transactions).toHaveLength(4);
    expect(dushyant!.transactions.every((t) => t.refType === "EXT_REF")).toBe(true);
  });

  it("flags stale sheet TOTAL row mismatches (U19B, MS, WS, XD)", () => {
    const mismatchCats = preview.staleTotalMismatches.map((m) => m.categoryName);
    expect(mismatchCats).toContain("U-19 Boys Singles");
    expect(mismatchCats).toContain("Men's Open Singles");
    expect(mismatchCats).toContain("Women's Open Singles");
    expect(mismatchCats).toContain("Mixed Doubles");
    expect(preview.staleTotalMismatches).toHaveLength(4);

    const ms = preview.staleTotalMismatches.find(
      (m) => m.categoryName === "Men's Open Singles",
    )!;
    expect(ms.sheetTotal).toBe(46);
    expect(ms.computedTotal).toBe(47);
  });

  it("emits soft warnings for future/bad DOBs, invalid player IDs, and shared phones", () => {
    const bhavya = preview.entries.filter((e) => /bhavya mehta/i.test(e.playerName));
    expect(bhavya.length).toBeGreaterThan(0);
    expect(
      bhavya[0]!.warnings.some((w) => w.code === "DOB_IMPLAUSIBLY_YOUNG"),
    ).toBe(true);

    const meera = preview.entries.filter((e) => /meera ghodasara/i.test(e.playerName));
    expect(meera.length).toBeGreaterThan(0);
    expect(
      meera[0]!.warnings.some((w) => w.code === "DOB_IN_FUTURE"),
    ).toBe(true);

    // Invalid club-name Player IDs ("Parul", "TTAB", "DLSS")
    const chirantan = preview.entries.find((e) => /chirantan/i.test(e.playerName))!;
    expect(chirantan.externalPlayerCode).toBeNull();
    expect(
      chirantan.warnings.some((w) => w.code === "INVALID_PLAYER_ID_FORMAT"),
    ).toBe(true);

    // Shared coach phone 9974553923
    const dlssPhone = preview.sharedPhones.find((p) => p.phone === "9974553923");
    expect(dlssPhone).toBeDefined();
    expect(dlssPhone!.count).toBeGreaterThanOrEqual(10);

    // Club alias normalization (Parul -> Parul University, Shakti club of sports -> Shakti Sports Club)
    expect(chirantan.clubCanonical).toBe("Parul University");
    const aliasRaws = preview.clubAliasSuggestions.map((s) => s.raw.toLowerCase());
    expect(aliasRaws.some((s) => s.includes("parul") || s.includes("shakti"))).toBe(true);
  });

  it("preserves inline doubles partner names & contacts", () => {
    const mdEntries = preview.entries.filter(
      (e) => e.categoryName === "Men's Doubles" && e.partnerRawName,
    );
    expect(mdEntries.length).toBeGreaterThan(15);
    expect(preview.entries.some((e) => e.partnerRawName === "Nayan Ghatpande")).toBe(true);
  });
});

describe("Ranking Importer — real Ranking 2026-27 TTAB XLSX", () => {
  const entriesPreview = previewEntriesImport(ENTRIES_XLSX, {
    referenceDate: "2026-09-11",
  });
  const rankingPreview = previewRankingImport(RANKING_XLSX, {
    existingEntries: entriesPreview.entries.map((e) => ({
      id: e.entryCode,
      playerName: e.playerName,
      categoryName: e.categoryName,
      clubCanonical: e.clubCanonical,
    })),
    fuzzyThreshold: 0.78,
  });

  it("derives categories strictly from col D section headers, ignoring corrupted col B", () => {
    expect(rankingPreview.totalRowsImported).toBe(190);
    expect(rankingPreview.colBMismatchCount).toBe(30); // 8 U9B + 10 U9G + 12 M49+

    const shanay = rankingPreview.rows.find((r) => /shanay desai/i.test(r.playerName));
    expect(shanay).toBeDefined();
    expect(shanay!.colBEventCode).toBe("MV39+"); // Corrupted col B!
    expect(shanay!.categoryName).toBe("Hopes Boys Singles (U9)"); // True section!
    expect(shanay!.colBMismatch).toBe(true);

    const pihu = rankingPreview.rows.find(
      (r) => /pihu bhanvadia/i.test(r.playerName) && r.categoryName === "Hopes Girls Singles (U9)",
    );
    expect(pihu).toBeDefined();
    expect(pihu!.colBEventCode).toBe("MV39+");
    expect(pihu!.categoryName).toBe("Hopes Girls Singles (U9)");
    expect(pihu!.colBMismatch).toBe(true);

    const deepak = rankingPreview.rows.find((r) => /deepak dimri/i.test(r.playerName));
    expect(deepak).toBeDefined();
    expect(deepak!.colBEventCode).toBe("MV59+");
    expect(deepak!.categoryName).toBe("Veteran 49+ Men's Singles");
    expect(deepak!.colBMismatch).toBe(true);
  });

  it("flags tied final ranks and counts NP cells + missing DOBs", () => {
    expect(rankingPreview.tiedRowsCount).toBeGreaterThan(40);
    expect(rankingPreview.npCellsSkipped).toBeGreaterThan(0);
    expect(rankingPreview.missingDobCount).toBe(190);

    const msRank9 = rankingPreview.rows.filter(
      (r) => r.categoryName === "Men's Open Singles" && r.rank === 9,
    );
    expect(msRank9.length).toBeGreaterThanOrEqual(4);
    expect(msRank9.every((r) => r.isTiedRank)).toBe(true);
  });

  it("fuzzily matches shortened ALL-CAPS ranking names against full Entries names", () => {
    expect(nameSimilarity("PIHU BHANVADIA", "Pihu Nishit Bhanvadia")).toBeGreaterThanOrEqual(0.85);
    expect(rankingPreview.exactMatchesCount).toBeGreaterThan(90);
    expect(rankingPreview.fuzzyMatchesCount).toBeGreaterThan(0);

    const pihu = rankingPreview.rows.find(
      (r) => /pihu bhanvadia/i.test(r.playerName) && r.categoryName === "Hopes Girls Singles (U9)",
    );
    expect(pihu!.matchStatus).toBe("FUZZY");
    expect(pihu!.matchedEntry?.playerName).toMatch(/pihu nishit bhanvadia/i);
  });
});
