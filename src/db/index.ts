import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Database = ReturnType<typeof createDb>;

export function createDb(connectionString?: string) {
  const url = connectionString ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not configured.");
  }
  // Prepare: false is required for Supabase PgBouncer transaction pooler (port 6543)
  const client = postgres(url, { prepare: false });
  return drizzle(client, { schema });
}

export * from "./schema";
