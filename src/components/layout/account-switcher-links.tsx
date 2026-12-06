"use client";

// Account switcher in the top bar (spec 3.2 / post-launch item 3): "Switch company" opens the picker when the person
// has more than one company, and "Create a company" appears only when /api/account/memberships says it is allowed
// (ENABLE_COMPANY_SIGNUP on and a verified email).
import Link from "next/link";
import { useEffect, useState } from "react";

const linkClass = "rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-ink-700 hover:bg-slate-50";

export function AccountSwitcherLinks({ userId, variant = "pill" }: { userId: string; variant?: "pill" | "menu" }) {
  const cls = variant === "menu" ? "block rounded-md px-2 py-1.5 text-sm text-ink-900 hover:bg-slate-100" : linkClass;
  const [state, setState] = useState<{ others: number; canCreate: boolean } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await fetch("/api/account/memberships", { credentials: "include", cache: "no-store" }).catch(() => null);
      if (!response?.ok || cancelled) return;
      const payload = (await response.json()) as { currentMembershipId: string | null; memberships: Array<{ id: string; available: boolean }>; canCreateCompany?: boolean };
      if (!cancelled) setState({ others: payload.memberships.filter((m) => m.available && m.id !== payload.currentMembershipId).length, canCreate: Boolean(payload.canCreateCompany) });
    })();
    return () => { cancelled = true; };
  }, [userId]);
  if (!state) return null;
  return (
    <>
      {state.others > 0 && <Link href="/choose-company" className={cls}>Switch company</Link>}
      {state.canCreate && <Link href="/choose-company/create" className={cls}>Create a company</Link>}
    </>
  );
}
