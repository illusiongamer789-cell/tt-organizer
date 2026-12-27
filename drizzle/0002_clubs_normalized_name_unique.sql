-- Idempotent migration ensuring unique indexes required by ON CONFLICT upserts
-- Safe to run repeatedly in Supabase SQL Editor.

-- 1. Deduplicate clubs by normalized_name only if duplicates exist (keeps earliest row)
WITH ranked AS (
  SELECT id,
         normalized_name,
         row_number() OVER (PARTITION BY normalized_name ORDER BY created_at ASC, id ASC) AS rn,
         first_value(id) OVER (PARTITION BY normalized_name ORDER BY created_at ASC, id ASC) AS keep_id
  FROM public.clubs
)
UPDATE public.entries e
SET club_id = r.keep_id
FROM ranked r
WHERE e.club_id = r.id AND r.rn > 1;

DELETE FROM public.clubs c
USING (
  SELECT id, row_number() OVER (PARTITION BY normalized_name ORDER BY created_at ASC, id ASC) AS rn
  FROM public.clubs
) r
WHERE c.id = r.id AND r.rn > 1;

-- 2. Ensure unique index on clubs.normalized_name (required for ON CONFLICT (normalized_name))
CREATE UNIQUE INDEX IF NOT EXISTS clubs_normalized_name_idx
  ON public.clubs USING btree (normalized_name);

-- 3. Ensure unique index on club_aliases.alias_normalized
CREATE UNIQUE INDEX IF NOT EXISTS club_aliases_normalized_idx
  ON public.club_aliases USING btree (alias_normalized);

-- 4. Ensure unique index on entries (tournament_id, entry_code)
CREATE UNIQUE INDEX IF NOT EXISTS entries_tournament_code_idx
  ON public.entries USING btree (tournament_id, entry_code);
