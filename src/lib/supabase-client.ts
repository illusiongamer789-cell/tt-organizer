import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { UserRole } from "@/lib/auth";

let browserClient: SupabaseClient | null = null;

export function isSupabaseClientConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
}

/**
 * Returns true ONLY in local dev or when explicitly opted in via
 * NEXT_PUBLIC_ALLOW_DEV_ROLE_HEADER=true. Never enabled by default in production.
 */
export function isLocalDevHeaderModeEnabled(): boolean {
  if (process.env.NEXT_PUBLIC_ALLOW_DEV_ROLE_HEADER === "true") return true;
  if (process.env.NEXT_PUBLIC_ALLOW_DEV_ROLE_HEADER === "false") return false;
  return process.env.NODE_ENV !== "production";
}

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (!isSupabaseClientConfigured()) return null;
  if (!browserClient) {
    browserClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      },
    );
  }
  return browserClient;
}

export function extractRoleFromSupabaseUser(
  user: { app_metadata?: Record<string, unknown>; role?: string } | null | undefined,
): UserRole {
  if (!user) return "PUBLIC";
  const raw = String(user.app_metadata?.role ?? user.role ?? "PUBLIC").toUpperCase();
  const valid: UserRole[] = [
    "DIRECTOR",
    "CHIEF_REFEREE",
    "UMPIRE",
    "REGISTRATION_DESK",
    "PUBLIC",
  ];
  return valid.includes(raw as UserRole) ? (raw as UserRole) : "PUBLIC";
}

/**
 * Builds Authorization headers for API calls:
 * - Always prefers Supabase Bearer JWT when an authenticated session token exists.
 * - Falls back to `x-tt-role` ONLY when local dev header mode is explicitly enabled.
 * - Returns empty headers in production when unauthenticated (server enforces 401).
 */
export function buildStaffAuthHeaders(options: {
  accessToken?: string | null;
  devRole?: UserRole;
  devUserId?: string;
}): Record<string, string> {
  if (options.accessToken) {
    return {
      Authorization: `Bearer ${options.accessToken}`,
    };
  }
  if (
    isLocalDevHeaderModeEnabled() &&
    options.devRole &&
    options.devRole !== "PUBLIC"
  ) {
    return {
      "x-tt-role": options.devRole,
      "x-tt-user-id": options.devUserId ?? `dev-${options.devRole.toLowerCase()}`,
    };
  }
  return {};
}
