"use client";

import React, { useState } from "react";
import { Lock, Mail, X } from "lucide-react";
import {
  getSupabaseBrowserClient,
  getSupabaseConfigError,
  isSupabaseClientConfigured,
} from "@/lib/supabase-client";
import { useToast } from "@/components/ToastContext";

interface SignInModalProps {
  open: boolean;
  onClose: () => void;
  onSignedIn?: () => void;
}

export function SignInModal({ open, onClose, onSignedIn }: SignInModalProps) {
  const { pushToast } = useToast();
  const configured = isSupabaseClientConfigured();
  const configError = getSupabaseConfigError();
  const [mode, setMode] = useState<"PASSWORD" | "MAGIC_LINK">("PASSWORD");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError(configError ?? "Authentication service is not configured.");
      return;
    }
    setSubmitting(true);
    try {
      if (mode === "PASSWORD") {
        const { error: signErr } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signErr) {
          setError(signErr.message);
        } else {
          pushToast({ variant: "success", title: "Signed in successfully" });
          setPassword("");
          onSignedIn?.();
          onClose();
        }
      } else {
        const { error: otpErr } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: window.location.href },
        });
        if (otpErr) {
          setError(otpErr.message);
        } else {
          pushToast({
            variant: "success",
            title: "Magic link sent",
            message: "Check your email inbox to complete sign-in.",
          });
          onClose();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
              <Lock className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">Staff Sign In</h2>
              <p className="text-xs text-slate-500">
                Access tournament controls, imports, and scoring
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close sign in dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {error}
          </div>
        )}

        {configured ? (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 text-xs">
              <button
                type="button"
                onClick={() => setMode("PASSWORD")}
                className={`rounded-lg py-1.5 font-semibold transition-all ${
                  mode === "PASSWORD"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Password
              </button>
              <button
                type="button"
                onClick={() => setMode("MAGIC_LINK")}
                className={`rounded-lg py-1.5 font-semibold transition-all ${
                  mode === "MAGIC_LINK"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Magic Link
              </button>
            </div>

            <label className="block text-xs font-medium text-slate-700">
              Email Address
              <input
                type="email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="director@association.org"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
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
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                />
              </label>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50"
            >
              {mode === "MAGIC_LINK" && <Mail className="h-4 w-4" />}
              {submitting
                ? "Signing in..."
                : mode === "PASSWORD"
                  ? "Sign In"
                  : "Send Magic Link"}
            </button>
          </form>
        ) : (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
            <strong>Auth not configured.</strong>{" "}
            {configError ?? "Check NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY."}
          </div>
        )}
      </div>
    </div>
  );
}
