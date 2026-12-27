"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChevronDown,
  ClipboardList,
  LayoutDashboard,
  LogIn,
  LogOut,
  MonitorPlay,
  Plus,
  ShieldCheck,
  Smartphone,
  Trophy,
} from "lucide-react";
import { useTournament } from "@/components/TournamentContext";
import { SignInModal } from "@/components/SignInModal";
import { NewTournamentModal } from "@/components/NewTournamentModal";
import { TOURNAMENT_LEVEL_LABELS } from "@/lib/tournament-types";

const NAV_ITEMS = [
  { href: "/", label: "Control Desk", icon: LayoutDashboard },
  { href: "/register", label: "Registration", icon: ClipboardList },
  { href: "/umpire", label: "Umpire PWA", icon: Smartphone },
  { href: "/referee", label: "Referee Desk", icon: ShieldCheck },
  { href: "/courtboard", label: "TV Courtboard", icon: MonitorPlay },
];

export function AppNav({ online }: { online?: boolean }) {
  const pathname = usePathname();
  const {
    tournaments,
    activeSlug,
    activeTournament,
    loading,
    selectTournament,
    withTournamentQuery,
    authUser,
    authLoading,
    signOut,
    openSignIn,
    signInOpen,
    closeSignIn,
    newTournamentOpen,
    openNewTournament,
    closeNewTournament,
  } = useTournament();

  const isDirector = authUser?.role === "DIRECTOR";

  return (
    <>
      <nav className="no-print sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Brand + Tournament Switcher */}
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Link
                href={withTournamentQuery("/")}
                className="flex shrink-0 items-center gap-2.5"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
                  <Trophy className="h-4.5 w-4.5" />
                </div>
                <div className="hidden leading-tight sm:block">
                  <div className="text-xs font-extrabold tracking-tight text-slate-900">
                    TT Organizer
                  </div>
                  <div className="text-[10px] font-medium text-slate-500">
                    Tournament Platform
                  </div>
                </div>
              </Link>

              <div className="hidden h-6 w-px bg-slate-200 sm:block" />

              {/* Tournament Switcher Dropdown */}
              <div className="flex min-w-0 items-center gap-1.5">
                <div className="relative min-w-0">
                  <select
                    aria-label="Select Tournament"
                    value={activeSlug}
                    onChange={(e) => selectTournament(e.target.value)}
                    disabled={loading && tournaments.length === 0}
                    className="max-w-[200px] appearance-none truncate rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-3 pr-8 text-xs font-semibold text-slate-900 outline-none transition hover:border-slate-300 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 sm:max-w-[260px]"
                  >
                    {tournaments.length === 0 && (
                      <option value={activeSlug}>
                        {loading ? "Loading tournaments..." : activeSlug}
                      </option>
                    )}
                    {tournaments.map((t) => (
                      <option key={t.slug} value={t.slug}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                </div>

                {activeTournament && (
                  <span className="hidden rounded-lg bg-indigo-50 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-indigo-700 ring-1 ring-indigo-600/15 md:inline-flex">
                    {TOURNAMENT_LEVEL_LABELS[activeTournament.level]}
                  </span>
                )}

                {isDirector && (
                  <button
                    type="button"
                    onClick={openNewTournament}
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-indigo-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-xs transition hover:bg-indigo-700"
                    title="Create new tournament"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">New Tournament</span>
                  </button>
                )}
              </div>
            </div>

            {/* Right: Live status + Auth Controls */}
            <div className="flex shrink-0 items-center gap-2">
              {online !== undefined && (
                <span
                  className={`hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold sm:inline-flex ${
                    online
                      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20"
                      : "bg-amber-50 text-amber-700 ring-1 ring-amber-600/20"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      online ? "bg-emerald-500" : "bg-amber-500"
                    }`}
                  />
                  {online ? "Live" : "Offline"}
                </span>
              )}

              {authLoading ? (
                <span className="rounded-xl bg-slate-100 px-3 py-1.5 text-[11px] text-slate-400">
                  ...
                </span>
              ) : authUser ? (
                <div className="flex items-center gap-1.5">
                  <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px]">
                    <span className="rounded-md bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">
                      {authUser.role}
                    </span>
                    <span className="hidden max-w-[150px] truncate font-medium text-slate-700 lg:inline">
                      {authUser.email}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void signOut()}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50 hover:text-slate-900"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Sign Out</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={openSignIn}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white shadow-xs transition hover:bg-slate-800"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>Sign In</span>
                </button>
              )}
            </div>
          </div>

          {/* Secondary Nav Strip — scrollable on mobile */}
          <div className="mt-2.5 flex items-center gap-1 overflow-x-auto pb-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={withTournamentQuery(item.href)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                    active
                      ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-600/15"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </nav>

      <SignInModal open={signInOpen} onClose={closeSignIn} />
      <NewTournamentModal open={newTournamentOpen} onClose={closeNewTournament} />
    </>
  );
}
