"use client";

import { useEffect, useState } from "react";

import type { WorkflowCapabilities } from "@/lib/auth/workflow-capabilities";

export type { WorkflowCapabilities };

// GF-6 spec 5.3: UI hints only. Null while loading or if the call fails; callers then fall back
// to the role rule and never show a self-approval option (stricter). The server enforces.
export function useWorkflowCapabilities(userId: string | null | undefined) {
  const [capabilities, setCapabilities] = useState<WorkflowCapabilities | null>(null);
  useEffect(() => {
    if (!userId) {
      setCapabilities(null);
      return;
    }
    let cancelled = false;
    fetch("/api/workflow-capabilities", { cache: "no-store" })
      .then(async (response) => (response.ok ? ((await response.json()) as { data: WorkflowCapabilities }).data : null))
      .catch(() => null)
      .then((data) => {
        if (!cancelled) setCapabilities(data);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);
  return capabilities;
}
