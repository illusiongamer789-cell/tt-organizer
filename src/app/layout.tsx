import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TT Organizer — BDTTC 2026",
  description:
    "Table Tennis Tournament Management System (Direct KO, Groups to KO, Team Championships)",
  manifest: "/manifest.json",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        {children}
      </body>
    </html>
  );
}
