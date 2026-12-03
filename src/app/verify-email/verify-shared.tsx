"use client";

import { useState } from "react";

import { AuthBrandHeader } from "@/components/brand/brand";
import { safeNextPath } from "@/lib/auth/safe-next-path";
import { loginPageFor, postLoginTarget } from "@/lib/auth/post-login";
import { pendingTokenPage } from "@/lib/auth/token-links";
import type { UserRole } from "@/lib/types";

export const INPUT = "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 outline-none ring-brand-300 focus:ring";
export const BUTTON =
  "w-full rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60";

export type VerifyPayload = {
  message?: string;
  verified?: boolean;
  setPassword?: boolean;
  next?: string | null;
  user?: { role: UserRole } | null;
};

/**
 * Where to go after a successful verification: the server's next step, the role's home when it says nothing.
 * Scout block-4 F4: an invite or join link still waiting in this tab (the person signed up from it) wins over the
 * company picker. Same rules as after sign-in (src/lib/auth/post-login.ts; safeNextPath on every path).
 */
export function landingFor(payload: VerifyPayload) {
  // Not signed in (verified on another device, authenticator enrolled): the sign-in page, back to the invite after.
  if (payload.next === "/login") return loginPageFor(pendingTokenPage());
  return postLoginTarget({ requested: null, serverNext: payload.next, role: payload.user?.role ?? null, pendingPage: pendingTokenPage() });
}

export function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-app-gradient px-4">
      <section className="w-full max-w-md rounded-2xl border border-white/80 bg-white/90 p-6 shadow-card">
        <AuthBrandHeader />
        <h1 className="font-display text-2xl text-ink-900">{title}</h1>
        {children}
      </section>
    </main>
  );
}

/** The step after a verification that cleared the password (not the browser that signed up). */
export function SetPasswordForm({ onDone }: { onDone: (next: string) => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/auth/verify-email/password", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return setError(payload.message || "Could not set the password.");
      // Sentinel should-fix: the server-chosen next goes through safeNextPath ("/login" itself is never a ?next=).
      onDone(safeNextPath(payload.next) ?? loginPageFor(pendingTokenPage()));
    } finally {
      setLoading(false);
    }
  }
  return (
    <form onSubmit={onSubmit} className="mt-5 space-y-4">
      <p className="text-sm text-ink-600">
        Your email is verified. This browser did not create the account, so choose a new password now.
      </p>
      <label className="block text-sm text-ink-700">
        New password
        <input type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} className={INPUT} />
      </label>
      {error && <p className="text-sm text-red-700">{error}</p>}
      <button type="submit" disabled={loading} className={BUTTON}>{loading ? "Saving..." : "Set password"}</button>
    </form>
  );
}
