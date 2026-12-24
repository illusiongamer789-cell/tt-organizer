import { DEFAULT_CATEGORIES, DEFAULT_CLUB_ALIASES, EVENT_CODE_MAP } from "../config/categories";

export type PaymentRefType = "UPI_UTR" | "GATEWAY_ID" | "EXT_REF" | "CASH" | "OTHER";

export interface ParsedTransactionRef {
  refType: PaymentRefType;
  referenceCode: string;
  rawLine: string;
}

export function normalizeWhitespace(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeName(raw: unknown): string {
  return normalizeWhitespace(raw)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanPhone(raw: unknown): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

export function normalizeClubKey(raw: unknown): string {
  return normalizeWhitespace(raw)
    .toLowerCase()
    .replace(/[.,/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveClubAlias(
  rawClub: unknown,
  aliases: Record<string, string> = DEFAULT_CLUB_ALIASES,
): { canonical: string; normalizedKey: string; isIndependent: boolean; usedAlias: boolean } {
  const cleaned = normalizeWhitespace(rawClub);
  if (!cleaned) {
    return {
      canonical: "Independent",
      normalizedKey: "independent",
      isIndependent: true,
      usedAlias: false,
    };
  }
  const key = normalizeClubKey(cleaned);
  const aliased = aliases[key];
  if (aliased) {
    const canonKey = normalizeClubKey(aliased);
    return {
      canonical: aliased,
      normalizedKey: canonKey,
      isIndependent: canonKey === "independent",
      usedAlias: aliased.toLowerCase() !== cleaned.toLowerCase(),
    };
  }
  return {
    canonical: cleaned,
    normalizedKey: key,
    isIndependent: key === "independent" || key === "na" || key === "n a",
    usedAlias: false,
  };
}

export function suggestClubAliasCandidates(
  rawClubs: string[],
): Array<{ raw: string; suggestedCanonical: string; reason: string }> {
  const counts = new Map<string, number>();
  for (const c of rawClubs) {
    const v = normalizeWhitespace(c);
    if (!v) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const unique = [...counts.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
  const suggestions: Array<{ raw: string; suggestedCanonical: string; reason: string }> = [];

  for (let i = 0; i < unique.length; i++) {
    const a = unique[i]!;
    const aKey = normalizeClubKey(a);
    if (!aKey || aKey === "independent" || aKey === "na") continue;
    for (let j = i + 1; j < unique.length; j++) {
      const b = unique[j]!;
      const bKey = normalizeClubKey(b);
      if (!bKey || bKey === "independent" || bKey === "na") continue;
      if (aKey === bKey) {
        suggestions.push({
          raw: b,
          suggestedCanonical: a,
          reason: "Case/punctuation variant",
        });
      } else {
        const aTokens = aKey.split(" ").sort().join(" ");
        const bTokens = bKey.split(" ").sort().join(" ");
        if (aTokens === bTokens && aTokens.length >= 5) {
          suggestions.push({
            raw: b,
            suggestedCanonical: a,
            reason: "Reordered tokens",
          });
        } else if (
          aKey.length >= 4 &&
          bKey.length >= 4 &&
          (aKey.startsWith(bKey + " ") || bKey.startsWith(aKey + " "))
        ) {
          suggestions.push({
            raw: a.length >= b.length ? b : a,
            suggestedCanonical: a.length >= b.length ? a : b,
            reason: "Short/long prefix match",
          });
        }
      }
    }
  }
  return suggestions;
}

const MONTHS: Record<string, string> = {
  jan: "01", january: "01",
  feb: "02", february: "02",
  mar: "03", march: "03",
  apr: "04", april: "04",
  may: "05",
  jun: "06", june: "06",
  jul: "07", july: "07",
  aug: "08", august: "08",
  sep: "09", sept: "09", september: "09",
  oct: "10", october: "10",
  nov: "11", november: "11",
  dec: "12", december: "12",
};

/**
 * Parses ISO dates, DD MMM YYYY ("28 Apr 2008"), DD/MM/YYYY, Date objects,
 * and Excel serial numbers into YYYY-MM-DD.
 */
export function parseDobToIso(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, "0");
    const d = String(raw.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  if (typeof raw === "number" && Number.isFinite(raw) && raw > 1000 && raw < 100000) {
    // Excel epoch (1899-12-30 accounting for Lotus 1-2-3 leap-year bug)
    const utcMs = Date.UTC(1899, 11, 30) + Math.round(raw) * 86_400_000;
    const dt = new Date(utcMs);
    return dt.toISOString().slice(0, 10);
  }

  const txt = normalizeWhitespace(raw);
  if (!txt) return null;

  // YYYY-MM-DD
  let m = txt.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    return `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  }

  // DD MMM YYYY (e.g., "28 Apr 2008", "08 Sept 2026")
  m = txt.match(/^(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})$/);
  if (m) {
    const mon = MONTHS[m[2]!.toLowerCase()];
    if (mon) return `${m[3]}-${mon}-${m[1]!.padStart(2, "0")}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY
  m = txt.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) {
    return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  }

  const fallback = new Date(txt);
  if (!Number.isNaN(fallback.getTime())) {
    return fallback.toISOString().slice(0, 10);
  }
  return null;
}

export function splitAndClassifyTransactions(raw: unknown): ParsedTransactionRef[] {
  const txt = String(raw ?? "").trim();
  if (!txt) return [];
  const lines = txt
    .split(/[\r\n;,]+/)
    .map((l) => l.trim())
    .filter(Boolean);

  return lines.map((line) => {
    const gw = line.match(/^gateway\s*id\s*:?\s*(.+)$/i);
    if (gw) {
      return { refType: "GATEWAY_ID", referenceCode: gw[1]!.trim(), rawLine: line };
    }
    if (/^ext-/i.test(line)) {
      return { refType: "EXT_REF", referenceCode: line, rawLine: line };
    }
    if (/^\d{12}$/.test(line)) {
      return { refType: "UPI_UTR", referenceCode: line, rawLine: line };
    }
    if (/^cash$/i.test(line)) {
      return { refType: "CASH", referenceCode: "CASH", rawLine: line };
    }
    return { refType: "OTHER", referenceCode: line, rawLine: line };
  });
}

export function parseFeeField(raw: unknown): { feeInr: number; feeNote: string | null } {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { feeInr: Math.max(0, Math.round(raw)), feeNote: null };
  }
  const txt = normalizeWhitespace(raw);
  if (!txt) return { feeInr: 0, feeNote: null };
  const numMatch = txt.match(/(\d+(?:\.\d+)?)/);
  const feeInr = numMatch ? Math.round(Number(numMatch[1])) : 0;
  const noteMatch = txt.match(/\(([^)]+)\)/);
  const feeNote = noteMatch ? noteMatch[1]!.trim() : null;
  return { feeInr, feeNote };
}

export function normalizeEventLabel(rawEvent: unknown, defaultCategory = ""): string {
  const txt = normalizeWhitespace(rawEvent);
  if (!txt) return defaultCategory;
  const low = txt.toLowerCase();

  if (EVENT_CODE_MAP[low]) return EVENT_CODE_MAP[low];

  const exact = DEFAULT_CATEGORIES.find((c) => c.name.toLowerCase() === low);
  if (exact) return exact.name;

  // Matrix header matching (e.g., "Hopes Boys Singles (U11) (11 Yrs) Born on or after 01/01/2016")
  if (/hopes\s+boys.*u9/i.test(txt)) return "Hopes Boys Singles (U9)";
  if (/hopes\s+girls.*u9/i.test(txt)) return "Hopes Girls Singles (U9)";
  if (/(hopes\s+boys.*u11|u-?11\s+boys)/i.test(txt)) return "U-11 Boys Singles";
  if (/(hopes\s+girls.*u11|u-?11\s+girls)/i.test(txt)) return "U-11 Girls Singles";
  if (/(cadet\s+boys.*u13|u-?13\s+boys)/i.test(txt)) return "U-13 Boys Singles";
  if (/(cadet\s+girls.*u13|u-?13\s+girls)/i.test(txt)) return "U-13 Girls Singles";
  if (/(sub\s*junior\s+boys.*u15|u-?15\s+boys)/i.test(txt)) return "U-15 Boys Singles";
  if (/(sub\s*junior\s+girls.*u15|u-?15\s+girls)/i.test(txt)) return "U-15 Girls Singles";
  if (/(junior\s+boys.*u17|u-?17\s+boys)/i.test(txt)) return "U-17 Boys Singles";
  if (/(junior\s+girls.*u17|u-?17\s+girls)/i.test(txt)) return "U-17 Girls Singles";
  if (/(junior\s+boys.*u19|u-?19\s+boys)/i.test(txt)) return "U-19 Boys Singles";
  if (/(junior\s+girls.*u19|u-?19\s+girls)/i.test(txt)) return "U-19 Girls Singles";
  if (/men'?s\s+doubles/i.test(txt)) return "Men's Doubles";
  if (/mix(?:ed)?\s+doubles/i.test(txt)) return "Mixed Doubles";
  if (/veteran\s+39\+.*men/i.test(txt) || /men'?s\s+39\+/i.test(txt)) return "Veteran 39+ Men's Singles";
  if (/women'?s\s+39\+/i.test(txt) || /veteran\s+39\+.*women/i.test(txt)) return "Veteran 39+ Women's Singles";
  if (/veteran\s+49\+.*men/i.test(txt) || /men'?s\s+49\+/i.test(txt)) return "Veteran 49+ Men's Singles";
  if (/veteran\s+59\+.*men/i.test(txt) || /men'?s\s+59\+/i.test(txt)) return "Veteran 59+ Men's Singles";
  if (/veteran\s+64\+.*men/i.test(txt) || /men'?s\s+64\+/i.test(txt)) return "Veteran 64+ Men's Singles";
  if (/women'?s\s+(?:open\s+)?singles/i.test(txt)) return "Women's Open Singles";
  if (/men'?s\s+(?:open\s+)?singles/i.test(txt)) return "Men's Open Singles";

  return txt;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j] ?? 0;
  }
  return prev[b.length] ?? 0;
}

/**
 * Computes fuzzy name similarity in [0, 1] combining Levenshtein ratio
 * and subset-aware token overlap so "PIHU BHANVADIA" matches
 * "Pihu Nishit Bhanvadia" (dropped middle name).
 */
export function nameSimilarity(nameA: string, nameB: string): number {
  const a = normalizeName(nameA);
  const b = normalizeName(nameB);
  if (!a || !b) return 0;
  if (a === b) return 1;

  const maxLen = Math.max(a.length, b.length);
  const levScore = 1 - levenshtein(a, b) / maxLen;

  const tokensA = new Set(a.split(" ").filter(Boolean));
  const tokensB = new Set(b.split(" ").filter(Boolean));
  const minTokens = Math.min(tokensA.size, tokensB.size);
  let common = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) common++;
  }
  // Subset score handles dropped middle names cleanly (requires >=2 tokens for high score)
  const subsetRatio = minTokens > 0 ? common / minTokens : 0;
  const jaccard = common / (tokensA.size + tokensB.size - common);
  const tokenScore = minTokens >= 2 && subsetRatio === 1 ? Math.max(0.88, jaccard) : jaccard;

  // Handle minor spelling variance between first/last tokens (e.g. "Chaudhari" vs "Chaudhary")
  let approxCommon = 0;
  for (const tA of tokensA) {
    let matched = tokensB.has(tA);
    if (!matched && tA.length >= 4) {
      for (const tB of tokensB) {
        if (tB.length >= 4 && levenshtein(tA, tB) <= 1) {
          matched = true;
          break;
        }
      }
    }
    if (matched) approxCommon++;
  }
  const approxSubset =
    minTokens >= 2 ? (approxCommon / minTokens) * 0.85 : 0;

  return Number(Math.max(levScore, tokenScore, approxSubset).toFixed(4));
}

export function isValidExternalPlayerCode(raw: string): boolean {
  // Real IDs look like TTAB-2026-9118; reject bare club names like "Parul"/"TTAB"/"DLSS"
  return /^[A-Z0-9]{2,}-\d{2,}-\d{2,}$/i.test(raw.trim());
}
