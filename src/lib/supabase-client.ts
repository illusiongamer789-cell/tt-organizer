import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { UserRole } from "@/lib/auth";

const DEFAULT_SUPABASE_URL = "https://nehqonmxxyllpywwyejl.supabase.co";
const DEFAULT_SUPABASE_ANON_KEY = "sb_publishable_HlyVD4BwuADiErHuKXnomQ_eeG-aADN";

let browserClient: SupabaseClient | null = null;
let browserClientKey = "";

function sanitizeEnvValue(raw: string | undefined): string {
  if (!raw) return "";
  let value = raw.trim().replace(/^(\\r|\\n)+|(\\r|\\n)+$/g, "").trim();
  while (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

export function getSupabaseConfig(): {
  url: string;
  anonKey: string;
} | null {
  return parseSupabaseConfig().config;
}

function parseSupabaseConfig(): {
  config: { url: string; anonKey: string } | null;
  error: string | null;
} {
  // Keep static process.env.NEXT_PUBLIC_* references so Next.js inlines them at build time
  const rawUrl =
    sanitizeEnvValue(process.env.NEXT_PUBLIC_SUPABASE_URL) || DEFAULT_SUPABASE_URL;
  const anonKey =
    sanitizeEnvValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) ||
    DEFAULT_SUPABASE_ANON_KEY;

  if (!rawUrl || !anonKey) {
    const missing: string[] = [];
    if (!rawUrl) missing.push("NEXT_PUBLIC_SUPABASE_URL");
    if (!anonKey) missing.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    return {
      config: null,
      error: `Missing ${missing.join(" and ")}.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      config: null,
      error: "NEXT_PUBLIC_SUPABASE_URL is not a valid HTTP/HTTPS URL (check for stray quotes, spaces, or missing https://).",
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      config: null,
      error: `NEXT_PUBLIC_SUPABASE_URL must use http: or https: (got ${parsed.protocol}).`,
    };
  }

  return {
    config: {
      url: rawUrl.replace(/\/+$/, ""),
      anonKey,
    },
    error: null,
  };
}

export function getSupabaseConfigError(): string | null {
  return parseSupabaseConfig().error;
}

export function isSupabaseClientConfigured(): boolean {
  return parseSupabaseConfig().config !== null;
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
  const config = parseSupabaseConfig().config;
  if (!config) return null;
  const cacheKey = `${config.url}::${config.anonKey}`;
  if (!browserClient || browserClientKey !== cacheKey) {
    try {
      browserClient = createClient(config.url, config.anonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      });
      browserClientKey = cacheKey;
    } catch {
      browserClient = null;
      browserClientKey = "";
      return null;
    }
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
