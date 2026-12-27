import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

export type UserRole =
  | "DIRECTOR"
  | "CHIEF_REFEREE"
  | "UMPIRE"
  | "REGISTRATION_DESK"
  | "PUBLIC";

export interface AuthSession {
  userId: string;
  email: string;
  name: string;
  role: UserRole;
  assignedTable?: number;
  authenticated: boolean;
  verifiedBy: "SUPABASE_JWKS" | "SUPABASE_HS256" | "DEV_HEADER" | "ANONYMOUS";
}

export const VALID_ROLES: UserRole[] = [
  "DIRECTOR",
  "CHIEF_REFEREE",
  "UMPIRE",
  "REGISTRATION_DESK",
  "PUBLIC",
];

const ROLE_LEVEL: Record<UserRole, number> = {
  PUBLIC: 0,
  UMPIRE: 1,
  REGISTRATION_DESK: 2,
  CHIEF_REFEREE: 3,
  DIRECTOR: 4,
};

const DEFAULT_SUPABASE_URL = "https://nehqonmxxyllpywwyejl.supabase.co";

let cachedJwksUrl = "";
let cachedJwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function sanitizeSupabaseUrl(raw: string | undefined, fallback?: string): string | null {
  let value = (raw ?? "").trim().replace(/^(\\r|\\n)+|(\\r|\\n)+$/g, "").trim();
  while (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (!value) value = fallback ?? "";
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return value.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function getSupabaseJwks() {
  const supabaseUrl = sanitizeSupabaseUrl(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    DEFAULT_SUPABASE_URL,
  );
  if (!supabaseUrl) return null;
  const jwksUrl = `${supabaseUrl}/auth/v1/.well-known/jwks.json`;
  if (!cachedJwks || cachedJwksUrl !== jwksUrl) {
    try {
      cachedJwks = createRemoteJWKSet(new URL(jwksUrl));
      cachedJwksUrl = jwksUrl;
    } catch {
      return null;
    }
  }
  return cachedJwks;
}

function isDevHeaderAllowed(): boolean {
  // Strictly gated to non-production OR explicit local opt-in flag
  if (process.env.ALLOW_DEV_ROLE_HEADER === "true") return true;
  if (process.env.ALLOW_DEV_ROLE_HEADER === "false") return false;
  return process.env.NODE_ENV !== "production";
}

function extractRoleFromPayload(payload: JWTPayload): {
  role: UserRole;
  assignedTable?: number;
} {
  const appMeta = (payload.app_metadata ?? {}) as Record<string, unknown>;
  const rawRole = String(appMeta.role ?? payload.role ?? "PUBLIC").toUpperCase();
  const role: UserRole = VALID_ROLES.includes(rawRole as UserRole)
    ? (rawRole as UserRole)
    : "PUBLIC";
  const assignedTable = Number(appMeta.assigned_table);
  return {
    role,
    assignedTable:
      Number.isFinite(assignedTable) && assignedTable > 0 ? assignedTable : undefined,
  };
}

function extractBearerOrCookieToken(headers: Headers): string | null {
  const authHeader = headers.get("authorization") ?? "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookieHeader = headers.get("cookie") ?? "";
  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const [k, ...rest] = part.trim().split("=");
      if (k === "sb-access-token") {
        const val = decodeURIComponent(rest.join("=").trim());
        if (val) return val;
      }
    }
  }
  return null;
}

/**
 * Cryptographically verifies a Supabase JWT using:
 * 1. Remote JWKS (`<SUPABASE_URL>/auth/v1/.well-known/jwks.json`) for ES256/RS256 tokens.
 * 2. Symmetric `SUPABASE_JWT_SECRET` (HS256) fallback for legacy Supabase projects.
 * Rejects forged/expired/unverified tokens strictly (returns null).
 */
export async function verifySupabaseJwt(
  token: string,
  options?: { customSecret?: string },
): Promise<AuthSession | null> {
  const secret = options?.customSecret ?? process.env.SUPABASE_JWT_SECRET;
  const supabaseUrl = sanitizeSupabaseUrl(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    options?.customSecret ? undefined : DEFAULT_SUPABASE_URL,
  );
  const issuer = supabaseUrl ? `${supabaseUrl}/auth/v1` : undefined;

  let payload: JWTPayload | null = null;
  let verifiedBy: AuthSession["verifiedBy"] = "ANONYMOUS";

  // Try JWKS first when NEXT_PUBLIC_SUPABASE_URL is configured (and no explicit test secret forced)
  if (!options?.customSecret) {
    const jwks = getSupabaseJwks();
    if (jwks) {
      try {
        const res = await jwtVerify(token, jwks, {
          issuer,
          audience: "authenticated",
        });
        payload = res.payload;
        verifiedBy = "SUPABASE_JWKS";
      } catch {
        // Fall through to HS256 secret check if configured
      }
    }
  }

  // Fallback to HS256 secret verification (legacy Supabase projects or unit tests)
  if (!payload && secret) {
    try {
      const key = new TextEncoder().encode(secret);
      const res = await jwtVerify(token, key, {
        algorithms: ["HS256"],
        ...(issuer ? { issuer } : {}),
      });
      payload = res.payload;
      verifiedBy = "SUPABASE_HS256";
    } catch {
      return null;
    }
  }

  if (!payload || typeof payload.sub !== "string") {
    return null;
  }

  const { role, assignedTable } = extractRoleFromPayload(payload);
  const userMeta = (payload.user_metadata ?? {}) as Record<string, unknown>;
  return {
    userId: payload.sub,
    email: String(payload.email ?? ""),
    name: String(userMeta.name ?? payload.email ?? "User"),
    role,
    assignedTable,
    authenticated: true,
    verifiedBy,
  };
}

/**
 * Cryptographically verifies caller session from headers (used by proxy & route handlers).
 */
export async function verifySessionFromHeaders(headers: Headers): Promise<AuthSession> {
  const token = extractBearerOrCookieToken(headers);
  if (token) {
    const verified = await verifySupabaseJwt(token);
    if (verified) return verified;
    // Token was supplied but failed cryptographic verification -> remain unauthenticated!
    return {
      userId: "anonymous",
      email: "",
      name: "Invalid Token",
      role: "PUBLIC",
      authenticated: false,
      verifiedBy: "ANONYMOUS",
    };
  }

  if (isDevHeaderAllowed()) {
    const rawRole = (headers.get("x-tt-role") ?? "").trim().toUpperCase();
    if (VALID_ROLES.includes(rawRole as UserRole) && rawRole !== "PUBLIC") {
      const assigned = Number(headers.get("x-tt-table"));
      return {
        userId: headers.get("x-tt-user-id") ?? `dev-${rawRole.toLowerCase()}`,
        email: headers.get("x-tt-email") ?? `${rawRole.toLowerCase()}@local.tt`,
        name: headers.get("x-tt-name") ?? rawRole,
        role: rawRole as UserRole,
        assignedTable: Number.isFinite(assigned) && assigned > 0 ? assigned : undefined,
        authenticated: true,
        verifiedBy: "DEV_HEADER",
      };
    }
  }

  return {
    userId: "public",
    email: "",
    name: "Public Viewer",
    role: "PUBLIC",
    authenticated: false,
    verifiedBy: "ANONYMOUS",
  };
}

export function hasRole(session: AuthSession, allowed: UserRole[]): boolean {
  if (allowed.includes("PUBLIC")) return true;
  if (!session.authenticated) return false;
  return allowed.includes(session.role);
}

export function hasMinRole(session: AuthSession, minRole: UserRole): boolean {
  if (minRole === "PUBLIC") return true;
  if (!session.authenticated) return false;
  return ROLE_LEVEL[session.role] >= ROLE_LEVEL[minRole];
}

export async function requireAuthResponse(
  headers: Headers,
  allowedRoles: UserRole[],
): Promise<{ ok: true; session: AuthSession } | { ok: false; response: Response }> {
  const session = await verifySessionFromHeaders(headers);
  if (allowedRoles.includes("PUBLIC")) {
    return { ok: true, session };
  }
  if (!session.authenticated) {
    return {
      ok: false,
      response: Response.json(
        { error: "Authentication required (valid Supabase JWT missing or expired)." },
        { status: 401 },
      ),
    };
  }
  if (!allowedRoles.includes(session.role)) {
    return {
      ok: false,
      response: Response.json(
        {
          error: `Forbidden: role ${session.role} cannot perform this action. Required: ${allowedRoles.join(", ")}.`,
        },
        { status: 403 },
      ),
    };
  }
  return { ok: true, session };
}

export function getRequiredRolesForApi(method: string, pathname: string): UserRole[] {
  const m = method.toUpperCase();
  if (pathname.includes("/public/")) return ["PUBLIC"];
  if (m === "GET" && pathname.includes("/dashboard")) return ["PUBLIC"];
  if (m === "GET" && pathname.includes("/stream")) return ["PUBLIC"];
  if (m === "GET" && pathname.includes("/matches")) return ["PUBLIC"];
  if (m === "GET" && pathname.includes("/press-results/latest")) return ["PUBLIC"];
  if (m === "GET" && pathname.includes("/exports/press-pdf")) return ["PUBLIC"];
  if (m === "GET" && pathname.includes("/exports/")) {
    return ["DIRECTOR", "CHIEF_REFEREE", "REGISTRATION_DESK"];
  }
  if (m === "GET" && pathname.includes("/imports/template")) return ["PUBLIC"];
  if (pathname.includes("/imports/")) {
    return ["DIRECTOR", "CHIEF_REFEREE", "REGISTRATION_DESK"];
  }
  if (pathname.includes("/groups/generate") || pathname.includes("/draws/")) {
    return ["DIRECTOR", "CHIEF_REFEREE"];
  }
  if (pathname.includes("/lineup/sub")) {
    return ["DIRECTOR", "CHIEF_REFEREE"];
  }
  if (pathname.includes("/lineup")) {
    return ["DIRECTOR", "CHIEF_REFEREE", "UMPIRE", "REGISTRATION_DESK"];
  }
  if (pathname.includes("/bulk-score")) {
    return ["DIRECTOR", "CHIEF_REFEREE"];
  }
  if (pathname.includes("/score") || pathname.includes("/status")) {
    return ["DIRECTOR", "CHIEF_REFEREE", "UMPIRE"];
  }
  if (pathname.includes("/press-results/generate")) {
    return ["DIRECTOR", "CHIEF_REFEREE"];
  }
  if (m === "POST" && /^\/api\/v1\/tournaments\/?$/.test(pathname)) {
    return ["DIRECTOR"];
  }
  return m === "GET" ? ["PUBLIC"] : ["DIRECTOR", "CHIEF_REFEREE"];
}
