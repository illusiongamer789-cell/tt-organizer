export interface CategoryDefinition {
  id: string;
  code: string;
  name: string;
  eventKind: "SINGLES" | "DOUBLES" | "TEAM";
  gender: "MALE" | "FEMALE" | "MIXED" | "ALL";
  minDob: string | null;
  maxDob: string | null;
  feeInr: number;
  directKoSeedsOverride?: number;
  qualifiersPerGroupOverride?: number;
  teamFormat?: "SWAYTHLING_5" | "CORBILLON_3" | "MODIFIED_5" | "DAVIS_4_DOUBLES";
}

export const DEFAULT_CATEGORIES: CategoryDefinition[] = [
  { id: "u9_b", code: "u9b", name: "Hopes Boys Singles (U9)", eventKind: "SINGLES", gender: "MALE", minDob: "2018-01-01", maxDob: null, feeInr: 250 },
  { id: "u9_g", code: "u9g", name: "Hopes Girls Singles (U9)", eventKind: "SINGLES", gender: "FEMALE", minDob: "2018-01-01", maxDob: null, feeInr: 250 },
  { id: "u11_b", code: "hb", name: "U-11 Boys Singles", eventKind: "SINGLES", gender: "MALE", minDob: "2016-01-01", maxDob: null, feeInr: 300 },
  { id: "u11_g", code: "hg", name: "U-11 Girls Singles", eventKind: "SINGLES", gender: "FEMALE", minDob: "2016-01-01", maxDob: null, feeInr: 300 },
  { id: "u13_b", code: "cb", name: "U-13 Boys Singles", eventKind: "SINGLES", gender: "MALE", minDob: "2014-01-01", maxDob: null, feeInr: 350 },
  { id: "u13_g", code: "cg", name: "U-13 Girls Singles", eventKind: "SINGLES", gender: "FEMALE", minDob: "2014-01-01", maxDob: null, feeInr: 350 },
  { id: "u15_b", code: "sjb", name: "U-15 Boys Singles", eventKind: "SINGLES", gender: "MALE", minDob: "2012-01-01", maxDob: null, feeInr: 400 },
  { id: "u15_g", code: "sjg", name: "U-15 Girls Singles", eventKind: "SINGLES", gender: "FEMALE", minDob: "2012-01-01", maxDob: null, feeInr: 400 },
  { id: "u17_b", code: "jb", name: "U-17 Boys Singles", eventKind: "SINGLES", gender: "MALE", minDob: "2010-01-01", maxDob: null, feeInr: 450 },
  { id: "u17_g", code: "jg", name: "U-17 Girls Singles", eventKind: "SINGLES", gender: "FEMALE", minDob: "2010-01-01", maxDob: null, feeInr: 450 },
  { id: "u19_b", code: "yb", name: "U-19 Boys Singles", eventKind: "SINGLES", gender: "MALE", minDob: "2008-01-01", maxDob: null, feeInr: 500 },
  { id: "u19_g", code: "yg", name: "U-19 Girls Singles", eventKind: "SINGLES", gender: "FEMALE", minDob: "2008-01-01", maxDob: null, feeInr: 500 },
  { id: "mens_open", code: "ms", name: "Men's Open Singles", eventKind: "SINGLES", gender: "MALE", minDob: "1900-01-01", maxDob: null, feeInr: 600, directKoSeedsOverride: 16 },
  { id: "womens_open", code: "ws", name: "Women's Open Singles", eventKind: "SINGLES", gender: "FEMALE", minDob: "1900-01-01", maxDob: null, feeInr: 600 },
  { id: "mens_doubles", code: "md", name: "Men's Doubles", eventKind: "DOUBLES", gender: "MALE", minDob: "1900-01-01", maxDob: null, feeInr: 800 },
  { id: "mixed_doubles", code: "xd", name: "Mixed Doubles", eventKind: "DOUBLES", gender: "MIXED", minDob: "1900-01-01", maxDob: null, feeInr: 800 },
  { id: "vet_39", code: "mv39+", name: "Veteran 39+ Men's Singles", eventKind: "SINGLES", gender: "MALE", minDob: "1900-01-01", maxDob: "1987-12-31", feeInr: 500 },
  { id: "vet_w39", code: "wv39+", name: "Veteran 39+ Women's Singles", eventKind: "SINGLES", gender: "FEMALE", minDob: "1900-01-01", maxDob: "1987-12-31", feeInr: 500 },
  { id: "vet_49", code: "mv49+", name: "Veteran 49+ Men's Singles", eventKind: "SINGLES", gender: "MALE", minDob: "1900-01-01", maxDob: "1977-12-31", feeInr: 500 },
  { id: "vet_59", code: "mv59+", name: "Veteran 59+ Men's Singles", eventKind: "SINGLES", gender: "MALE", minDob: "1900-01-01", maxDob: "1967-12-31", feeInr: 500 },
  { id: "vet_64", code: "mv64+", name: "Veteran 64+ Men's Singles", eventKind: "SINGLES", gender: "MALE", minDob: "1900-01-01", maxDob: "1962-12-31", feeInr: 500 },
];

export const EVENT_CODE_MAP: Record<string, string> = {
  ms: "Men's Open Singles",
  "men's singles": "Men's Open Singles",
  "men's singles (open)": "Men's Open Singles",
  ws: "Women's Open Singles",
  "women's singles": "Women's Open Singles",
  "women's singles (open)": "Women's Open Singles",
  md: "Men's Doubles",
  "men's doubles": "Men's Doubles",
  xd: "Mixed Doubles",
  "mixed doubles": "Mixed Doubles",
  yb: "U-19 Boys Singles",
  "jr. u-19 boys": "U-19 Boys Singles",
  yg: "U-19 Girls Singles",
  "jr. u-19 girls": "U-19 Girls Singles",
  jb: "U-17 Boys Singles",
  "jr. u-17 boys": "U-17 Boys Singles",
  jg: "U-17 Girls Singles",
  "jr. u-17 girls": "U-17 Girls Singles",
  sjb: "U-15 Boys Singles",
  sb: "U-15 Boys Singles",
  "sub jr. u-15 boys": "U-15 Boys Singles",
  sjg: "U-15 Girls Singles",
  sg: "U-15 Girls Singles",
  "sub jr. u-15 girls": "U-15 Girls Singles",
  cb: "U-13 Boys Singles",
  "cadet u-13 boys": "U-13 Boys Singles",
  cg: "U-13 Girls Singles",
  "cadet u-13 girls": "U-13 Girls Singles",
  hb: "U-11 Boys Singles",
  "hopes u-11 boys": "U-11 Boys Singles",
  hg: "U-11 Girls Singles",
  "hopes u-11 girls": "U-11 Girls Singles",
  u9b: "Hopes Boys Singles (U9)",
  "hopes u-9 boys": "Hopes Boys Singles (U9)",
  u9g: "Hopes Girls Singles (U9)",
  "hopes u-9 girls": "Hopes Girls Singles (U9)",
  "mv39+": "Veteran 39+ Men's Singles",
  "men's 39+": "Veteran 39+ Men's Singles",
  "wv39+": "Veteran 39+ Women's Singles",
  "women's 39+": "Veteran 39+ Women's Singles",
  // Note: legacy Code.gs mapped mv40+ -> Veteran 49+; preserve explicit lookup for header-driven parsing
  "mv40+": "Veteran 39+ Men's Singles",
  "mv49+": "Veteran 49+ Men's Singles",
  "mv50+": "Veteran 49+ Men's Singles",
  "men's 49+": "Veteran 49+ Men's Singles",
  "mv59+": "Veteran 59+ Men's Singles",
  "men's 59+": "Veteran 59+ Men's Singles",
  "mv64+": "Veteran 64+ Men's Singles",
  "men's 64+": "Veteran 64+ Men's Singles",
};

export const DEFAULT_CLUB_ALIASES: Record<string, string> = {
  parul: "Parul University",
  "parul university": "Parul University",
  "shakti club of sports": "Shakti Sports Club",
  "shakti sports club": "Shakti Sports Club",
  na: "Independent",
  "n/a": "Independent",
  independent: "Independent",
  "-": "Independent",
};

export function findCategoryByName(name: string): CategoryDefinition | undefined {
  const low = name.trim().toLowerCase();
  return DEFAULT_CATEGORIES.find(
    (c) => c.name.toLowerCase() === low || c.code.toLowerCase() === low,
  );
}
