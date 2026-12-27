import React, { Suspense } from "react";
import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { ToastProvider } from "@/components/ToastContext";
import { TournamentProvider } from "@/components/TournamentContext";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  title: "TT Organizer — Multi-Tournament Table Tennis Platform",
  description:
    "Modern table tennis tournament management for District, State, National, and Open championships (Direct KO, Groups to KO, Team Championships).",
  manifest: "/manifest.json",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen bg-slate-50 font-sans text-slate-900 antialiased">
        <ToastProvider>
          <Suspense fallback={<div className="min-h-screen bg-slate-50" />}>
            <TournamentProvider>{children}</TournamentProvider>
          </Suspense>
        </ToastProvider>
      </body>
    </html>
  );
}
