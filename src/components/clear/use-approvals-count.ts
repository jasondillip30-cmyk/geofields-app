"use client";

import { useEffect, useState } from "react";

import { canAccess } from "@/lib/auth/permissions";
import type { UserRole } from "@/lib/types";

/** How many approvals are waiting (the sidebar and tab-bar badge). A count only, from the existing summary route; null when unknown. */
export function useApprovalsWaitingCount(role: UserRole | null | undefined, pathname: string): number | null {
  const [count, setCount] = useState<number | null>(null);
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
  }, [allowed, pathname]);
  return count;
}
