"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { UserRole } from "@/lib/auth";
import {
  extractRoleFromSupabaseUser,
  getFreshStaffAuthHeaders,
  getSupabaseBrowserClient,
  syncAccessTokenCookie,
} from "@/lib/supabase-client";
import type { TournamentSummary } from "@/lib/tournament-types";

export interface TournamentListItem extends TournamentSummary {
  entriesCount?: number;
  matchesCount?: number;
}

export interface HeaderAuthUser {
  userId: string;
  email: string;
  role: UserRole;
  accessToken: string;
}

interface TournamentContextValue {
  tournaments: TournamentListItem[];
  activeSlug: string;
  activeTournament: TournamentListItem | null;
  loading: boolean;
  error: string;
  selectTournament: (slug: string) => void;
  refreshTournaments: (preferredSlug?: string) => Promise<void>;
  withTournamentQuery: (href: string, slugOverride?: string) => string;
  authUser: HeaderAuthUser | null;
  authLoading: boolean;
  getAuthHeaders: (opts?: { forceRefresh?: boolean }) => Promise<Record<string, string>>;
  signOut: () => Promise<void>;
  openSignIn: () => void;
  signInOpen: boolean;
  closeSignIn: () => void;
  newTournamentOpen: boolean;
  openNewTournament: () => void;
  closeNewTournament: () => void;
}

const TournamentContext = createContext<TournamentContextValue | null>(null);

export function TournamentProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlSlug = searchParams.get("t")?.trim() || "";

  const [tournaments, setTournaments] = useState<TournamentListItem[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string>(urlSlug || "bdttc-2026");
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>("");

  const [authUser, setAuthUser] = useState<HeaderAuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [signInOpen, setSignInOpen] = useState<boolean>(false);
  const [newTournamentOpen, setNewTournamentOpen] = useState<boolean>(false);

  const pickDefaultSlug = useCallback(
    (list: TournamentListItem[], preferred?: string): string => {
      if (preferred && list.some((t) => t.slug === preferred)) return preferred;
      if (urlSlug && list.some((t) => t.slug === urlSlug)) return urlSlug;
      // Prefer the most recent tournament that has active entries or matches
      const populated = list.find(
        (t) => (t.entriesCount ?? 0) > 0 || (t.matchesCount ?? 0) > 0,
      );
      if (populated) return populated.slug;
      return list[0]?.slug ?? preferred ?? urlSlug ?? "bdttc-2026";
    },
    [urlSlug],
  );

  const refreshTournaments = useCallback(
    async (preferredSlug?: string) => {
      try {
        const cached = localStorage.getItem("tt-tournaments-cache");
        if (cached) {
          const parsed = JSON.parse(cached) as TournamentListItem[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setTournaments((prev) => (prev.length > 0 ? prev : parsed));
            setLoading(false);
          }
        }
      } catch {
        // Ignore storage errors
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await fetch("/api/v1/tournaments", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          setError(body.error ?? `Failed to load tournaments (HTTP ${res.status}).`);
          return;
        }
        const data = (await res.json()) as { tournaments?: TournamentListItem[] };
        const list = Array.isArray(data.tournaments) ? data.tournaments : [];
        setTournaments(list);
        setError("");
        try {
          localStorage.setItem("tt-tournaments-cache", JSON.stringify(list));
        } catch {
          // Ignore quota errors
        }
        const nextSlug = pickDefaultSlug(list, preferredSlug);
        setSelectedSlug(nextSlug);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") {
          setError("Timed out loading tournaments.");
        } else {
          setError(err instanceof Error ? err.message : "Unable to load tournaments.");
        }
      } finally {
        clearTimeout(timer);
        setLoading(false);
      }
    },
    [pickDefaultSlug],
  );

  useEffect(() => {
    void refreshTournaments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep selectedSlug synced when URL ?t= changes directly
  useEffect(() => {
    if (urlSlug && urlSlug !== selectedSlug) {
      setSelectedSlug(urlSlug);
    }
  }, [urlSlug, selectedSlug]);

  // Shared Supabase session listener across all pages (single source of truth)
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setAuthLoading(false);
      return;
    }

    let settled = false;
    const safetyTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        setAuthLoading(false);
      }
    }, 6_000);

    const applySession = (
      session: {
        access_token: string;
        expires_at?: number;
        user: { id: string; email?: string; app_metadata?: Record<string, unknown> };
      } | null,
    ) => {
      settled = true;
      clearTimeout(safetyTimer);
      if (!session) {
        syncAccessTokenCookie(null);
        setAuthUser(null);
        setAuthLoading(false);
        return;
      }
      syncAccessTokenCookie(session.access_token, session.expires_at);
      setAuthUser({
        userId: session.user.id,
        email: session.user.email ?? "",
        role: extractRoleFromSupabaseUser(session.user),
        accessToken: session.access_token,
      });
      setAuthLoading(false);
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
      .catch(() => {
        syncAccessTokenCookie(null);
        applySession(null);
      });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      applySession(session);
    });
    return () => {
      clearTimeout(safetyTimer);
      listener.subscription.unsubscribe();
    };
  }, []);

  const selectTournament = useCallback(
    (slug: string) => {
      if (!slug) return;
      setSelectedSlug(slug);
      const params = new URLSearchParams(searchParams.toString());
      params.set("t", slug);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const withTournamentQuery = useCallback(
    (href: string, slugOverride?: string) => {
      const slug = slugOverride ?? selectedSlug;
      if (!slug) return href;
      const sep = href.includes("?") ? "&" : "?";
      return `${href}${sep}t=${encodeURIComponent(slug)}`;
    },
    [selectedSlug],
  );

  const signOut = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      try {
        await supabase.auth.signOut();
      } catch {
        // Clear local state regardless
      }
    }
    syncAccessTokenCookie(null);
    setAuthUser(null);
  }, []);

  const getAuthHeaders = useCallback(
    (opts?: { forceRefresh?: boolean }) =>
      getFreshStaffAuthHeaders({
        forceRefresh: opts?.forceRefresh,
      }),
    [],
  );

  const activeTournament = useMemo(
    () => tournaments.find((t) => t.slug === selectedSlug) ?? null,
    [tournaments, selectedSlug],
  );

  const value = useMemo<TournamentContextValue>(
    () => ({
      tournaments,
      activeSlug: selectedSlug,
      activeTournament,
      loading,
      error,
      selectTournament,
      refreshTournaments,
      withTournamentQuery,
      authUser,
      authLoading,
      getAuthHeaders,
      signOut,
      openSignIn: () => setSignInOpen(true),
      signInOpen,
      closeSignIn: () => setSignInOpen(false),
      newTournamentOpen,
      openNewTournament: () => setNewTournamentOpen(true),
      closeNewTournament: () => setNewTournamentOpen(false),
    }),
    [
      tournaments,
      selectedSlug,
      activeTournament,
      loading,
      error,
      selectTournament,
      refreshTournaments,
      withTournamentQuery,
      authUser,
      authLoading,
      getAuthHeaders,
      signOut,
      signInOpen,
      newTournamentOpen,
    ],
  );

  return (
    <TournamentContext.Provider value={value}>
      {children}
    </TournamentContext.Provider>
  );
}

export function useTournament() {
  const ctx = useContext(TournamentContext);
  if (!ctx) {
    throw new Error("useTournament must be used within TournamentProvider");
  }
  return ctx;
}
