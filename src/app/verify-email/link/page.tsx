"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { safeAuthPush } from "@/lib/auth/post-login";
import { useRole } from "@/components/layout/role-provider";

import { BUTTON, Card, landingFor, SetPasswordForm, type VerifyPayload } from "../verify-shared";

export default function VerifyEmailLinkPage() {
  return (
    <Suspense fallback={<Card title="Verify your email"><p className="mt-2 text-sm text-ink-600">Loading...</p></Card>}>
      <VerifyEmailLinkContent />
    </Suspense>
  );
}

// Spec 3.1: the emailed link. Opening it does nothing by itself (mail scanners open links); the button POSTs it.
function VerifyEmailLinkContent() {
  const router = useRouter();
  const token = useSearchParams().get("token") || "";
  const { refreshSession } = useRole();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [setPassword, setSetPassword] = useState(false);

  async function verify() {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/auth/verify-email/link", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token })
      });
      const payload = (await response.json().catch(() => ({}))) as VerifyPayload;
      if (!response.ok) return setError(payload.message || "That link is not valid or has expired.");
      if (payload.setPassword) return setSetPassword(true);
      await refreshSession();
      router.push(safeAuthPush(landingFor(payload)));
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  if (setPassword) return <Card title="Choose a new password"><SetPasswordForm onDone={(next) => router.push(safeAuthPush(next, "/login"))} /></Card>;
  return (
    <Card title="Verify your email">
      <p className="mt-1 text-sm text-ink-600">Confirm that this is your email address.</p>
      <div className="mt-5 space-y-4">
        {error && <p className="text-sm text-red-700">{error}</p>}
        <button type="button" disabled={loading || !token} onClick={() => void verify()} className={BUTTON}>
          {loading ? "Verifying..." : "Verify my email"}
        </button>
      </div>
      <p className="mt-4 text-sm text-ink-600"><Link href="/verify-email" className="text-brand-700 underline">Enter a code instead</Link></p>
    </Card>
  );
}
