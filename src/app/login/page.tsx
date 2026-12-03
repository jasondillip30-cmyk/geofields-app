"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { getDefaultRouteForRole } from "@/lib/auth/landing";
import { canAccess } from "@/lib/auth/permissions";
import { getPermissionForPath } from "@/lib/auth/route-permissions";
import { AuthBrandHeader } from "@/components/brand/brand";
import type { UserRole } from "@/lib/types";
import { useRole } from "@/components/layout/role-provider";

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginFallback />}>
      <LoginContent />
    </Suspense>
  );
}

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshSession } = useRole();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Spec 3.1 step 2: an account with an authenticator gets a 5-minute challenge instead of a cookie.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");

  const nextPath = sanitizeNextPath(searchParams.get("next"));

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);

    try {
      const response = challenge
        ? await fetch("/api/auth/2fa", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ challenge, code })
          })
        : await fetch("/api/auth/login", {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            credentials: "include",
            body: JSON.stringify({ email, password })
          });

      if (!response.ok) {
        const payload = await response.json().catch(() => ({ message: "Login failed." }));
        setError(payload.message || "Login failed.");
        return;
      }

      const payload = await response.json();
      if (payload?.step === "2fa" && typeof payload.challenge === "string") {
        setChallenge(payload.challenge);
        setCode("");
        return;
      }
      try {
        const offlineOwner = localStorage.getItem("gf.offline-drilling.owner");
        if (offlineOwner && offlineOwner !== payload?.user?.id) {
          localStorage.removeItem("gf.offline-drilling.owner");
        }
      } catch { /* Storage can be disabled. */ }
      await refreshSession();

      // An invite or join link the person came from wins over the picker / verification page (accepting it is the
      // way in); authenticator setup still comes first.
      if (nextPath && /^\/(invite|join)\/[^/]+$/.test(nextPath) && payload?.next !== "/account/security") {
        router.push(nextPath);
        router.refresh();
        return;
      }
      if (typeof payload?.next === "string" && payload.next.startsWith("/") && !payload.next.startsWith("//")) {
        // Spec 3.1: authenticator setup (Admin / Manager without one), the company picker, or email verification.
        router.push(payload.next);
        router.refresh();
        return;
      }
      const role = payload?.user?.role as UserRole | undefined;
      const nextPermission = nextPath ? getPermissionForPath(nextPath) : null;
      const canUseNext = Boolean(role && nextPath && (!nextPermission || canAccess(role, nextPermission)));
      const redirectPath = canUseNext ? nextPath! : role ? getDefaultRouteForRole(role) : "/";
      router.push(redirectPath);
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <LoginShell
      loading={loading}
      error={error}
      email={email}
      password={password}
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      onSubmit={handleSubmit}
      challenge={challenge !== null}
      code={code}
      onCodeChange={setCode}
      onCancelChallenge={() => { setChallenge(null); setCode(""); setError(""); }}
    />
  );
}

function LoginShell({
  loading,
  error,
  email,
  password,
  onEmailChange,
  onPasswordChange,
  onSubmit,
  challenge,
  code,
  onCodeChange,
  onCancelChallenge
}: {
  loading: boolean;
  error: string;
  email: string;
  password: string;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  challenge: boolean;
  code: string;
  onCodeChange: (value: string) => void;
  onCancelChallenge: () => void;
}) {
  if (challenge) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-app-gradient px-4">
        <section className="w-full max-w-md rounded-2xl border border-white/80 bg-white/90 p-6 shadow-card">
          <AuthBrandHeader />
          <h1 className="font-display text-2xl text-ink-900">Two-step verification</h1>
          <p className="mt-1 text-sm text-ink-600">
            Enter the 6-digit code from your authenticator app, or one of your recovery codes.
          </p>
          <form onSubmit={onSubmit} className="mt-5 space-y-4">
            <label className="block text-sm text-ink-700">
              Code
              <input
                type="text"
                name="code"
                inputMode="text"
                autoComplete="one-time-code"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={code}
                onChange={(event) => onCodeChange(event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 outline-none ring-brand-300 focus:ring"
                required
              />
            </label>
            {error && <p className="text-sm text-red-700">{error}</p>}
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? "Checking..." : "Verify"}
            </button>
            <button type="button" onClick={onCancelChallenge} className="w-full text-sm text-ink-600 underline">
              Start over
            </button>
          </form>
        </section>
      </main>
    );
  }

  return (
    // data-app is the dev-server identity marker (scripts/dev-server.ts APP_IDENTITY_MARKER); keep them in step.
    <main data-app="gevro" className="flex min-h-screen items-center justify-center bg-app-gradient px-4">
      <section className="w-full max-w-md rounded-2xl border border-white/80 bg-white/90 p-6 shadow-card">
        <AuthBrandHeader />
        <h1 className="font-display text-2xl text-ink-900">Sign in</h1>
        <p className="mt-1 text-sm text-ink-600">
          Sign in with your email and password. If you work for several companies, you choose one next.
        </p>

        <form onSubmit={onSubmit} className="mt-5 space-y-4">
          <label className="block text-sm text-ink-700">
            Email
            <input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => onEmailChange(event.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 outline-none ring-brand-300 focus:ring"
              required
            />
          </label>
          <label className="block text-sm text-ink-700">
            Password
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => onPasswordChange(event.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 outline-none ring-brand-300 focus:ring"
              required
            />
          </label>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Signing in..." : "Sign In"}
          </button>
        </form>
        <p className="mt-4 text-sm text-ink-600">
          New here? <Link href="/signup" className="text-brand-700 underline">Create an account</Link>
        </p>
        <p className="mt-2 text-sm text-ink-600">
          <Link href="/forgot-password" className="text-brand-700 underline">Forgot your password?</Link>
        </p>
      </section>
    </main>
  );
}

function LoginFallback() {
  return (
    // Same dev-server marker as LoginShell (Sentinel B2-14): the Suspense fallback is what SSR may send first.
    <main data-app="gevro" className="flex min-h-screen items-center justify-center bg-app-gradient px-4">
      <section className="w-full max-w-md rounded-2xl border border-white/80 bg-white/90 p-6 text-sm text-ink-700 shadow-card">
        Loading sign-in page...
      </section>
    </main>
  );
}

function sanitizeNextPath(rawNextPath: string | null) {
  if (!rawNextPath || !rawNextPath.startsWith("/") || rawNextPath.startsWith("//")) {
    return null;
  }

  const parsed = new URL(rawNextPath, "http://localhost");
  const normalizedPathname = parsed.pathname.replace(
    /^\/(login|unauthorized)\.+(?=\/|$)/i,
    (_, segment: string) => `/${segment.toLowerCase()}`
  );
  const normalizedTarget = `${normalizedPathname}${parsed.search}`;

  if (normalizedPathname.startsWith("/api/")) {
    return null;
  }

  if (
    normalizedPathname === "/login" ||
    normalizedPathname.startsWith("/login/") ||
    normalizedPathname === "/unauthorized" ||
    normalizedPathname.startsWith("/unauthorized/")
  ) {
    return null;
  }

  return normalizedTarget;
}
