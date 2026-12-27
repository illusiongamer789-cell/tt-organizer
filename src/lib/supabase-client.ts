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

const ACCESS_TOKEN_COOKIE = "sb-access-token";
const TOKEN_REFRESH_SKEW_MS = 60_000;

/**
 * Mirrors the active Supabase access token into a same-origin cookie so
 * server route handlers and direct browser downloads can verify it as a fallback
 * when Authorization headers are unavailable. Always cleared on sign-out.
 */
export function syncAccessTokenCookie(
  accessToken: string | null | undefined,
  expiresAtSec?: number | null,
): void {
  if (typeof document === "undefined") return;
  const secure =
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? "; Secure"
      : "";
  if (!accessToken) {
    document.cookie = `${ACCESS_TOKEN_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
    return;
  }
  if (accessToken.length > 3800) {
    // Exceeds safe cookie size; rely on Authorization: Bearer headers.
    return;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const maxAge =
    typeof expiresAtSec === "number" && Number.isFinite(expiresAtSec)
      ? Math.max(60, Math.floor(expiresAtSec - nowSec))
      : 3600;
  document.cookie = `${ACCESS_TOKEN_COOKIE}=${encodeURIComponent(accessToken)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}

let inFlightTokenPromise: Promise<string | null> | null = null;
let inFlightTokenForce = false;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Auth check timed out")), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Returns a valid Supabase access token from the active browser session,
 * deduplicating concurrent calls, refreshing if expiring within 60s, and
 * bounding waits so Navigator Locks / stalled auth calls never hang UI fetches.
 */
export async function getFreshStaffAccessToken(options?: {
  forceRefresh?: boolean;
}): Promise<string | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;

  const force = options?.forceRefresh === true;
  if (inFlightTokenPromise && (!force || inFlightTokenForce)) {
    return inFlightTokenPromise;
  }

  inFlightTokenForce = force;
  const task = (async (): Promise<string | null> => {
    try {
      const { data, error } = await withTimeout(supabase.auth.getSession(), 6000);
      if (error) return null;
      let session = data.session;
      if (!session) {
        syncAccessTokenCookie(null);
        return null;
      }

      const expiresAtMs = session.expires_at ? session.expires_at * 1000 : 0;
      const needsRefresh =
        force || !expiresAtMs || expiresAtMs - Date.now() < TOKEN_REFRESH_SKEW_MS;

      if (needsRefresh) {
        const { data: refreshed, error: refreshErr } = await withTimeout(
          supabase.auth.refreshSession(),
          6000,
        );
        if (!refreshErr && refreshed.session) {
          session = refreshed.session;
        } else if (force) {
          syncAccessTokenCookie(null);
          return null;
        }
      }

      syncAccessTokenCookie(session.access_token, session.expires_at);
      return session.access_token;
    } catch {
      return null;
    } finally {
      inFlightTokenPromise = null;
      inFlightTokenForce = false;
    }
  })();

  inFlightTokenPromise = task;
  return task;
}

/**
 * Async header builder shared across Control Desk, Umpire PWA, Referee Desk,
 * and offline sync queue. Always attempts to attach a fresh Supabase Bearer JWT.
 */
export async function getFreshStaffAuthHeaders(options: {
  devRole?: UserRole;
  devUserId?: string;
  forceRefresh?: boolean;
} = {}): Promise<Record<string, string>> {
  const accessToken = await getFreshStaffAccessToken({
    forceRefresh: options.forceRefresh,
  });
  return buildStaffAuthHeaders({
    accessToken,
    devRole: options.devRole,
    devUserId: options.devUserId,
  });
}

function mergeRequestHeaders(
  base: HeadersInit | undefined,
  authHeaders: Record<string, string>,
): Headers {
  const merged = new Headers(base);
  for (const [k, v] of Object.entries(authHeaders)) {
    merged.set(k, v);
  }
  return merged;
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs?: number,
): Promise<Response> {
  if (!timeoutMs || timeoutMs <= 0 || init.signal) {
    return fetchFn(input, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Browser fetch wrapper that attaches a fresh Supabase Bearer JWT and retries
 * once after forcing a token refresh if the API responds with 401.
 * Leaves FormData Content-Type untouched so multipart boundaries stay intact.
 */
export async function staffFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: {
    devRole?: UserRole;
    devUserId?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    getHeaders?: (opts?: { forceRefresh?: boolean }) => Promise<Record<string, string>>;
  } = {},
): Promise<Response> {
  const fetchFn = options.fetchImpl ?? fetch;
  const method = (init.method ?? "GET").toUpperCase();
  const effectiveTimeout = options.timeoutMs ?? (method === "GET" ? 15_000 : undefined);
  const resolveHeaders =
    options.getHeaders ??
    ((opts?: { forceRefresh?: boolean }) =>
      getFreshStaffAuthHeaders({
        devRole: options.devRole,
        devUserId: options.devUserId,
        forceRefresh: opts?.forceRefresh,
      }));

  const initialAuth = await resolveHeaders({ forceRefresh: false });
  const initialHeaders = mergeRequestHeaders(init.headers, initialAuth);
  const res = await fetchWithTimeout(
    fetchFn,
    input,
    { ...init, headers: initialHeaders },
    effectiveTimeout,
  );

  if (res.status !== 401) {
    return res;
  }

  const refreshedAuth = await resolveHeaders({ forceRefresh: true });
  const prevAuth = initialAuth.Authorization ?? "";
  const nextAuth = refreshedAuth.Authorization ?? "";
  if (!nextAuth || nextAuth === prevAuth) {
    return res;
  }

  const retryHeaders = mergeRequestHeaders(init.headers, refreshedAuth);
  return fetchWithTimeout(
    fetchFn,
    input,
    { ...init, headers: retryHeaders },
    effectiveTimeout,
  );
}
