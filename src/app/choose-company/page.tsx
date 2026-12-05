"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { useRole } from "@/components/layout/role-provider";
import { safeNextPath } from "@/lib/auth/safe-next-path";
import { getDefaultRouteForRole } from "@/lib/auth/landing";
import { AuthBrandHeader } from "@/components/brand/brand";
import { PRODUCT_NAME } from "@/lib/brand";
import type { UserRole } from "@/lib/types";

type Membership = { id: string; companyName: string; role: UserRole; displayName: string; available: boolean; state: string };
type Payload = { account: { email: string; name: string; emailVerified: boolean }; currentMembershipId: string | null; memberships: Membership[]; canCreateCompany?: boolean };

const STATE_LABEL: Record<string, string> = { inactive: "Deactivated", unavailable: "Not available" };

// Spec 3.1 step 3: the company picker, and "ask your Admin for an invite" for an account with no membership. Talks
// only to /api/account/memberships and /api/account/switch (DB-checked there). With ENABLE_COMPANY_SIGNUP on and a
// verified email (`canCreateCompany`), it also offers "Create a company" (post-launch item 3).
export default function ChooseCompanyPage() {
  const router = useRouter();
  const { refreshSession, logout } = useRole();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/account/memberships", { credentials: "include", cache: "no-store" });
    if (response.status === 401) return router.replace("/login");
    if (!response.ok) return setError("Could not load your companies. Please retry.");
    const payload = (await response.json()) as Payload;
    if (!payload.account.emailVerified && !payload.memberships.some((m) => m.available)) return router.replace("/verify-email");
    setData(payload);
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  async function choose(membership: Membership) {
    setBusy(membership.id);
    setError("");
    try {
      const response = await fetch("/api/account/switch", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ membershipId: membership.id })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return setError(payload.message || "That company is not available.");
      await refreshSession();
      router.push(safeNextPath(payload.next) ?? getDefaultRouteForRole(payload.user.role as UserRole));
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  const available = data?.memberships ?? [];
  return (
    <main className="flex min-h-screen items-center justify-center bg-app-gradient px-4">
      <section className="w-full max-w-md rounded-2xl border border-white/80 bg-white/90 p-6 shadow-card">
        <AuthBrandHeader />
        <h1 className="font-display text-2xl text-ink-900">Choose a company</h1>
        {data && <p className="mt-1 text-sm text-ink-600">Signed in to {PRODUCT_NAME} as {data.account.email}.</p>}
        {!data && !error && <p className="mt-4 text-sm text-ink-600">Loading your companies...</p>}
        {data && available.length === 0 && (
          <p className="mt-4 text-sm text-ink-700">
            You are not a member of any company yet. Ask your company Admin to send you an invite{data.canCreateCompany ? ", or create your own company" : ""}.
          </p>
        )}
        {data?.canCreateCompany && (
          <Link href="/choose-company/create" className="mt-4 block w-full rounded-lg bg-brand-600 px-4 py-3 text-center text-sm font-semibold text-white hover:bg-brand-700">
            Create a company
          </Link>
        )}
        {available.length > 0 && (
          <ul className="mt-4 space-y-2">
            {available.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  disabled={!m.available || busy !== null}
                  onClick={() => void choose(m)}
                  className="w-full rounded-lg border border-slate-200 px-4 py-3 text-left text-sm hover:border-brand-300 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span className="block font-semibold text-ink-900">{m.companyName}</span>
                  <span className="block text-ink-600">
                    {m.displayName} · {m.role.toLowerCase()}
                    {!m.available && ` · ${STATE_LABEL[m.state] ?? "Not available"}`}
                    {data?.currentMembershipId === m.id && " · current"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
        <button type="button" onClick={() => void logout()} className="mt-5 w-full text-sm text-ink-600 underline">
          Sign out
        </button>
      </section>
    </main>
  );
}
