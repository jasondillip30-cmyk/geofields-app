"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { useRole } from "@/components/layout/role-provider";
import { safeNextPath } from "@/lib/auth/safe-next-path";
import { PRODUCT_NAME } from "@/lib/brand";

import { BUTTON, Card, INPUT, landingFor, SetPasswordForm, type VerifyPayload } from "./verify-shared";

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<Card title="Verify your email"><p className="mt-2 text-sm text-ink-600">Loading...</p></Card>}>
      <VerifyEmailContent />
    </Suspense>
  );
}

// Spec 3.1: enter the 6-digit code from the email (or open the link). Signed in: the code is for this account.
// Otherwise the address typed at signup (prefilled from ?email=).
function VerifyEmailContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshSession } = useRole();
  const [signedInAs, setSignedInAs] = useState<string | null>(null);
  const [email, setEmail] = useState(searchParams.get("email") || "");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [setPassword, setSetPassword] = useState(false);

  useEffect(() => {
    void fetch("/api/account/memberships", { credentials: "include", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((payload) => {
        if (payload?.account?.emailVerified) router.replace("/choose-company");
        else if (payload?.account?.email) setSignedInAs(payload.account.email);
      })
      .catch(() => undefined);
  }, [router]);

  async function go(next: string) {
    await refreshSession();
    // Sentinel should-fix: server-chosen paths go through safeNextPath too (defence in depth).
    router.push(safeNextPath(next) ?? "/");
    router.refresh();
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/auth/verify-email", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(signedInAs ? { code: code.trim() } : { email, code: code.trim() })
      });
      const payload = (await response.json().catch(() => ({}))) as VerifyPayload;
      if (!response.ok) return setError(payload.message || "That code is not valid or has expired.");
      if (payload.setPassword) return setSetPassword(true);
      await go(landingFor(payload));
    } finally {
      setLoading(false);
    }
  }

  async function resend() {
    setError("");
    const response = await fetch("/api/auth/verify-email/resend", {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(signedInAs ? {} : { email })
    });
    const payload = await response.json().catch(() => ({}));
    setNotice(payload.message || "If this address still needs verifying, we sent a new code.");
  }

  if (setPassword) return <Card title="Choose a new password"><SetPasswordForm onDone={(next) => router.push(safeNextPath(next) ?? "/login")} /></Card>;

  return (
    <Card title="Verify your email">
      <p className="mt-1 text-sm text-ink-600">
        {signedInAs ? `We sent a 6-digit code to ${signedInAs}.` : `Enter the 6-digit code we emailed you to finish setting up your ${PRODUCT_NAME} account.`}
        {" "}It is valid for 15 minutes.
      </p>
      <form onSubmit={onSubmit} className="mt-5 space-y-4">
        {!signedInAs && (
          <label className="block text-sm text-ink-700">
            Email
            <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} />
          </label>
        )}
        <label className="block text-sm text-ink-700">
          Code
          <input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} className={INPUT} />
        </label>
        {error && <p className="text-sm text-red-700">{error}</p>}
        {notice && <p className="text-sm text-ink-700">{notice}</p>}
        <button type="submit" disabled={loading} className={BUTTON}>{loading ? "Checking..." : "Verify"}</button>
        <button type="button" onClick={() => void resend()} className="w-full text-sm text-ink-600 underline">Send a new code</button>
      </form>
      <p className="mt-4 text-sm text-ink-600"><Link href="/login" className="text-brand-700 underline">Back to sign in</Link></p>
    </Card>
  );
}
