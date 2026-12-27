import { sql } from "drizzle-orm";
import {
  AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// ============================================================================
// Enums
// ============================================================================

export const tournamentModeEnum = pgEnum("tournament_mode", [
  "DIRECT_KO",
  "GROUPS_TO_KO",
  "TEAM",
]);

export const eventKindEnum = pgEnum("event_kind", [
  "SINGLES",
  "DOUBLES",
  "TEAM",
]);

export const genderEnum = pgEnum("gender", [
  "MALE",
  "FEMALE",
  "MIXED",
  "ALL",
]);

export const teamFormatEnum = pgEnum("team_format", [
  "SWAYTHLING_5",
  "CORBILLON_3",
  "MODIFIED_5",
  "DAVIS_4_DOUBLES",
]);

export const unitTypeEnum = pgEnum("unit_type", [
  "CLUB",
  "SCHOOL",
  "ACADEMY",
  "STATE",
  "INSTITUTION",
  "INDEPENDENT",
]);

export const userRoleEnum = pgEnum("user_role", [
  "DIRECTOR",
  "CHIEF_REFEREE",
  "UMPIRE",
  "REGISTRATION_DESK",
  "PUBLIC",
]);

export const paidStatusEnum = pgEnum("paid_status", [
  "PENDING",
  "PARTIAL",
  "VERIFIED",
  "EXEMPT",
  "IMPORTED",
  "REFUNDED",
]);

export const entryStatusEnum = pgEnum("entry_status", [
  "ACTIVE",
  "PARTNER_ONLY",
  "WITHDRAWN",
  "QUARANTINED",
]);

export const entrySourceEnum = pgEnum("entry_source", [
  "PUBLIC_FORM",
  "XLSX_IMPORT",
  "CSV_IMPORT",
  "PDF_OCR",
  "MANUAL",
]);

export const paymentRefTypeEnum = pgEnum("payment_ref_type", [
  "UPI_UTR",
  "GATEWAY_ID",
  "EXT_REF",
  "CASH",
  "OTHER",
]);

export const paymentVerificationStatusEnum = pgEnum(
  "payment_verification_status",
  ["PENDING", "VERIFIED", "REJECTED", "REFUNDED"],
);

export const rosterEligibilityStatusEnum = pgEnum(
  "roster_eligibility_status",
  ["PENDING", "VALID", "INVALID"],
);

export const rosterSlotRoleEnum = pgEnum("roster_slot_role", [
  "MAIN",
  "RESERVE",
]);

export const lineupStatusEnum = pgEnum("lineup_status", [
  "DRAFT",
  "SUBMITTED",
  "LOCKED",
]);

export const lineupLockReasonEnum = pgEnum("lineup_lock_reason", [
  "TIE_STARTED",
  "REFEREE_OVERRIDE",
  "MANUAL_LOCK",
]);

export const matchSideEnum = pgEnum("match_side", ["P1", "P2"]);
export const tieSideEnum = pgEnum("tie_side", ["A", "X"]);

export const groupStageEnum = pgEnum("group_stage", [
  "STAGE_1_GROUP",
  "TEAM_GROUP",
]);

export const groupStatusEnum = pgEnum("group_status", [
  "OPEN",
  "COMPLETE",
  "PROMOTED",
]);

export const drawStageEnum = pgEnum("draw_stage", [
  "DIRECT_KO",
  "STAGE_2_KO",
  "TEAM_KO",
]);

export const drawStatusEnum = pgEnum("draw_status", [
  "DRAFT",
  "PUBLISHED",
  "IN_PROGRESS",
  "COMPLETE",
]);

export const drawSlotTypeEnum = pgEnum("draw_slot_type", [
  "DIRECT_SEED",
  "QUALIFIER",
  "ENTRY",
  "BYE",
]);

export const matchKindEnum = pgEnum("match_kind", [
  "INDIVIDUAL",
  "TEAM_TIE",
]);

export const matchStageEnum = pgEnum("match_stage", [
  "STAGE_1_GROUP",
  "STAGE_2_KO",
  "DIRECT_KO",
  "TEAM_GROUP",
  "TEAM_KO",
  "PLAYOFF_3RD",
]);

export const matchStatusEnum = pgEnum("match_status", [
  "DIRECT_SEED",
  "BYE",
  "WAITING",
  "QUEUED",
  "CALLED",
  "ON_COURT",
  "DONE",
  "WALKOVER",
  "RETIRED",
  "CANCELLED",
]);

export const rubberTypeEnum = pgEnum("rubber_type", ["S", "D"]);

export const rubberStatusEnum = pgEnum("rubber_status", [
  "WAITING",
  "QUEUED",
  "ON_COURT",
  "DONE",
  "WALKOVER",
  "RETIRED",
  "DEAD",
]);

export const auditActionEnum = pgEnum("audit_action", [
  "SCORE_SET",
  "SCORE_EDIT",
  "WALKOVER",
  "RETIRED",
  "LINEUP_LOCK",
  "RESERVE_SUB",
  "MANUAL_ADVANCE",
  "DEAD_RUBBER_MARKED",
  "IMPORT_COMMIT",
]);

export const pressSectionEnum = pgEnum("press_section", [
  "ROLL_OF_HONOUR",
  "GROUP_QUALIFIERS",
  "KEY_RESULTS",
  "TEAM_RESULTS",
]);

// ============================================================================
// Shared Foundation
// ============================================================================

export const tournaments = pgTable(
  "tournaments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    organiser: text("organiser").notNull().default(""),
    sponsors: text("sponsors").notNull().default(""),
    venue: text("venue").notNull().default(""),
    level: text("level").notNull().default("DISTRICT"),
    startDate: date("start_date"),
    endDate: date("end_date"),
    mode: tournamentModeEnum("mode").notNull().default("GROUPS_TO_KO"),
    tablesCount: integer("tables_count").notNull().default(6),
    matchDurationMins: integer("match_duration_mins").notNull().default(25),
    dayStartTime: text("day_start_time").notNull().default("09:00"),
    defaultGroupSize: integer("default_group_size").notNull().default(4),
    defaultQualifiersPerGroup: integer("default_qualifiers_per_group")
      .notNull()
      .default(1),
    directKoSeeds: integer("direct_ko_seeds").notNull().default(8),
    autoSizeKoToSeeds: boolean("auto_size_ko_to_seeds").notNull().default(true),
    snakeSeeding: boolean("snake_seeding").notNull().default(true),
    separateSameUnitInGroups: boolean("separate_same_unit_in_groups")
      .notNull()
      .default(true),
    /**
     * Policy preference: KO ties always mark unplayed rubbers DEAD on clinch.
     * In Group stage, default is false (mark DEAD on clinch to save table time).
     * Toggle to true to play all rubbers for full RF/RA/RD statistics.
     */
    playAllRubbersInGroups: boolean("play_all_rubbers_in_groups")
      .notNull()
      .default(false),
    upiId: text("upi_id").notNull().default(""),
    payeeName: text("payee_name").notNull().default(""),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("tournaments_slug_idx").on(table.slug),
    check("tournaments_tables_positive", sql`${table.tablesCount} > 0`),
    check("tournaments_group_size_min2", sql`${table.defaultGroupSize} >= 2`),
    check("tournaments_direct_seeds_nonneg", sql`${table.directKoSeeds} >= 0`),
  ],
);

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    eventKind: eventKindEnum("event_kind").notNull().default("SINGLES"),
    gender: genderEnum("gender").notNull().default("ALL"),
    /** Youth eligibility: DOB must be on or after min_dob. */
    minDob: date("min_dob"),
    /** Veteran eligibility: DOB must be on or before max_dob. */
    maxDob: date("max_dob"),
    feeInr: integer("fee_inr").notNull().default(0),
    directKoSeedsOverride: integer("direct_ko_seeds_override"),
    qualifiersPerGroupOverride: integer("qualifiers_per_group_override"),
    groupSizeOverride: integer("group_size_override"),
    teamFormat: teamFormatEnum("team_format"),
    winThreshold: integer("win_threshold").default(3),
    playAllRubbersInGroupsOverride: boolean(
      "play_all_rubbers_in_groups_override",
    ),
    bestOfGames: integer("best_of_games").notNull().default(5),
    playThirdPlace: boolean("play_third_place").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("categories_tournament_code_idx").on(
      table.tournamentId,
      table.code,
    ),
    uniqueIndex("categories_tournament_name_idx").on(
      table.tournamentId,
      table.name,
    ),
    check("categories_best_of_valid", sql`${table.bestOfGames} IN (3, 5, 7)`),
  ],
);

export const clubs = pgTable(
  "clubs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalName: text("canonical_name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    unitType: unitTypeEnum("unit_type").notNull().default("CLUB"),
    isIndependent: boolean("is_independent").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex("clubs_normalized_name_idx").on(table.normalizedName)],
);

/**
 * Normalized alias mapping (e.g., "Parul" -> "Parul University",
 * "Shakti club of sports" -> "Shakti Sports Club").
 * Used by both importers and soft-penalty club separation.
 */
export const clubAliases = pgTable(
  "club_aliases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clubId: uuid("club_id")
      .notNull()
      .references(() => clubs.id, { onDelete: "cascade" }),
    aliasRaw: text("alias_raw").notNull(),
    aliasNormalized: text("alias_normalized").notNull(),
    verified: boolean("verified").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("club_aliases_normalized_idx").on(table.aliasNormalized),
    index("club_aliases_club_idx").on(table.clubId),
  ],
);

export const players = pgTable(
  "players",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** External ID such as TTAB-2026-9118 (nullable; not unique due to dirty spreadsheets). */
    externalPlayerCode: text("external_player_code"),
    fullName: text("full_name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    gender: genderEnum("gender"),
    dob: date("dob"),
    /** Non-unique because academies/coaches share a single WhatsApp phone. */
    phone: text("phone"),
    email: text("email"),
    clubId: uuid("club_id").references(() => clubs.id, {
      onDelete: "set null",
    }),
    ratingPoints: numeric("rating_points", { precision: 10, scale: 2 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("players_normalized_name_idx").on(table.normalizedName),
    index("players_external_code_idx").on(table.externalPlayerCode),
    index("players_phone_idx").on(table.phone),
  ],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    authSubject: text("auth_subject"),
    email: text("email").notNull(),
    name: text("name").notNull(),
    role: userRoleEnum("role").notNull().default("PUBLIC"),
    assignedTable: integer("assigned_table"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("users_email_idx").on(table.email),
    uniqueIndex("users_auth_subject_idx")
      .on(table.authSubject)
      .where(sql`${table.authSubject} IS NOT NULL`),
  ],
);

// ============================================================================
// Entries & Payments
// ============================================================================

export type EligibilityWarning = {
  code: string;
  severity: "INFO" | "WARNING" | "ERROR";
  message: string;
  field?: string;
};

export const entries = pgTable(
  "entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    entryCode: text("entry_code").notNull(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    partnerPlayerId: uuid("partner_player_id").references(() => players.id, {
      onDelete: "set null",
    }),
    partnerRawName: text("partner_raw_name"),
    partnerRawPhone: text("partner_raw_phone"),
    /** Club snapshot at registration time for group/draw separation. */
    clubId: uuid("club_id").references(() => clubs.id, {
      onDelete: "set null",
    }),
    /** NULL means unseeded (replaces magic sentinel 999 in Apps Script). */
    seed: integer("seed"),
    rankingPoints: numeric("ranking_points", { precision: 10, scale: 2 }),
    sourceRankTie: boolean("source_rank_tie").notNull().default(false),
    srNo: integer("sr_no"),
    feeInr: integer("fee_inr").notNull().default(0),
    feeNote: text("fee_note"),
    paidStatus: paidStatusEnum("paid_status").notNull().default("PENDING"),
    entryStatus: entryStatusEnum("entry_status").notNull().default("ACTIVE"),
    eligibilityWarnings: jsonb("eligibility_warnings")
      .$type<EligibilityWarning[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    source: entrySourceEnum("source").notNull().default("MANUAL"),
    sourceRowRef: text("source_row_ref"),
    registeredAt: timestamp("registered_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("entries_tournament_code_idx").on(
      table.tournamentId,
      table.entryCode,
    ),
    uniqueIndex("entries_active_player_cat_idx")
      .on(
        table.tournamentId,
        table.categoryId,
        table.playerId,
        sql`COALESCE(${table.partnerPlayerId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      )
      .where(sql`${table.entryStatus} = 'ACTIVE'`),
    index("entries_cat_seed_idx").on(table.categoryId, table.seed),
    index("entries_club_idx").on(table.clubId),
    check("entries_seed_positive", sql`${table.seed} IS NULL OR ${table.seed} >= 1`),
  ],
);

// Forward-declared teamRosters referenced by paymentTransactions below
export const teamRosters = pgTable(
  "team_rosters",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    teamCode: text("team_code").notNull(),
    name: text("name").notNull(),
    clubId: uuid("club_id").references(() => clubs.id, {
      onDelete: "set null",
    }),
    captainName: text("captain_name").notNull().default(""),
    contactPhone: text("contact_phone").notNull().default(""),
    seed: integer("seed"),
    paidStatus: paidStatusEnum("paid_status").notNull().default("PENDING"),
    feeInr: integer("fee_inr").notNull().default(0),
    eligibilityStatus: rosterEligibilityStatusEnum("eligibility_status")
      .notNull()
      .default("PENDING"),
    eligibilityErrors: jsonb("eligibility_errors")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("team_rosters_tournament_code_idx").on(
      table.tournamentId,
      table.teamCode,
    ),
    index("team_rosters_cat_seed_idx").on(table.categoryId, table.seed),
    check(
      "team_rosters_seed_positive",
      sql`${table.seed} IS NULL OR ${table.seed} >= 1`,
    ),
  ],
);

/**
 * Normalized 1:N payment ledger supporting multi-line Transaction IDs
 * (106 rows in BDTTC-2026 had multiple newline-separated references).
 */
export const paymentTransactions = pgTable(
  "payment_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    entryId: uuid("entry_id").references(() => entries.id, {
      onDelete: "set null",
    }),
    teamRosterId: uuid("team_roster_id").references(() => teamRosters.id, {
      onDelete: "set null",
    }),
    refType: paymentRefTypeEnum("ref_type").notNull().default("OTHER"),
    referenceCode: text("reference_code").notNull(),
    amountInr: integer("amount_inr").notNull().default(0),
    paymentDate: date("payment_date"),
    verificationStatus: paymentVerificationStatusEnum("verification_status")
      .notNull()
      .default("PENDING"),
    verifiedBy: uuid("verified_by").references(() => users.id, {
      onDelete: "set null",
    }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    receiptNo: text("receipt_no"),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("payment_tx_tournament_ref_idx").on(
      table.tournamentId,
      table.referenceCode,
    ),
    index("payment_tx_entry_idx").on(table.entryId),
    index("payment_tx_team_idx").on(table.teamRosterId),
    index("payment_tx_status_idx").on(table.verificationStatus),
  ],
);

export const teamRosterPlayers = pgTable(
  "team_roster_players",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    teamRosterId: uuid("team_roster_id")
      .notNull()
      .references(() => teamRosters.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    slotRole: rosterSlotRoleEnum("slot_role").notNull().default("MAIN"),
    rankOrder: integer("rank_order").notNull(),
    isCaptain: boolean("is_captain").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("team_roster_players_unique_idx").on(
      table.teamRosterId,
      table.playerId,
    ),
    index("team_roster_players_player_idx").on(table.playerId),
  ],
);

// ============================================================================
// Groups & Draws
// ============================================================================

export const groups = pgTable(
  "groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    stage: groupStageEnum("stage").notNull().default("STAGE_1_GROUP"),
    groupNum: integer("group_num").notNull(),
    groupLetter: text("group_letter").notNull(),
    targetSize: integer("target_size").notNull().default(4),
    qualifiersCount: integer("qualifiers_count").notNull().default(1),
    status: groupStatusEnum("status").notNull().default("OPEN"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("groups_cat_stage_num_idx").on(
      table.categoryId,
      table.stage,
      table.groupNum,
    ),
  ],
);

export const groupMembers = pgTable(
  "group_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    entryId: uuid("entry_id").references(() => entries.id, {
      onDelete: "cascade",
    }),
    teamRosterId: uuid("team_roster_id").references(() => teamRosters.id, {
      onDelete: "cascade",
    }),
    seedInGroup: integer("seed_in_group"),
    drawOrder: integer("draw_order").notNull(),
    played: integer("played").notNull().default(0),
    won: integer("won").notNull().default(0),
    lost: integer("lost").notNull().default(0),
    rubbersFor: integer("rubbers_for").notNull().default(0),
    rubbersAgainst: integer("rubbers_against").notNull().default(0),
    rubberDiff: integer("rubber_diff").notNull().default(0),
    gamesFor: integer("games_for").notNull().default(0),
    gamesAgainst: integer("games_against").notNull().default(0),
    gameRatio: numeric("game_ratio", { precision: 10, scale: 4 })
      .notNull()
      .default("0"),
    pointsFor: integer("points_for").notNull().default(0),
    pointsAgainst: integer("points_against").notNull().default(0),
    pointsRatio: numeric("points_ratio", { precision: 10, scale: 4 })
      .notNull()
      .default("0"),
    standingsPts: integer("standings_pts").notNull().default(0),
    position: integer("position"),
    qualTag: text("qual_tag"),
    tiebreakNote: text("tiebreak_note"),
    recomputedAt: timestamp("recomputed_at", { withTimezone: true }),
  },
  (table) => [
    index("group_members_group_pos_idx").on(table.groupId, table.position),
    check(
      "group_members_exactly_one_participant",
      sql`(${table.entryId} IS NOT NULL)::int + (${table.teamRosterId} IS NOT NULL)::int = 1`,
    ),
  ],
);

export const draws = pgTable(
  "draws",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    stage: drawStageEnum("stage").notNull(),
    drawSize: integer("draw_size").notNull(),
    displayLabel: text("display_label"),
    roundsCount: integer("rounds_count").notNull(),
    hasThirdPlaceMatch: boolean("has_third_place_match")
      .notNull()
      .default(false),
    directKoSeedCount: integer("direct_ko_seed_count").notNull().default(0),
    status: drawStatusEnum("status").notNull().default("DRAFT"),
    generatedAt: timestamp("generated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("draws_cat_stage_idx").on(table.categoryId, table.stage),
    check("draws_size_min2", sql`${table.drawSize} >= 2`),
  ],
);

export const drawSlots = pgTable(
  "draw_slots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    drawId: uuid("draw_id")
      .notNull()
      .references(() => draws.id, { onDelete: "cascade" }),
    slotIndex: integer("slot_index").notNull(),
    anchorSeedRank: integer("anchor_seed_rank"),
    entryId: uuid("entry_id").references(() => entries.id, {
      onDelete: "set null",
    }),
    teamRosterId: uuid("team_roster_id").references(() => teamRosters.id, {
      onDelete: "set null",
    }),
    slotType: drawSlotTypeEnum("slot_type").notNull(),
    sourceGroupId: uuid("source_group_id").references(() => groups.id, {
      onDelete: "set null",
    }),
    sourceGroupPos: integer("source_group_pos"),
    stage2Seed: integer("stage2_seed"),
    unitClubId: uuid("unit_club_id").references(() => clubs.id, {
      onDelete: "set null",
    }),
    isLocked: boolean("is_locked").notNull().default(false),
  },
  (table) => [
    uniqueIndex("draw_slots_draw_slot_idx").on(table.drawId, table.slotIndex),
  ],
);

// ============================================================================
// Schedule / Matches, Tie Lineups, Rubbers, Audit Log & PressResult
// ============================================================================

export type ParsedGameScore = {
  p1: number;
  p2: number;
};

export const matches = pgTable(
  "matches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    matchCode: text("match_code").notNull(),
    matchKind: matchKindEnum("match_kind").notNull().default("INDIVIDUAL"),
    stage: matchStageEnum("stage").notNull(),
    groupId: uuid("group_id").references(() => groups.id, {
      onDelete: "set null",
    }),
    drawId: uuid("draw_id").references(() => draws.id, {
      onDelete: "set null",
    }),
    roundNum: integer("round_num").notNull().default(1),
    roundLabel: text("round_label").notNull(),
    matchInRound: integer("match_in_round").notNull().default(1),
    matchSeqLabel: text("match_seq_label"),

    // Bracket graph links
    drawRef: text("draw_ref"),
    nextMatchId: uuid("next_match_id").references(
      (): AnyPgColumn => matches.id,
      { onDelete: "set null" },
    ),
    nextSide: matchSideEnum("next_side"),
    loserNextMatchId: uuid("loser_next_match_id").references(
      (): AnyPgColumn => matches.id,
      { onDelete: "set null" },
    ),
    loserNextSide: matchSideEnum("loser_next_side"),

    // Individual participants
    p1EntryId: uuid("p1_entry_id").references(() => entries.id, {
      onDelete: "set null",
    }),
    p2EntryId: uuid("p2_entry_id").references(() => entries.id, {
      onDelete: "set null",
    }),

    // Team tie participants
    teamAId: uuid("team_a_id").references(() => teamRosters.id, {
      onDelete: "set null",
    }),
    teamXId: uuid("team_x_id").references(() => teamRosters.id, {
      onDelete: "set null",
    }),
    p1LabelOverride: text("p1_label_override"),
    p2LabelOverride: text("p2_label_override"),
    teamFormat: teamFormatEnum("team_format"),
    winThreshold: integer("win_threshold"),

    // Scheduling & referee desk
    scheduledTime: timestamp("scheduled_time", { withTimezone: true }),
    tableNo: integer("table_no"),
    waveNum: integer("wave_num"),
    umpireId: uuid("umpire_id").references(() => users.id, {
      onDelete: "set null",
    }),
    callStartedAt: timestamp("call_started_at", { withTimezone: true }),
    knockupEndsAt: timestamp("knockup_ends_at", { withTimezone: true }),
    walkoverDeadlineAt: timestamp("walkover_deadline_at", {
      withTimezone: true,
    }),
    conflictFlags: jsonb("conflict_flags")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),

    // Scoring & state (with optimistic concurrency version for offline PWA sync)
    status: matchStatusEnum("status").notNull().default("QUEUED"),
    rawScore: text("raw_score"),
    parsedGames: jsonb("parsed_games").$type<ParsedGameScore[]>(),
    p1Games: integer("p1_games").notNull().default(0),
    p2Games: integer("p2_games").notNull().default(0),
    p1Points: integer("p1_points").notNull().default(0),
    p2Points: integer("p2_points").notNull().default(0),
    winnerSide: integer("winner_side"),
    winnerEntryId: uuid("winner_entry_id").references(() => entries.id, {
      onDelete: "set null",
    }),
    winnerTeamId: uuid("winner_team_id").references(() => teamRosters.id, {
      onDelete: "set null",
    }),
    version: integer("version").notNull().default(1),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("matches_tournament_code_idx").on(
      table.tournamentId,
      table.matchCode,
    ),
    index("matches_status_table_idx").on(
      table.tournamentId,
      table.status,
      table.tableNo,
    ),
    index("matches_next_match_idx").on(table.nextMatchId),
    index("matches_group_idx").on(table.groupId),
    index("matches_draw_idx").on(table.drawId),
    check(
      "matches_winner_side_valid",
      sql`${table.winnerSide} IS NULL OR ${table.winnerSide} IN (1, 2)`,
    ),
  ],
);

export type ReserveSubstitution = {
  slotKey: string;
  outPlayerId: string;
  inPlayerId: string;
  reason: string;
  approvedBy: string;
  at: string;
};

/**
 * Per-tie lineup assignments & lock enforcement (fixes missing lineup lock
 * and unreachable Players 4 & 5 / Reserve slots in Apps Script).
 */
export const tieLineups = pgTable(
  "tie_lineups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    matchId: uuid("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    teamRosterId: uuid("team_roster_id")
      .notNull()
      .references(() => teamRosters.id, { onDelete: "cascade" }),
    side: tieSideEnum("side").notNull(),
    /** Maps logical slot labels ("A","B","C","D1") -> player UUID(s). */
    assignments: jsonb("assignments")
      .$type<Record<string, string | string[]>>()
      .notNull(),
    status: lineupStatusEnum("status").notNull().default("DRAFT"),
    submittedBy: uuid("submitted_by").references(() => users.id, {
      onDelete: "set null",
    }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    lockedBy: uuid("locked_by").references(() => users.id, {
      onDelete: "set null",
    }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockReason: lineupLockReasonEnum("lock_reason"),
    reserveSubs: jsonb("reserve_subs")
      .$type<ReserveSubstitution[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("tie_lineups_match_side_idx").on(table.matchId, table.side),
    index("tie_lineups_team_idx").on(table.teamRosterId),
  ],
);

export const rubbers = pgTable(
  "rubbers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    matchId: uuid("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    rubberCode: text("rubber_code").notNull(),
    rubberOrder: integer("rubber_order").notNull(),
    rubberType: rubberTypeEnum("rubber_type").notNull(),
    pairingLabel: text("pairing_label").notNull(),
    teamAPlayerIds: uuid("team_a_player_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    teamXPlayerIds: uuid("team_x_player_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    status: rubberStatusEnum("status").notNull().default("WAITING"),
    rawScore: text("raw_score"),
    parsedGames: jsonb("parsed_games").$type<ParsedGameScore[]>(),
    aGames: integer("a_games").notNull().default(0),
    xGames: integer("x_games").notNull().default(0),
    aPoints: integer("a_points").notNull().default(0),
    xPoints: integer("x_points").notNull().default(0),
    winnerSide: integer("winner_side"),
    isDead: boolean("is_dead").notNull().default(false),
    version: integer("version").notNull().default(1),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("rubbers_match_code_idx").on(table.matchId, table.rubberCode),
    index("rubbers_match_order_idx").on(table.matchId, table.rubberOrder),
    check(
      "rubbers_winner_side_valid",
      sql`${table.winnerSide} IS NULL OR ${table.winnerSide} IN (1, 2)`,
    ),
  ],
);

/**
 * Append-only immutable audit log + offline PWA mutation idempotency ledger.
 */
export const scoreAuditLogs = pgTable(
  "score_audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    matchId: uuid("match_id").references(() => matches.id, {
      onDelete: "set null",
    }),
    rubberId: uuid("rubber_id").references(() => rubbers.id, {
      onDelete: "set null",
    }),
    actorId: uuid("actor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    clientMutationId: text("client_mutation_id").notNull(),
    action: auditActionEnum("action").notNull(),
    beforeState: jsonb("before_state").$type<Record<string, unknown>>(),
    afterState: jsonb("after_state").$type<Record<string, unknown>>(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("score_audit_client_mutation_idx").on(table.clientMutationId),
    index("score_audit_match_idx").on(table.matchId, table.createdAt),
  ],
);

export type PressHeadlineLine = {
  matchCode: string;
  category: string;
  round: string;
  winner: string;
  loser: string;
  score: string;
  bulletinText: string;
};

export const pressResults = pgTable(
  "press_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    editionLabel: text("edition_label").notNull(),
    section: pressSectionEnum("section").notNull(),
    championName: text("champion_name"),
    runnerUpName: text("runner_up_name"),
    thirdPlaceName: text("third_place_name"),
    semifinalists: text("semifinalists")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    headlineLines: jsonb("headline_lines")
      .$type<PressHeadlineLine[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    whatsappMarkdown: text("whatsapp_markdown").notNull().default(""),
    isPublished: boolean("is_published").notNull().default(false),
    generatedBy: uuid("generated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    generatedAt: timestamp("generated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("press_results_tournament_idx").on(
      table.tournamentId,
      table.generatedAt,
    ),
  ],
);
