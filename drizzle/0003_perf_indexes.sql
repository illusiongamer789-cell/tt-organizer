-- Lightweight performance indexes for read-heavy dashboard, matches, and categories routes.
-- Safe to run repeatedly in Supabase SQL Editor.

CREATE INDEX IF NOT EXISTS entries_tournament_status_idx
  ON public.entries USING btree (tournament_id, entry_status);

CREATE INDEX IF NOT EXISTS entries_tournament_cat_idx
  ON public.entries USING btree (tournament_id, category_id);

CREATE INDEX IF NOT EXISTS matches_tournament_status_idx
  ON public.matches USING btree (tournament_id, status);

CREATE INDEX IF NOT EXISTS matches_tournament_cat_idx
  ON public.matches USING btree (tournament_id, category_id);

CREATE INDEX IF NOT EXISTS team_rosters_tournament_cat_idx
  ON public.team_rosters USING btree (tournament_id, category_id);

CREATE INDEX IF NOT EXISTS payment_tx_tournament_status_idx
  ON public.payment_transactions USING btree (tournament_id, verification_status);
