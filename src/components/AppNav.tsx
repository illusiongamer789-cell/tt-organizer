"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ClipboardList, LayoutDashboard, MonitorPlay, ShieldCheck, Smartphone } from "lucide-react";

const NAV_ITEMS = [
  { href: "/", label: "Control Desk", icon: LayoutDashboard },
  { href: "/register", label: "Registration", icon: ClipboardList },
  { href: "/umpire", label: "Umpire PWA", icon: Smartphone },
  { href: "/referee", label: "Referee Desk", icon: ShieldCheck },
  { href: "/courtboard", label: "TV Courtboard", icon: MonitorPlay },
];

export function AppNav({ online }: { online?: boolean }) {
  const pathname = usePathname();
  return (
    <nav className="no-print border-b border-blue-950 bg-[#0f2447] text-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-md bg-blue-600 text-sm font-black tracking-tight text-white shadow-sm">
            TT
          </div>
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-wide">TTAB / GSTTA — BDTTC 2026</div>
            <div className="text-[11px] text-blue-200">SAMA Indoor Sports Complex, Vadodara</div>
          </div>
        </Link>

        <div className="flex flex-wrap items-center gap-1.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "bg-white text-[#0f2447]"
                    : "text-blue-100 hover:bg-blue-900/70 hover:text-white"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </Link>
            );
          })}
          {online !== undefined && (
            <span
              className={`ml-2 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                online
                  ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                  : "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/40"
              }`}
            >
              {online ? "● LIVE" : "● OFFLINE"}
            </span>
          )}
        </div>
      </div>
    </nav>
  );
}
