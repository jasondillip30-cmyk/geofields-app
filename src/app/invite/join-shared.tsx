"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { useRole } from "@/components/layout/role-provider";
import { BUTTON, Card } from "@/app/verify-email/verify-shared";
import { roleLabels } from "@/lib/auth/roles";
import type { UserRole } from "@/lib/types";
import { safeNextPath } from "@/lib/auth/safe-next-path";
import { forgetStoredToken, takeTokenFromLocation, TOKEN_LINK_PAGES } from "@/lib/auth/token-links";

type Kind = "invite" | "join";

const COPY: Record<Kind, { title: string; intro: string; action: string; api: string; failure: string }> = {
  invite: {
    title: "Accept your invite", intro: "Sign in with the email address this invite link is for, then accept it.",
    action: "Accept invite", api: "/api/invites/accept", failure: "This invite is not valid."
  },
  join: {
    title: "Join a company", intro: "Sign in (or create an account), then ask to join. An Admin of the company approves your request.",
    action: "Join", api: "/api/join/accept", failure: "This join link is not valid."
  }
};

/**
 * Spec 3.3: /invite#token=... and /join#token=... (Sentinel S3: the token is in the fragment, read in the browser,
 * kept for this tab and stripped from the URL; the old /invite/<token> shape still works and is stripped the same
 * way). Opening the page uses nothing; the button POSTs the token (the exchange is a POST body, never a URL).
 */
export function JoinCard({ kind, legacyToken }: { kind: Kind; legacyToken?: string }) {
  const copy = COPY[kind];
  const router = useRouter();
  const { refreshSession } = useRole();
  const [error, setError] = useState("");
  const [signIn, setSignIn] = useState(false);
  const [verify, setVerify] = useState(false);
  const [pending, setPending] = useState(false);
  // Bore (block 4): an invite accepted by someone already in the company keeps their role.
  const [alreadyRole, setAlreadyRole] = useState<UserRole | null>(null);
  const [membershipId, setMembershipId] = useState("");
  const [loading, setLoading] = useState(false);
  const [token, setToken] = useState("");
  useEffect(() => {
    setToken(takeTokenFromLocation(kind, legacyToken));
  }, [kind, legacyToken]);
  // ?next= names the bare page, never the token (the token waits in this tab's sessionStorage).
  const here = TOKEN_LINK_PAGES[kind];

  async function accept() {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(copy.api, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token })
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: string; code?: string; membershipId?: string; state?: string; alreadyMemberRole?: UserRole };
      if (response.status === 401) return setSignIn(true);
      if (response.status === 403 && payload.code === "EMAIL_VERIFICATION_REQUIRED") return setVerify(true);
      if (!response.ok || !payload.membershipId) {
        if (response.status === 400) forgetStoredToken(kind);
        return setError(payload.message || copy.failure);
      }
      forgetStoredToken(kind);
      if (payload.state !== "active") return setPending(true);
      if (payload.alreadyMemberRole && payload.alreadyMemberRole in roleLabels) {
        setMembershipId(payload.membershipId);
        return setAlreadyRole(payload.alreadyMemberRole);
      }
      await enter(payload.membershipId);
    } finally {
      setLoading(false);
    }
  }

  async function enter(id: string) {
    setLoading(true);
    try {
      const switched = await fetch("/api/account/switch", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ membershipId: id })
      });
      const next = ((await switched.json().catch(() => ({}))) as { next?: string }).next;
      await refreshSession();
      router.push(switched.ok ? safeNextPath(next) ?? "/" : "/");
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  if (alreadyRole) {
    return (
      <Card title="Already a member">
        <p className="mt-1 text-sm text-ink-600">You&apos;re already a member as {roleLabels[alreadyRole]}; ask your Admin to change it.</p>
        <div className="mt-5">
          <button type="button" disabled={loading} onClick={() => void enter(membershipId)} className={BUTTON}>
            {loading ? "Working..." : "Continue"}
          </button>
        </div>
      </Card>
    );
  }
  if (pending) {
    return (
      <Card title="Request submitted">
        <p className="mt-1 text-sm text-ink-600">An Admin of the company has to approve your request. You can sign in again once they have. Their approval also confirms your email address.</p>
      </Card>
    );
  }
  return (
    <Card title={copy.title}>
      <p className="mt-1 text-sm text-ink-600">{copy.intro}</p>
      <div className="mt-5 space-y-4">
        {error && <p className="text-sm text-red-700">{error}</p>}
        {signIn && (
          <p className="text-sm text-ink-700">
            <Link className="text-brand-700 underline" href={`/login?next=${encodeURIComponent(here)}`}>Sign in</Link> or{" "}
            <Link className="text-brand-700 underline" href="/signup">create an account</Link> first; you will come back to this page to finish.
          </p>
        )}
        {verify && (
          <p className="text-sm text-ink-700">
            Verify your email address first. Ask an Admin to verify you or to send you an invite link, or <Link className="text-brand-700 underline" href="/verify-email">open the verification page</Link>; you will come back to this page to finish.
          </p>
        )}
        <button type="button" disabled={loading || !token} onClick={() => void accept()} className={BUTTON}>
          {loading ? "Working..." : copy.action}
        </button>
        {/* Wave 1 (R2): /signup needs this link's token; it waits in this tab's sessionStorage, never in the address. */}
        <p className="text-sm text-ink-600">
          New here? <Link className="text-brand-700 underline" href="/signup">Create an account</Link>; you will come back to this page to finish.
        </p>
      </div>
    </Card>
  );
}
