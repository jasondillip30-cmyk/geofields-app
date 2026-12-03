"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { BUTTON, Card, INPUT } from "@/app/verify-email/verify-shared";
import { safeNextPath } from "@/lib/auth/safe-next-path";
import { forgetStoredToken, takeTokenFromLocation } from "@/lib/auth/token-links";

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<Card title="Choose a new password"><p className="mt-2 text-sm text-ink-600">Loading...</p></Card>}>
      <ResetPasswordContent />
    </Suspense>
  );
}

// Spec 3.1 password reset, step 2: the emailed link opens this page; nothing is used until the form is sent.
function ResetPasswordContent() {
  const router = useRouter();
  // The token is in the URL fragment (never sent to the server, Sentinel S3); read it once, then strip the address
  // to /reset-password so it is not left in the address bar or history (B2-09).
  const [token, setToken] = useState("");
  useEffect(() => {
    setToken(takeTokenFromLocation("reset"));
  }, []);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/auth/password-reset/confirm", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password })
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: string; next?: string };
      if (!response.ok) return setError(payload.message || "This reset link is not valid or has expired.");
      forgetStoredToken("reset");
      router.push(safeNextPath(payload.next) ?? "/login");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card title="Choose a new password">
      <p className="mt-1 text-sm text-ink-600">At least 10 characters. Every device signed in to your account is signed out.</p>
      <form onSubmit={onSubmit} className="mt-5 space-y-4">
        <label className="block text-sm text-ink-700">
          New password
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={INPUT} required minLength={10} />
        </label>
        {error && <p className="text-sm text-red-700">{error}</p>}
        <button type="submit" disabled={loading || !token} className={BUTTON}>{loading ? "Saving..." : "Set new password"}</button>
      </form>
      <p className="mt-4 text-sm text-ink-600"><Link href="/forgot-password" className="text-brand-700 underline">Send a new link</Link></p>
    </Card>
  );
}
