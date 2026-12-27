"use client";

import React, { useEffect, useState } from "react";
import { ShieldCheck, LogOut, Mail, Lock } from "lucide-react";
import type { UserRole } from "@/lib/auth";
import {
  buildStaffAuthHeaders,
  extractRoleFromSupabaseUser,
  getFreshStaffAuthHeaders,
  getSupabaseBrowserClient,
  getSupabaseConfigError,
  isLocalDevHeaderModeEnabled,
  isSupabaseClientConfigured,
  syncAccessTokenCookie,
} from "@/lib/supabase-client";

export interface ActiveStaffAuth {
  accessToken: string | null;
  role: UserRole;
  email: string;
  userId: string;
  isDevBypass: boolean;
  headers: Record<string, string>;
  getAuthHeaders: (opts?: { forceRefresh?: boolean }) => Promise<Record<string, string>>;
}

interface StaffAuthGateProps {
  title: string;
  allowedRoles: UserRole[];
  defaultDevRole: UserRole;
  children: (auth: ActiveStaffAuth) => React.ReactNode;
}

export function StaffAuthGate({
  title,
  allowedRoles,
  defaultDevRole,
  children,
}: StaffAuthGateProps) {
  const configured = isSupabaseClientConfigured();
  const configError = getSupabaseConfigError();
  const allowDev = isLocalDevHeaderModeEnabled();

  const [checking, setChecking] = useState(configured);
  const [auth, setAuth] = useState<ActiveStaffAuth | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"PASSWORD" | "MAGIC_LINK">("PASSWORD");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setChecking(false);
      return;
    }

    const applySession = (
      session: {
        access_token: string;
        expires_at?: number;
        user: { id: string; email?: string; app_metadata?: Record<string, unknown> };
      } | null,
    ) => {
      if (!session) {
        syncAccessTokenCookie(null);
        setAuth(null);
        setChecking(false);
        return;
      }
      syncAccessTokenCookie(session.access_token, session.expires_at);
      const role = extractRoleFromSupabaseUser(session.user);
      setAuth({
        accessToken: session.access_token,
        role,
        email: session.user.email ?? "",
        userId: session.user.id,
        isDevBypass: false,
        headers: buildStaffAuthHeaders({ accessToken: session.access_token }),
        getAuthHeaders: (opts) =>
          getFreshStaffAuthHeaders({
            forceRefresh: opts?.forceRefresh,
          }),
      });
      setChecking(false);
    };

    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        let session = data.session;
        if (session) {
          const expiresAtMs = session.expires_at ? session.expires_at * 1000 : 0;
          if (!expiresAtMs || expiresAtMs - Date.now() < 60_000) {
            const { data: refreshed, error: refreshErr } =
              await supabase.auth.refreshSession();
            if (!refreshErr && refreshed.session) {
              session = refreshed.session;
            }
          }
        }
        applySession(session);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to check Supabase session.");
        syncAccessTokenCookie(null);
        setAuth(null);
        setChecking(false);
      });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      applySession(session);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setMsg("");
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError(configError ?? "Supabase Auth environment variables are not configured.");
      return;
    }
    setSubmitting(true);
    try {
      if (mode === "PASSWORD") {
        const { error: signErr } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signErr) setError(signErr.message);
      } else {
        const { error: otpErr } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: window.location.href },
        });
        if (otpErr) setError(otpErr.message);
        else setMsg("Magic sign-in link sent. Check your inbox.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in request failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      try {
        await supabase.auth.signOut();
      } catch {
        // Clear local state even if remote sign-out fails
      }
    }
    syncAccessTokenCookie(null);
    setAuth(null);
  };

  const activateLocalDevSession = () => {
    if (!allowDev) return;
    const devHeaders = buildStaffAuthHeaders({
      devRole: defaultDevRole,
      devUserId: `dev-${defaultDevRole.toLowerCase()}`,
    });
    setAuth({
      accessToken: null,
      role: defaultDevRole,
      email: `${defaultDevRole.toLowerCase()}@local.dev`,
      userId: `dev-${defaultDevRole.toLowerCase()}`,
      isDevBypass: true,
      headers: devHeaders,
      getAuthHeaders: async () => devHeaders,
    });
  };

  if (checking) {
    return (
      <div className="mx-auto max-w-md p-8 text-center text-sm text-slate-600">
        Verifying Supabase staff session...
      </div>
    );
  }

  if (auth && !allowedRoles.includes(auth.role)) {
    return (
      <div className="mx-auto my-10 max-w-md rounded-xl border border-red-200 bg-white p-6 text-center shadow-sm">
        <ShieldCheck className="mx-auto h-8 w-8 text-red-600" />
        <h2 className="mt-2 text-base font-bold text-slate-900">Insufficient Role</h2>
        <p className="mt-1 text-xs text-slate-600">
          Signed in as <strong>{auth.email}</strong> with role <code>{auth.role}</code>.
          This screen requires: <code>{allowedRoles.join(", ")}</code>.
        </p>
        <button
          type="button"
          onClick={handleSignOut}
          className="mt-4 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white"
        >
          Sign Out
        </button>
      </div>
    );
  }

  if (!auth) {
    return (
      <div className="mx-auto my-12 max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
            <Lock className="h-4.5 w-4.5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-slate-900">{title}</h1>
            <p className="text-xs text-slate-500">
              Authorized tournament staff only ({allowedRoles.join(" / ")})
            </p>
          </div>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {error}
          </div>
        )}
        {msg && (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
            {msg}
          </div>
        )}

        {configured ? (
          <form onSubmit={handleSignIn} className="mt-5 space-y-3.5">
            <div className="flex gap-1 rounded-xl bg-slate-100 p-1 text-xs">
              <button
                type="button"
                onClick={() => setMode("PASSWORD")}
                className={`flex-1 rounded-lg py-1.5 font-semibold transition ${mode === "PASSWORD" ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"}`}
              >
                Password
              </button>
              <button
                type="button"
                onClick={() => setMode("MAGIC_LINK")}
                className={`flex-1 rounded-lg py-1.5 font-semibold transition ${mode === "MAGIC_LINK" ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"}`}
              >
                Magic Link
              </button>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Staff Email
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="referee@association.org"
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </label>
            {mode === "PASSWORD" && (
              <label className="block text-xs font-medium text-slate-700">
                Password
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </label>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
            >
              {mode === "MAGIC_LINK" && <Mail className="h-3.5 w-3.5" />}
              {submitting
                ? "Signing in..."
                : mode === "PASSWORD"
                  ? "Sign In"
                  : "Send Magic Sign-In Link"}
            </button>
          </form>
        ) : (
          <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <strong>Supabase Auth not configured.</strong> Set{" "}
            <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
            <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> in your environment (e.g.{" "}
            <code>.env.local</code> or Vercel Environment Variables).
            {configError && (
              <p className="mt-1.5 font-mono text-[11px] text-amber-800">{configError}</p>
            )}
          </div>
        )}

        {allowDev && (
          <div className="mt-4 border-t border-slate-200 pt-3">
            <button
              type="button"
              onClick={activateLocalDevSession}
              className="w-full rounded-md border border-dashed border-slate-400 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Continue with Local Dev Header ({defaultDevRole} — non-prod only)
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="no-print border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-1.5 text-[11px]">
          <div className="flex items-center gap-2 text-slate-600">
            <span className="rounded bg-blue-100 px-2 py-0.5 font-semibold text-blue-900">
              {auth.role}
            </span>
            <span>{auth.email}</span>
            {auth.isDevBypass && (
              <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                LOCAL DEV HEADER
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="flex items-center gap-1 rounded px-2 py-0.5 text-slate-600 hover:bg-slate-100"
          >
            <LogOut className="h-3 w-3" /> Sign Out
          </button>
        </div>
      </div>
      {children(auth)}
    </div>
  );
}
