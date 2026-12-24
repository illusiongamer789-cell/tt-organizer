CREATE TYPE "public"."audit_action" AS ENUM('SCORE_SET', 'SCORE_EDIT', 'WALKOVER', 'RETIRED', 'LINEUP_LOCK', 'RESERVE_SUB', 'MANUAL_ADVANCE', 'DEAD_RUBBER_MARKED', 'IMPORT_COMMIT');--> statement-breakpoint
CREATE TYPE "public"."draw_slot_type" AS ENUM('DIRECT_SEED', 'QUALIFIER', 'ENTRY', 'BYE');--> statement-breakpoint
CREATE TYPE "public"."draw_stage" AS ENUM('DIRECT_KO', 'STAGE_2_KO', 'TEAM_KO');--> statement-breakpoint
CREATE TYPE "public"."draw_status" AS ENUM('DRAFT', 'PUBLISHED', 'IN_PROGRESS', 'COMPLETE');--> statement-breakpoint
CREATE TYPE "public"."entry_source" AS ENUM('PUBLIC_FORM', 'XLSX_IMPORT', 'CSV_IMPORT', 'PDF_OCR', 'MANUAL');--> statement-breakpoint
CREATE TYPE "public"."entry_status" AS ENUM('ACTIVE', 'PARTNER_ONLY', 'WITHDRAWN', 'QUARANTINED');--> statement-breakpoint
CREATE TYPE "public"."event_kind" AS ENUM('SINGLES', 'DOUBLES', 'TEAM');--> statement-breakpoint
CREATE TYPE "public"."gender" AS ENUM('MALE', 'FEMALE', 'MIXED', 'ALL');--> statement-breakpoint
CREATE TYPE "public"."group_stage" AS ENUM('STAGE_1_GROUP', 'TEAM_GROUP');--> statement-breakpoint
CREATE TYPE "public"."group_status" AS ENUM('OPEN', 'COMPLETE', 'PROMOTED');--> statement-breakpoint
CREATE TYPE "public"."lineup_lock_reason" AS ENUM('TIE_STARTED', 'REFEREE_OVERRIDE', 'MANUAL_LOCK');--> statement-breakpoint
CREATE TYPE "public"."lineup_status" AS ENUM('DRAFT', 'SUBMITTED', 'LOCKED');--> statement-breakpoint
CREATE TYPE "public"."match_kind" AS ENUM('INDIVIDUAL', 'TEAM_TIE');--> statement-breakpoint
CREATE TYPE "public"."match_side" AS ENUM('P1', 'P2');--> statement-breakpoint
CREATE TYPE "public"."match_stage" AS ENUM('STAGE_1_GROUP', 'STAGE_2_KO', 'DIRECT_KO', 'TEAM_GROUP', 'TEAM_KO', 'PLAYOFF_3RD');--> statement-breakpoint
CREATE TYPE "public"."match_status" AS ENUM('DIRECT_SEED', 'BYE', 'WAITING', 'QUEUED', 'CALLED', 'ON_COURT', 'DONE', 'WALKOVER', 'RETIRED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."paid_status" AS ENUM('PENDING', 'PARTIAL', 'VERIFIED', 'EXEMPT', 'IMPORTED', 'REFUNDED');--> statement-breakpoint
CREATE TYPE "public"."payment_ref_type" AS ENUM('UPI_UTR', 'GATEWAY_ID', 'EXT_REF', 'CASH', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."payment_verification_status" AS ENUM('PENDING', 'VERIFIED', 'REJECTED', 'REFUNDED');--> statement-breakpoint
CREATE TYPE "public"."press_section" AS ENUM('ROLL_OF_HONOUR', 'GROUP_QUALIFIERS', 'KEY_RESULTS', 'TEAM_RESULTS');--> statement-breakpoint
CREATE TYPE "public"."roster_eligibility_status" AS ENUM('PENDING', 'VALID', 'INVALID');--> statement-breakpoint
CREATE TYPE "public"."roster_slot_role" AS ENUM('MAIN', 'RESERVE');--> statement-breakpoint
CREATE TYPE "public"."rubber_status" AS ENUM('WAITING', 'QUEUED', 'ON_COURT', 'DONE', 'WALKOVER', 'RETIRED', 'DEAD');--> statement-breakpoint
CREATE TYPE "public"."rubber_type" AS ENUM('S', 'D');--> statement-breakpoint
CREATE TYPE "public"."team_format" AS ENUM('SWAYTHLING_5', 'CORBILLON_3', 'MODIFIED_5', 'DAVIS_4_DOUBLES');--> statement-breakpoint
CREATE TYPE "public"."tie_side" AS ENUM('A', 'X');--> statement-breakpoint
CREATE TYPE "public"."tournament_mode" AS ENUM('DIRECT_KO', 'GROUPS_TO_KO', 'TEAM');--> statement-breakpoint
CREATE TYPE "public"."unit_type" AS ENUM('CLUB', 'SCHOOL', 'ACADEMY', 'STATE', 'INSTITUTION', 'INDEPENDENT');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('DIRECTOR', 'CHIEF_REFEREE', 'UMPIRE', 'REGISTRATION_DESK', 'PUBLIC');--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"event_kind" "event_kind" DEFAULT 'SINGLES' NOT NULL,
	"gender" "gender" DEFAULT 'ALL' NOT NULL,
	"min_dob" date,
	"max_dob" date,
	"fee_inr" integer DEFAULT 0 NOT NULL,
	"direct_ko_seeds_override" integer,
	"qualifiers_per_group_override" integer,
	"group_size_override" integer,
	"team_format" "team_format",
	"win_threshold" integer DEFAULT 3,
	"play_all_rubbers_in_groups_override" boolean,
	"best_of_games" integer DEFAULT 5 NOT NULL,
	"play_third_place" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_best_of_valid" CHECK ("categories"."best_of_games" IN (3, 5, 7))
);
--> statement-breakpoint
CREATE TABLE "club_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"club_id" uuid NOT NULL,
	"alias_raw" text NOT NULL,
	"alias_normalized" text NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clubs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical_name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"unit_type" "unit_type" DEFAULT 'CLUB' NOT NULL,
	"is_independent" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "draw_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"draw_id" uuid NOT NULL,
	"slot_index" integer NOT NULL,
	"anchor_seed_rank" integer,
	"entry_id" uuid,
	"team_roster_id" uuid,
	"slot_type" "draw_slot_type" NOT NULL,
	"source_group_id" uuid,
	"source_group_pos" integer,
	"stage2_seed" integer,
	"unit_club_id" uuid,
	"is_locked" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "draws" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"stage" "draw_stage" NOT NULL,
	"draw_size" integer NOT NULL,
	"display_label" text,
	"rounds_count" integer NOT NULL,
	"has_third_place_match" boolean DEFAULT false NOT NULL,
	"direct_ko_seed_count" integer DEFAULT 0 NOT NULL,
	"status" "draw_status" DEFAULT 'DRAFT' NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "draws_size_min2" CHECK ("draws"."draw_size" >= 2)
);
--> statement-breakpoint
CREATE TABLE "entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"entry_code" text NOT NULL,
	"player_id" uuid NOT NULL,
	"partner_player_id" uuid,
	"partner_raw_name" text,
	"partner_raw_phone" text,
	"club_id" uuid,
	"seed" integer,
	"ranking_points" numeric(10, 2),
	"source_rank_tie" boolean DEFAULT false NOT NULL,
	"sr_no" integer,
	"fee_inr" integer DEFAULT 0 NOT NULL,
	"fee_note" text,
	"paid_status" "paid_status" DEFAULT 'PENDING' NOT NULL,
	"entry_status" "entry_status" DEFAULT 'ACTIVE' NOT NULL,
	"eligibility_warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" "entry_source" DEFAULT 'MANUAL' NOT NULL,
	"source_row_ref" text,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entries_seed_positive" CHECK ("entries"."seed" IS NULL OR "entries"."seed" >= 1)
);
--> statement-breakpoint
CREATE TABLE "group_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"entry_id" uuid,
	"team_roster_id" uuid,
	"seed_in_group" integer,
	"draw_order" integer NOT NULL,
	"played" integer DEFAULT 0 NOT NULL,
	"won" integer DEFAULT 0 NOT NULL,
	"lost" integer DEFAULT 0 NOT NULL,
	"rubbers_for" integer DEFAULT 0 NOT NULL,
	"rubbers_against" integer DEFAULT 0 NOT NULL,
	"rubber_diff" integer DEFAULT 0 NOT NULL,
	"games_for" integer DEFAULT 0 NOT NULL,
	"games_against" integer DEFAULT 0 NOT NULL,
	"game_ratio" numeric(10, 4) DEFAULT '0' NOT NULL,
	"points_for" integer DEFAULT 0 NOT NULL,
	"points_against" integer DEFAULT 0 NOT NULL,
	"points_ratio" numeric(10, 4) DEFAULT '0' NOT NULL,
	"standings_pts" integer DEFAULT 0 NOT NULL,
	"position" integer,
	"qual_tag" text,
	"tiebreak_note" text,
	"recomputed_at" timestamp with time zone,
	CONSTRAINT "group_members_exactly_one_participant" CHECK (("group_members"."entry_id" IS NOT NULL)::int + ("group_members"."team_roster_id" IS NOT NULL)::int = 1)
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"stage" "group_stage" DEFAULT 'STAGE_1_GROUP' NOT NULL,
	"group_num" integer NOT NULL,
	"group_letter" text NOT NULL,
	"target_size" integer DEFAULT 4 NOT NULL,
	"qualifiers_count" integer DEFAULT 1 NOT NULL,
	"status" "group_status" DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"match_code" text NOT NULL,
	"match_kind" "match_kind" DEFAULT 'INDIVIDUAL' NOT NULL,
	"stage" "match_stage" NOT NULL,
	"group_id" uuid,
	"draw_id" uuid,
	"round_num" integer DEFAULT 1 NOT NULL,
	"round_label" text NOT NULL,
	"match_in_round" integer DEFAULT 1 NOT NULL,
	"match_seq_label" text,
	"draw_ref" text,
	"next_match_id" uuid,
	"next_side" "match_side",
	"loser_next_match_id" uuid,
	"loser_next_side" "match_side",
	"p1_entry_id" uuid,
	"p2_entry_id" uuid,
	"team_a_id" uuid,
	"team_x_id" uuid,
	"p1_label_override" text,
	"p2_label_override" text,
	"team_format" "team_format",
	"win_threshold" integer,
	"scheduled_time" timestamp with time zone,
	"table_no" integer,
	"wave_num" integer,
	"umpire_id" uuid,
	"call_started_at" timestamp with time zone,
	"knockup_ends_at" timestamp with time zone,
	"walkover_deadline_at" timestamp with time zone,
	"conflict_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "match_status" DEFAULT 'QUEUED' NOT NULL,
	"raw_score" text,
	"parsed_games" jsonb,
	"p1_games" integer DEFAULT 0 NOT NULL,
	"p2_games" integer DEFAULT 0 NOT NULL,
	"p1_points" integer DEFAULT 0 NOT NULL,
	"p2_points" integer DEFAULT 0 NOT NULL,
	"winner_side" integer,
	"winner_entry_id" uuid,
	"winner_team_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "matches_winner_side_valid" CHECK ("matches"."winner_side" IS NULL OR "matches"."winner_side" IN (1, 2))
);
--> statement-breakpoint
CREATE TABLE "payment_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"entry_id" uuid,
	"team_roster_id" uuid,
	"ref_type" "payment_ref_type" DEFAULT 'OTHER' NOT NULL,
	"reference_code" text NOT NULL,
	"amount_inr" integer DEFAULT 0 NOT NULL,
	"payment_date" date,
	"verification_status" "payment_verification_status" DEFAULT 'PENDING' NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"receipt_no" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"external_player_code" text,
	"full_name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"gender" "gender",
	"dob" date,
	"phone" text,
	"email" text,
	"club_id" uuid,
	"rating_points" numeric(10, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "press_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid,
	"edition_label" text NOT NULL,
	"section" "press_section" NOT NULL,
	"champion_name" text,
	"runner_up_name" text,
	"third_place_name" text,
	"semifinalists" text[] DEFAULT '{}'::text[] NOT NULL,
	"headline_lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"whatsapp_markdown" text DEFAULT '' NOT NULL,
	"is_published" boolean DEFAULT false NOT NULL,
	"generated_by" uuid,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rubbers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" uuid NOT NULL,
	"rubber_code" text NOT NULL,
	"rubber_order" integer NOT NULL,
	"rubber_type" "rubber_type" NOT NULL,
	"pairing_label" text NOT NULL,
	"team_a_player_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"team_x_player_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" "rubber_status" DEFAULT 'WAITING' NOT NULL,
	"raw_score" text,
	"parsed_games" jsonb,
	"a_games" integer DEFAULT 0 NOT NULL,
	"x_games" integer DEFAULT 0 NOT NULL,
	"a_points" integer DEFAULT 0 NOT NULL,
	"x_points" integer DEFAULT 0 NOT NULL,
	"winner_side" integer,
	"is_dead" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"completed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rubbers_winner_side_valid" CHECK ("rubbers"."winner_side" IS NULL OR "rubbers"."winner_side" IN (1, 2))
);
--> statement-breakpoint
CREATE TABLE "score_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"match_id" uuid,
	"rubber_id" uuid,
	"actor_id" uuid,
	"client_mutation_id" text NOT NULL,
	"action" "audit_action" NOT NULL,
	"before_state" jsonb,
	"after_state" jsonb,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_roster_players" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_roster_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"slot_role" "roster_slot_role" DEFAULT 'MAIN' NOT NULL,
	"rank_order" integer NOT NULL,
	"is_captain" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_rosters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"team_code" text NOT NULL,
	"name" text NOT NULL,
	"club_id" uuid,
	"captain_name" text DEFAULT '' NOT NULL,
	"contact_phone" text DEFAULT '' NOT NULL,
	"seed" integer,
	"paid_status" "paid_status" DEFAULT 'PENDING' NOT NULL,
	"fee_inr" integer DEFAULT 0 NOT NULL,
	"eligibility_status" "roster_eligibility_status" DEFAULT 'PENDING' NOT NULL,
	"eligibility_errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_rosters_seed_positive" CHECK ("team_rosters"."seed" IS NULL OR "team_rosters"."seed" >= 1)
);
--> statement-breakpoint
CREATE TABLE "tie_lineups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" uuid NOT NULL,
	"team_roster_id" uuid NOT NULL,
	"side" "tie_side" NOT NULL,
	"assignments" jsonb NOT NULL,
	"status" "lineup_status" DEFAULT 'DRAFT' NOT NULL,
	"submitted_by" uuid,
	"submitted_at" timestamp with time zone,
	"locked_by" uuid,
	"locked_at" timestamp with time zone,
	"lock_reason" "lineup_lock_reason",
	"reserve_subs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tournaments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"organiser" text DEFAULT '' NOT NULL,
	"sponsors" text DEFAULT '' NOT NULL,
	"venue" text DEFAULT '' NOT NULL,
	"start_date" date,
	"end_date" date,
	"mode" "tournament_mode" DEFAULT 'GROUPS_TO_KO' NOT NULL,
	"tables_count" integer DEFAULT 6 NOT NULL,
	"match_duration_mins" integer DEFAULT 25 NOT NULL,
	"day_start_time" text DEFAULT '09:00' NOT NULL,
	"default_group_size" integer DEFAULT 4 NOT NULL,
	"default_qualifiers_per_group" integer DEFAULT 1 NOT NULL,
	"direct_ko_seeds" integer DEFAULT 8 NOT NULL,
	"auto_size_ko_to_seeds" boolean DEFAULT true NOT NULL,
	"snake_seeding" boolean DEFAULT true NOT NULL,
	"separate_same_unit_in_groups" boolean DEFAULT true NOT NULL,
	"play_all_rubbers_in_groups" boolean DEFAULT false NOT NULL,
	"upi_id" text DEFAULT '' NOT NULL,
	"payee_name" text DEFAULT '' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tournaments_tables_positive" CHECK ("tournaments"."tables_count" > 0),
	CONSTRAINT "tournaments_group_size_min2" CHECK ("tournaments"."default_group_size" >= 2),
	CONSTRAINT "tournaments_direct_seeds_nonneg" CHECK ("tournaments"."direct_ko_seeds" >= 0)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auth_subject" text,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role" "user_role" DEFAULT 'PUBLIC' NOT NULL,
	"assigned_table" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_aliases" ADD CONSTRAINT "club_aliases_club_id_clubs_id_fk" FOREIGN KEY ("club_id") REFERENCES "public"."clubs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draw_slots" ADD CONSTRAINT "draw_slots_draw_id_draws_id_fk" FOREIGN KEY ("draw_id") REFERENCES "public"."draws"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draw_slots" ADD CONSTRAINT "draw_slots_entry_id_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draw_slots" ADD CONSTRAINT "draw_slots_team_roster_id_team_rosters_id_fk" FOREIGN KEY ("team_roster_id") REFERENCES "public"."team_rosters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draw_slots" ADD CONSTRAINT "draw_slots_source_group_id_groups_id_fk" FOREIGN KEY ("source_group_id") REFERENCES "public"."groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draw_slots" ADD CONSTRAINT "draw_slots_unit_club_id_clubs_id_fk" FOREIGN KEY ("unit_club_id") REFERENCES "public"."clubs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draws" ADD CONSTRAINT "draws_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draws" ADD CONSTRAINT "draws_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_partner_player_id_players_id_fk" FOREIGN KEY ("partner_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_club_id_clubs_id_fk" FOREIGN KEY ("club_id") REFERENCES "public"."clubs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_entry_id_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_team_roster_id_team_rosters_id_fk" FOREIGN KEY ("team_roster_id") REFERENCES "public"."team_rosters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_draw_id_draws_id_fk" FOREIGN KEY ("draw_id") REFERENCES "public"."draws"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_next_match_id_matches_id_fk" FOREIGN KEY ("next_match_id") REFERENCES "public"."matches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_loser_next_match_id_matches_id_fk" FOREIGN KEY ("loser_next_match_id") REFERENCES "public"."matches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_p1_entry_id_entries_id_fk" FOREIGN KEY ("p1_entry_id") REFERENCES "public"."entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_p2_entry_id_entries_id_fk" FOREIGN KEY ("p2_entry_id") REFERENCES "public"."entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_team_a_id_team_rosters_id_fk" FOREIGN KEY ("team_a_id") REFERENCES "public"."team_rosters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_team_x_id_team_rosters_id_fk" FOREIGN KEY ("team_x_id") REFERENCES "public"."team_rosters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_umpire_id_users_id_fk" FOREIGN KEY ("umpire_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_winner_entry_id_entries_id_fk" FOREIGN KEY ("winner_entry_id") REFERENCES "public"."entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_winner_team_id_team_rosters_id_fk" FOREIGN KEY ("winner_team_id") REFERENCES "public"."team_rosters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_entry_id_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_team_roster_id_team_rosters_id_fk" FOREIGN KEY ("team_roster_id") REFERENCES "public"."team_rosters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_club_id_clubs_id_fk" FOREIGN KEY ("club_id") REFERENCES "public"."clubs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "press_results" ADD CONSTRAINT "press_results_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "press_results" ADD CONSTRAINT "press_results_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "press_results" ADD CONSTRAINT "press_results_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rubbers" ADD CONSTRAINT "rubbers_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_audit_logs" ADD CONSTRAINT "score_audit_logs_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_audit_logs" ADD CONSTRAINT "score_audit_logs_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_audit_logs" ADD CONSTRAINT "score_audit_logs_rubber_id_rubbers_id_fk" FOREIGN KEY ("rubber_id") REFERENCES "public"."rubbers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_audit_logs" ADD CONSTRAINT "score_audit_logs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_roster_players" ADD CONSTRAINT "team_roster_players_team_roster_id_team_rosters_id_fk" FOREIGN KEY ("team_roster_id") REFERENCES "public"."team_rosters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_roster_players" ADD CONSTRAINT "team_roster_players_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_rosters" ADD CONSTRAINT "team_rosters_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_rosters" ADD CONSTRAINT "team_rosters_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_rosters" ADD CONSTRAINT "team_rosters_club_id_clubs_id_fk" FOREIGN KEY ("club_id") REFERENCES "public"."clubs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tie_lineups" ADD CONSTRAINT "tie_lineups_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tie_lineups" ADD CONSTRAINT "tie_lineups_team_roster_id_team_rosters_id_fk" FOREIGN KEY ("team_roster_id") REFERENCES "public"."team_rosters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tie_lineups" ADD CONSTRAINT "tie_lineups_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tie_lineups" ADD CONSTRAINT "tie_lineups_locked_by_users_id_fk" FOREIGN KEY ("locked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "categories_tournament_code_idx" ON "categories" USING btree ("tournament_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_tournament_name_idx" ON "categories" USING btree ("tournament_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "club_aliases_normalized_idx" ON "club_aliases" USING btree ("alias_normalized");--> statement-breakpoint
CREATE INDEX "club_aliases_club_idx" ON "club_aliases" USING btree ("club_id");--> statement-breakpoint
CREATE UNIQUE INDEX "clubs_normalized_name_idx" ON "clubs" USING btree ("normalized_name");--> statement-breakpoint
CREATE UNIQUE INDEX "draw_slots_draw_slot_idx" ON "draw_slots" USING btree ("draw_id","slot_index");--> statement-breakpoint
CREATE UNIQUE INDEX "draws_cat_stage_idx" ON "draws" USING btree ("category_id","stage");--> statement-breakpoint
CREATE UNIQUE INDEX "entries_tournament_code_idx" ON "entries" USING btree ("tournament_id","entry_code");--> statement-breakpoint
CREATE UNIQUE INDEX "entries_active_player_cat_idx" ON "entries" USING btree ("tournament_id","category_id","player_id",COALESCE("partner_player_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "entries"."entry_status" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "entries_cat_seed_idx" ON "entries" USING btree ("category_id","seed");--> statement-breakpoint
CREATE INDEX "entries_club_idx" ON "entries" USING btree ("club_id");--> statement-breakpoint
CREATE INDEX "group_members_group_pos_idx" ON "group_members" USING btree ("group_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "groups_cat_stage_num_idx" ON "groups" USING btree ("category_id","stage","group_num");--> statement-breakpoint
CREATE UNIQUE INDEX "matches_tournament_code_idx" ON "matches" USING btree ("tournament_id","match_code");--> statement-breakpoint
CREATE INDEX "matches_status_table_idx" ON "matches" USING btree ("tournament_id","status","table_no");--> statement-breakpoint
CREATE INDEX "matches_next_match_idx" ON "matches" USING btree ("next_match_id");--> statement-breakpoint
CREATE INDEX "matches_group_idx" ON "matches" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "matches_draw_idx" ON "matches" USING btree ("draw_id");--> statement-breakpoint
CREATE INDEX "payment_tx_tournament_ref_idx" ON "payment_transactions" USING btree ("tournament_id","reference_code");--> statement-breakpoint
CREATE INDEX "payment_tx_entry_idx" ON "payment_transactions" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "payment_tx_team_idx" ON "payment_transactions" USING btree ("team_roster_id");--> statement-breakpoint
CREATE INDEX "payment_tx_status_idx" ON "payment_transactions" USING btree ("verification_status");--> statement-breakpoint
CREATE INDEX "players_normalized_name_idx" ON "players" USING btree ("normalized_name");--> statement-breakpoint
CREATE INDEX "players_external_code_idx" ON "players" USING btree ("external_player_code");--> statement-breakpoint
CREATE INDEX "players_phone_idx" ON "players" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "press_results_tournament_idx" ON "press_results" USING btree ("tournament_id","generated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rubbers_match_code_idx" ON "rubbers" USING btree ("match_id","rubber_code");--> statement-breakpoint
CREATE INDEX "rubbers_match_order_idx" ON "rubbers" USING btree ("match_id","rubber_order");--> statement-breakpoint
CREATE UNIQUE INDEX "score_audit_client_mutation_idx" ON "score_audit_logs" USING btree ("client_mutation_id");--> statement-breakpoint
CREATE INDEX "score_audit_match_idx" ON "score_audit_logs" USING btree ("match_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "team_roster_players_unique_idx" ON "team_roster_players" USING btree ("team_roster_id","player_id");--> statement-breakpoint
CREATE INDEX "team_roster_players_player_idx" ON "team_roster_players" USING btree ("player_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_rosters_tournament_code_idx" ON "team_rosters" USING btree ("tournament_id","team_code");--> statement-breakpoint
CREATE INDEX "team_rosters_cat_seed_idx" ON "team_rosters" USING btree ("category_id","seed");--> statement-breakpoint
CREATE UNIQUE INDEX "tie_lineups_match_side_idx" ON "tie_lineups" USING btree ("match_id","side");--> statement-breakpoint
CREATE INDEX "tie_lineups_team_idx" ON "tie_lineups" USING btree ("team_roster_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tournaments_slug_idx" ON "tournaments" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "users_auth_subject_idx" ON "users" USING btree ("auth_subject") WHERE "users"."auth_subject" IS NOT NULL;