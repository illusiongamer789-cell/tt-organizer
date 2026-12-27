ALTER TABLE "tournaments"
  ADD COLUMN IF NOT EXISTS "level" text NOT NULL DEFAULT 'DISTRICT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tournaments_level_chk'
  ) THEN
    ALTER TABLE "tournaments"
      ADD CONSTRAINT "tournaments_level_chk"
      CHECK ("level" IN ('DISTRICT', 'STATE', 'NATIONAL', 'OPEN'));
  END IF;
END $$;
