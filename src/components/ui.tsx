"use client";

import { ConvexError } from "convex/values";
import { useState } from "react";

export function errorMessage(e: unknown): string {
  if (e instanceof ConvexError) return typeof e.data === "string" ? e.data : "Something went wrong.";
  return "Something went wrong. Please try again.";
}

/** Runs an async action with a pending flag and a user-facing error. */
export function useAction<A extends unknown[]>(fn: (...args: A) => Promise<unknown>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (...args: A) => {
    setPending(true);
    setError(null);
    try {
      await fn(...args);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setPending(false);
    }
  };
  return { run, pending, error };
}

export function ErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return <p className="mt-2 text-sm text-red-700">{error}</p>;
}

export function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {subtitle && <p className="mt-1 text-sm text-stone-600">{subtitle}</p>}
    </div>
  );
}

export function Loading() {
  return <p className="text-sm text-stone-500">Loading…</p>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500">{children}</p>;
}

const STATUS_STYLES: Record<string, string> = {
  available: "bg-emerald-50 text-emerald-800",
  "on loan": "bg-amber-50 text-amber-800",
  requested: "bg-sky-50 text-sky-800",
  approved: "bg-emerald-50 text-emerald-800",
  declined: "bg-stone-100 text-stone-600",
  cancelled: "bg-stone-100 text-stone-600",
  returned: "bg-stone-100 text-stone-700",
  overdue: "bg-red-50 text-red-700",
};

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${STATUS_STYLES[status] ?? "bg-stone-100 text-stone-700"}`}>{status}</span>;
}

export function timeAgo(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}
