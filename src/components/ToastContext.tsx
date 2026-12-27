"use client";

import React, { createContext, useCallback, useContext, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";

export type ToastVariant = "success" | "error" | "warning" | "info";

interface ToastItem {
  id: string;
  variant: ToastVariant;
  title: string;
  message?: string;
}

interface ToastContextValue {
  pushToast: (input: {
    variant?: ToastVariant;
    title: string;
    message?: string;
    durationMs?: number;
  }) => void;
  dismissToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (input: {
      variant?: ToastVariant;
      title: string;
      message?: string;
      durationMs?: number;
    }) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const variant = input.variant ?? "info";
      setToasts((prev) => [...prev.slice(-3), { id, variant, title: input.title, message: input.message }]);
      const defaultDuration = variant === "error" ? 8000 : variant === "warning" ? 6500 : 4500;
      const ms = input.durationMs ?? defaultDuration;
      if (ms > 0) {
        setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, ms);
      }
    },
    [],
  );

  return (
    <ToastContext.Provider value={{ pushToast, dismissToast }}>
      {children}
      <div
        className="no-print pointer-events-none fixed right-4 top-20 z-50 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2.5"
        aria-live="polite"
      >
        {toasts.map((toast) => {
          const styles: Record<ToastVariant, string> = {
            success: "border-emerald-200 bg-white text-slate-900 shadow-lg shadow-emerald-950/5",
            error: "border-rose-200 bg-white text-slate-900 shadow-lg shadow-rose-950/5",
            warning: "border-amber-200 bg-white text-slate-900 shadow-lg shadow-amber-950/5",
            info: "border-indigo-200 bg-white text-slate-900 shadow-lg shadow-indigo-950/5",
          };
          const iconEl =
            toast.variant === "success" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            ) : toast.variant === "error" ? (
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            ) : toast.variant === "warning" ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            ) : (
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
            );
          return (
            <div
              key={toast.id}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border p-3.5 text-xs transition-all ${styles[toast.variant]}`}
              role="status"
            >
              {iconEl}
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-slate-900">{toast.title}</div>
                {toast.message && (
                  <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600">{toast.message}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      pushToast: () => {},
      dismissToast: () => {},
    };
  }
  return ctx;
}
