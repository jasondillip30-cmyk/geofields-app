"use client";

import { useEffect, useState } from "react";

import { canAccess } from "@/lib/auth/permissions";
import type { UserRole } from "@/lib/types";

/** Scout F-RA2: fired after an approve / reject / batch action so the badge re-reads the count without a page load. */
export const APPROVALS_CHANGED_EVENT = "gf:approvals-changed";
export function emitApprovalsChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(APPROVALS_CHANGED_EVENT));
}

/** How many approvals are waiting (the sidebar and tab-bar badge). A count only, from the existing summary route; null when unknown. */
export function useApprovalsWaitingCount(role: UserRole | null | undefined, pathname: string): number | null {
  const [count, setCount] = useState<number | null>(null);
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const onChange = () => setChanges((n) => n + 1);
    window.addEventListener(APPROVALS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(APPROVALS_CHANGED_EVENT, onChange);
  }, []);
  const allowed = Boolean(role) && canAccess(role as UserRole, "reports:view") && canAccess(role as UserRole, "dashboard:view");
  useEffect(() => {
    if (!allowed) {
      setCount(null);
      return;
    }
    let cancelled = false;
    fetch("/api/approvals/summary", { cache: "no-store", credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { pendingApprovals?: unknown } | null) => {
        if (cancelled) return;
        const value = Number(payload?.pendingApprovals);
        setCount(Number.isFinite(value) && value >= 0 ? value : null);
      })
      .catch(() => {
        if (!cancelled) setCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, pathname, changes]);
  return count;
}
