"use client";

import { useState } from "react";
import Link from "next/link";

import { BUTTON, Card, INPUT } from "@/app/verify-email/verify-shared";

// Spec 3.1 password reset, step 1. The answer is the same whether or not the address has an account.
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/auth/password-reset/request", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email })
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: string };
      if (!response.ok) return setError(payload.message || "Could not send the link. Try again.");
      setNotice(payload.message || "Check your email.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card title="Reset your password">
      <p className="mt-1 text-sm text-ink-600">Enter your account email. We will send a link to choose a new password.</p>
      <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-ink-800" data-testid="forgot-ask-admin">
        Email is not switched on yet. If no email arrives, ask your company Admin for a password reset link (Employees page, Reset link).
      </p>
      {notice ? (
        <p className="mt-5 text-sm text-ink-700" role="status">{notice}</p>
      ) : (
        <form onSubmit={onSubmit} className="mt-5 space-y-4">
          <label className="block text-sm text-ink-700">
            Email
            <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} required />
          </label>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button type="submit" disabled={loading} className={BUTTON}>{loading ? "Sending..." : "Send reset link"}</button>
        </form>
      )}
      <p className="mt-4 text-sm text-ink-600"><Link href="/login" className="text-brand-700 underline">Back to sign in</Link></p>
    </Card>
  );
}
