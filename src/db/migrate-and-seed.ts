import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./index";
import { ensureTournamentInDb } from "./repository";

/**
 * Applies `drizzle/0000_clear_la_nuit.sql` and seeds the default BDTTC-2026
 * tournament + full TTAB/GSTTA category catalog idempotently.
 * Usage: DATABASE_URL=postgresql://... npx tsx src/db/migrate-and-seed.ts
 */
async function main() {
  const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error("Error: Set DATABASE_URL or DIRECT_URL before running migrate-and-seed.");
    process.exit(1);
  }
  const db = createDb(url);
  console.log("Applying Drizzle migrations from ./drizzle ...");
  await migrate(db, { migrationsFolder: "./drizzle" });
  const tournament = await ensureTournamentInDb(db, "bdttc-2026");
  console.log(`Seeded tournament "${tournament.name}" (id=${tournament.id}).`);
  process.exit(0);
}

main().catch((err) => {
  console.error("Migration/seed failed:", err);
  process.exit(1);
});
