import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont } from "pdf-lib";
import type { PressBulletin, TeamTieState } from "@/engine";
import type { StoredMatch } from "@/lib/tournament-store";

// Exact A4 portrait in PDF points (210mm x 297mm)
const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN = 22;
const CARD_GAP = 18;
const CARD_HEIGHT = (A4_HEIGHT - MARGIN * 2 - CARD_GAP) / 2; // Exact 2 cards per A4 page
const CARD_WIDTH = A4_WIDTH - MARGIN * 2;

function safePdfText(input: unknown, maxLen = 48): string {
  // Standard Helvetica supports WinAnsi only; strip unsupported Unicode/emojis safely
  return String(input ?? "")
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, "")
    .trim()
    .slice(0, maxLen);
}

function formatTimeSlotIST(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "";
    // Format consistently in Asia/Kolkata (IST) for Vadodara venue
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(dt);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("day")} ${get("month")} ${get("hour")}:${get("minute")}`;
  } catch {
    return "";
  }
}

function drawCutLine(page: PDFPage, y: number, font: PDFFont) {
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: MARGIN + 232, y },
    thickness: 0.7,
    color: rgb(0.45, 0.5, 0.58),
    dashArray: [5, 4],
  });
  page.drawText("CUT HERE", {
    x: A4_WIDTH / 2 - 22,
    y: y - 2.5,
    size: 6.5,
    font,
    color: rgb(0.42, 0.47, 0.55),
  });
  page.drawLine({
    start: { x: A4_WIDTH / 2 + 24, y },
    end: { x: A4_WIDTH - MARGIN, y },
    thickness: 0.7,
    color: rgb(0.45, 0.5, 0.58),
    dashArray: [5, 4],
  });
}

function drawIndividualCard(
  page: PDFPage,
  topY: number,
  tournamentName: string,
  m: StoredMatch,
  font: PDFFont,
  fontBold: PDFFont,
) {
  const bottomY = topY - CARD_HEIGHT;
  const x = MARGIN;

  // Outer card frame
  page.drawRectangle({
    x,
    y: bottomY,
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    borderColor: rgb(0.12, 0.23, 0.54),
    borderWidth: 1.5,
  });

  // Header banner
  page.drawRectangle({
    x,
    y: topY - 25,
    width: CARD_WIDTH,
    height: 25,
    color: rgb(0.12, 0.23, 0.54),
  });
  page.drawText(safePdfText(tournamentName.toUpperCase(), 74), {
    x: x + 10,
    y: topY - 16.5,
    size: 9.2,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  // Match meta bar (includes scheduled Table + Time Slot in IST when present)
  page.drawRectangle({
    x,
    y: topY - 46,
    width: CARD_WIDTH,
    height: 21,
    color: rgb(0.86, 0.92, 0.99),
    borderColor: rgb(0.12, 0.23, 0.54),
    borderWidth: 0.7,
  });
  const stageLabel =
    m.stage === "STAGE_1_GROUP"
      ? "Stage 1 Group"
      : m.stage === "STAGE_2_KO"
        ? "Stage 2 KO"
        : m.stage === "DIRECT_KO"
          ? "Direct KO"
          : m.stage === "PLAYOFF_3RD"
            ? "3rd Place"
            : m.stage;
  const timeStr = formatTimeSlotIST(m.scheduledTime);
  const metaParts = [
    `MATCH: ${m.id}`,
    m.categoryName,
    m.roundLabel,
    `Table ${m.tableNo ?? "-"}`,
    ...(timeStr ? [timeStr] : []),
    stageLabel,
  ];
  page.drawText(safePdfText(metaParts.join("  |  "), 118), {
    x: x + 8,
    y: topY - 38.5,
    size: 7.5,
    font: fontBold,
    color: rgb(0.08, 0.14, 0.35),
  });

  // 17-column TTAB Score Grid — slightly wider No. columns (34pt each)
  const colWidths = [34, 98, 22, 16, 18, 18, 19, 32, 37, 32, 19, 16, 18, 18, 22, 98, 34];
  const scale = CARD_WIDTH / colWidths.reduce((a, b) => a + b, 0);
  const cols = colWidths.map((w) => w * scale);
  const headers = ["No.", "Player A / AB", "Srv", "Y", "YR1", "YR2", "TO", "SCR", "GAME", "SCR", "TO", "Y", "YR1", "YR2", "Srv", "Player X / XY", "No."];

  const tableTop = topY - 52;
  const hdrH = 19;
  const footerH = 42;
  const totalRowH = 24;
  // Dynamically size 7 game rows so Total Points / Games sits flush right above footer
  const rowH = Math.floor((tableTop - hdrH - totalRowH - bottomY - footerH) / 7);

  // Header row
  let cx = x;
  for (let i = 0; i < headers.length; i++) {
    const cw = cols[i]!;
    page.drawRectangle({
      x: cx,
      y: tableTop - hdrH,
      width: cw,
      height: hdrH,
      color: rgb(0.89, 0.91, 0.94),
      borderColor: rgb(0.12, 0.23, 0.54),
      borderWidth: 0.5,
    });
    page.drawText(headers[i]!, {
      x: cx + (i === 0 || i === 16 ? 7 : 2.5),
      y: tableTop - 12.5,
      size: 6.2,
      font: fontBold,
      color: rgb(0.1, 0.14, 0.25),
    });
    cx += cw;
  }

  // 7 game rows (1st..7th)
  const gameLabels = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th"];
  for (let r = 0; r < 7; r++) {
    const ry = tableTop - hdrH - (r + 1) * rowH;
    cx = x;
    for (let i = 0; i < cols.length; i++) {
      const cw = cols[i]!;
      page.drawRectangle({
        x: cx,
        y: ry,
        width: cw,
        height: rowH,
        borderColor: rgb(0.12, 0.23, 0.54),
        borderWidth: 0.4,
      });

      if (i === 0 && r === 0) {
        page.drawText(safePdfText(m.p1Id ?? "", 8), {
          x: cx + 4.5,
          y: ry + rowH / 2 - 2.5,
          size: 7.0,
          font: fontBold,
          color: rgb(0.1, 0.14, 0.25),
        });
      } else if (i === 1 && r === 0) {
        page.drawText(safePdfText(`${m.p1Name}`, 22), {
          x: cx + 3,
          y: ry + rowH / 2 + 1.5,
          size: 7.1,
          font: fontBold,
        });
        if (m.p1Club) {
          page.drawText(safePdfText(`(${m.p1Club})`, 23), {
            x: cx + 3,
            y: ry + rowH / 2 - 7.5,
            size: 6.1,
            font,
            color: rgb(0.3, 0.35, 0.45),
          });
        }
      } else if (i === 8) {
        page.drawText(gameLabels[r]!, {
          x: cx + 10,
          y: ry + rowH / 2 - 2.5,
          size: 7.3,
          font: fontBold,
        });
      } else if (i === 15 && r === 0) {
        page.drawText(safePdfText(`${m.p2Name}`, 22), {
          x: cx + 3,
          y: ry + rowH / 2 + 1.5,
          size: 7.1,
          font: fontBold,
        });
        if (m.p2Club) {
          page.drawText(safePdfText(`(${m.p2Club})`, 23), {
            x: cx + 3,
            y: ry + rowH / 2 - 7.5,
            size: 6.1,
            font,
            color: rgb(0.3, 0.35, 0.45),
          });
        }
      } else if (i === 16 && r === 0) {
        page.drawText(safePdfText(m.p2Id ?? "", 8), {
          x: cx + 4.5,
          y: ry + rowH / 2 - 2.5,
          size: 7.0,
          font: fontBold,
          color: rgb(0.1, 0.14, 0.25),
        });
      }
      cx += cw;
    }
  }

  // Compact Total Points / Games Summary Row flush above footer
  const totalTop = bottomY + footerH + totalRowH;
  const totalBottom = bottomY + footerH;
  const leftSpan = cols.slice(0, 7).reduce((a, b) => a + b, 0);
  const p1ScrW = cols[7]!;
  const midLabelW = cols[8]!;
  const p2ScrW = cols[9]!;
  const rightSpan = cols.slice(10).reduce((a, b) => a + b, 0);

  const summarySegments = [
    { xPos: x, width: leftSpan, text: "PLAYER A  —  GAMES WON: ____", align: "right" as const, shade: true },
    { xPos: x + leftSpan, width: p1ScrW, text: "", align: "center" as const, shade: false },
    { xPos: x + leftSpan + p1ScrW, width: midLabelW, text: "TOTAL", align: "center" as const, shade: true },
    { xPos: x + leftSpan + p1ScrW + midLabelW, width: p2ScrW, text: "", align: "center" as const, shade: false },
    { xPos: x + leftSpan + p1ScrW + midLabelW + p2ScrW, width: rightSpan, text: "GAMES WON: ____  —  PLAYER X", align: "left" as const, shade: true },
  ];

  for (const seg of summarySegments) {
    page.drawRectangle({
      x: seg.xPos,
      y: totalBottom,
      width: seg.width,
      height: totalRowH,
      color: seg.shade ? rgb(0.93, 0.96, 1) : rgb(1, 1, 1),
      borderColor: rgb(0.12, 0.23, 0.54),
      borderWidth: 0.6,
    });
    if (seg.text) {
      const tx =
        seg.align === "center"
          ? seg.xPos + 6.5
          : seg.align === "right"
            ? seg.xPos + seg.width - 122
            : seg.xPos + 8;
      page.drawText(seg.text, {
        x: tx,
        y: totalBottom + 8.5,
        size: 6.7,
        font: fontBold,
        color: rgb(0.08, 0.14, 0.35),
      });
    }
  }
  // Tiny helper caption for middle columns (Points)
  if (totalTop > totalBottom) {
    page.drawText("Pts", {
      x: x + leftSpan + 10.5,
      y: totalBottom + 3,
      size: 5.2,
      font,
      color: rgb(0.45, 0.5, 0.6),
    });
    page.drawText("Pts", {
      x: x + leftSpan + p1ScrW + midLabelW + 10.5,
      y: totalBottom + 3,
      size: 5.2,
      font,
      color: rgb(0.45, 0.5, 0.6),
    });
  }

  // Footer signature bar
  page.drawRectangle({
    x,
    y: bottomY,
    width: CARD_WIDTH,
    height: footerH,
    color: rgb(0.996, 0.976, 0.765),
    borderColor: rgb(0.12, 0.23, 0.54),
    borderWidth: 0.7,
  });
  page.drawText(
    `Result: ${safePdfText(m.rawScore || "____________", 20)}   Winner: ${safePdfText(m.winnerName || "________________________", 28)}`,
    { x: x + 10, y: bottomY + 25, size: 8.3, font: fontBold, color: rgb(0.1, 0.14, 0.25) },
  );
  page.drawText(
    "Umpire Sign: _______________________     Chief Referee: _______________________     Time End: ________",
    { x: x + 10, y: bottomY + 9.5, size: 7.4, font, color: rgb(0.2, 0.25, 0.35) },
  );
}

function drawTeamTieCard(
  page: PDFPage,
  topY: number,
  tournamentName: string,
  tie: TeamTieState,
  font: PDFFont,
  fontBold: PDFFont,
) {
  const bottomY = topY - CARD_HEIGHT;
  const x = MARGIN;

  page.drawRectangle({
    x,
    y: bottomY,
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    borderColor: rgb(0.36, 0.13, 0.71),
    borderWidth: 1.5,
  });

  // Banner
  page.drawRectangle({
    x,
    y: topY - 26,
    width: CARD_WIDTH,
    height: 26,
    color: rgb(0.36, 0.13, 0.71),
  });
  page.drawText(safePdfText(`${tournamentName.toUpperCase()} - TEAM MATCH CARD`, 74), {
    x: x + 10,
    y: topY - 17,
    size: 9.5,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  // Meta bar
  page.drawRectangle({
    x,
    y: topY - 50,
    width: CARD_WIDTH,
    height: 24,
    color: rgb(0.93, 0.91, 1),
    borderColor: rgb(0.36, 0.13, 0.71),
    borderWidth: 0.7,
  });
  page.drawText(
    safePdfText(
      `TIE: ${tie.tieId}  |  ${tie.category}  |  ${tie.teamA?.name ?? "TBD"} vs ${tie.teamX?.name ?? "TBD"} (${tie.format}, First to ${tie.winThreshold})`,
      92,
    ),
    { x: x + 8, y: topY - 41, size: 8.2, font: fontBold, color: rgb(0.2, 0.08, 0.42) },
  );

  // R1..R5 rubber grid
  const colsRaw = [32, 80, 108, 30, 30, 30, 30, 30, 108, 42, 42];
  const scale = CARD_WIDTH / colsRaw.reduce((a, b) => a + b, 0);
  const cols = colsRaw.map((w) => w * scale);
  const hdrs = ["Rub", "Order", "Player(s) A", "G1", "G2", "G3", "G4", "G5", "Player(s) X", "Score", "Win"];
  const tableTop = topY - 58;
  const hdrH = 22;
  const footerH = 48;
  const rowH = Math.floor((tableTop - hdrH - bottomY - footerH) / 5);

  let cx = x;
  for (let i = 0; i < hdrs.length; i++) {
    const cw = cols[i]!;
    page.drawRectangle({
      x: cx,
      y: tableTop - hdrH,
      width: cw,
      height: hdrH,
      color: rgb(0.89, 0.91, 0.94),
      borderColor: rgb(0.36, 0.13, 0.71),
      borderWidth: 0.5,
    });
    page.drawText(hdrs[i]!, { x: cx + 3, y: tableTop - 14, size: 7.2, font: fontBold });
    cx += cw;
  }

  for (let r = 0; r < 5; r++) {
    const rb = tie.rubbers[r];
    const ry = tableTop - hdrH - (r + 1) * rowH;
    const isDead = rb?.isDead || rb?.status === "DEAD";
    cx = x;
    for (let i = 0; i < cols.length; i++) {
      const cw = cols[i]!;
      page.drawRectangle({
        x: cx,
        y: ry,
        width: cw,
        height: rowH,
        color: isDead ? rgb(0.95, 0.95, 0.95) : undefined,
        borderColor: rgb(0.36, 0.13, 0.71),
        borderWidth: 0.45,
      });
      if (rb) {
        if (i === 0) page.drawText(rb.code, { x: cx + 6, y: ry + rowH / 2 - 2.5, size: 8, font: fontBold });
        if (i === 1) page.drawText(safePdfText(rb.label, 18), { x: cx + 3, y: ry + rowH / 2 - 2.5, size: 7, font });
        if (i === 2) page.drawText(safePdfText(rb.teamAPlayerIds.join(" / "), 22), { x: cx + 3, y: ry + rowH / 2 - 2.5, size: 7, font });
        if (i === 8) page.drawText(safePdfText(rb.teamXPlayerIds.join(" / "), 22), { x: cx + 3, y: ry + rowH / 2 - 2.5, size: 7, font });
        if (i === 9) page.drawText(isDead ? "DEAD" : safePdfText(rb.rawScore ?? "", 8), { x: cx + 3, y: ry + rowH / 2 - 2.5, size: 7, font: isDead ? fontBold : font });
        if (i === 10 && rb.winnerSide) {
          page.drawText(rb.winnerSide === 1 ? "A" : "X", { x: cx + 14, y: ry + rowH / 2 - 2.5, size: 8, font: fontBold });
        }
      }
      cx += cw;
    }
  }

  // Footer
  page.drawRectangle({
    x,
    y: bottomY,
    width: CARD_WIDTH,
    height: footerH,
    color: rgb(0.86, 0.99, 0.91),
    borderColor: rgb(0.36, 0.13, 0.71),
    borderWidth: 0.7,
  });
  page.drawText(
    safePdfText(
      `Team Score: ${tie.rubbersWonA} - ${tie.rubbersWonX}     Tie Winner: ${tie.winnerTeam?.name ?? "____________________"}     Lineup Locked: ${tie.lineupA?.status === "LOCKED" ? "YES" : "NO"}`,
      88,
    ),
    { x: x + 10, y: bottomY + 30, size: 8.5, font: fontBold },
  );
  page.drawText(
    "Captain A: __________________   Captain X: __________________   Referee Sign: __________________",
    { x: x + 10, y: bottomY + 12, size: 7.5, font },
  );
}

/**
 * Generates an exact 2-per-A4 portrait Score Sheets PDF (Individual TTAB cards or Team Tie cards).
 */
export async function generateScoreSheetsPdf(
  tournamentName: string,
  mode: "DIRECT_KO" | "GROUPS_TO_KO" | "TEAM",
  matches: StoredMatch[],
  teamTies: TeamTieState[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const items =
    mode === "TEAM"
      ? teamTies.filter((t) => t.status !== "BYE")
      : matches.filter((m) => m.status !== "DIRECT_SEED" && m.status !== "BYE");

  if (items.length === 0) {
    const page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
    page.drawText(safePdfText(`${tournamentName} - No printable score sheets yet.`), {
      x: 40,
      y: A4_HEIGHT - 80,
      size: 12,
      font: fontBold,
    });
    return doc.save();
  }

  for (let i = 0; i < items.length; i += 2) {
    const page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
    const slotTops = [A4_HEIGHT - MARGIN, A4_HEIGHT - MARGIN - CARD_HEIGHT - CARD_GAP];
    for (let slot = 0; slot < 2; slot++) {
      const item = items[i + slot];
      if (!item) continue;
      if (mode === "TEAM") {
        drawTeamTieCard(page, slotTops[slot]!, tournamentName, item as TeamTieState, font, fontBold);
      } else {
        drawIndividualCard(page, slotTops[slot]!, tournamentName, item as StoredMatch, font, fontBold);
      }
    }
    // Dashed cut line centered strictly between Card 1 and Card 2
    drawCutLine(page, A4_HEIGHT - MARGIN - CARD_HEIGHT - CARD_GAP / 2, font);
  }

  return doc.save();
}

/**
 * Generates a clean A4 portrait PressResult PDF (Roll of Honour + Key Results).
 */
export async function generatePressResultPdf(bulletin: PressBulletin): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  let page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
  let y = A4_HEIGHT - 44;

  const ensureSpace = (needed: number) => {
    if (y - needed < 40) {
      page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
      y = A4_HEIGHT - 44;
    }
  };

  page.drawRectangle({
    x: MARGIN,
    y: y - 34,
    width: CARD_WIDTH,
    height: 36,
    color: rgb(0.06, 0.09, 0.16),
  });
  page.drawText(safePdfText(`${bulletin.tournamentName.toUpperCase()} - PRESS RESULT`, 70), {
    x: MARGIN + 12,
    y: y - 20,
    size: 11,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  y -= 54;

  const subtitle = [bulletin.organiser, bulletin.venue, bulletin.level ? `${bulletin.level} Level` : ""]
    .filter(Boolean)
    .join("  |  ");
  const metaLine = [
    ...(subtitle ? [subtitle] : []),
    `Mode: ${bulletin.mode}`,
    `Generated: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
  ].join("   |   ");
  page.drawText(safePdfText(metaLine, 120), {
    x: MARGIN,
    y,
    size: 8.2,
    font,
    color: rgb(0.35, 0.4, 0.5),
  });
  y -= 24;

  if (bulletin.rollOfHonour.length > 0) {
    page.drawText("ROLL OF HONOUR", { x: MARGIN, y, size: 11, font: fontBold, color: rgb(0.12, 0.23, 0.54) });
    y -= 18;
    for (const r of bulletin.rollOfHonour) {
      ensureSpace(22);
      page.drawText(
        safePdfText(
          `${r.category}: ${r.champion} (Winner) | ${r.runnerUp} (Runner-up)${r.thirdPlace ? ` | ${r.thirdPlace} (3rd)` : ""}`,
          95,
        ),
        { x: MARGIN + 6, y, size: 9, font },
      );
      y -= 16;
    }
    y -= 12;
  }

  page.drawText("KEY RESULTS", { x: MARGIN, y, size: 11, font: fontBold, color: rgb(0.12, 0.23, 0.54) });
  y -= 18;

  if (bulletin.keyResults.length === 0) {
    page.drawText("No completed knockout results recorded yet.", { x: MARGIN + 6, y, size: 9, font });
  } else {
    for (const k of bulletin.keyResults) {
      ensureSpace(18);
      page.drawText(
        safePdfText(`${k.category} (${k.round}): ${k.bulletinText}`, 98),
        { x: MARGIN + 6, y, size: 8.5, font },
      );
      y -= 15;
    }
  }

  return doc.save();
}
