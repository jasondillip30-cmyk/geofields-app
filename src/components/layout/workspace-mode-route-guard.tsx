"use client";

import type { ReactNode } from "react";
import { useMemo } from "react";
import { usePathname } from "next/navigation";

import { Card } from "@/components/ui/card";
import { useAnalyticsFilters } from "@/components/layout/analytics-filters-provider";
import {
  resolveWorkspaceRouteRule,
  WORKSPACE_MODE_LABELS
} from "@/lib/workspace-mode";

export function WorkspaceModeRouteGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { filters, setWorkspaceMode } = useAnalyticsFilters();

  const rule = useMemo(() => resolveWorkspaceRouteRule(pathname), [pathname]);
  if (!rule) {
    return <>{children}</>;
  }
  if (rule.allowedModes.includes(filters.workspaceMode)) {
    return <>{children}</>;
  }

  const recommendedLabel = WORKSPACE_MODE_LABELS[rule.recommendedMode];

  return (
    <Card title={`This page is in ${recommendedLabel}. Open it.`}>
      <div className="space-y-3 text-sm text-ink-700">
        <button
          type="button"
          onClick={() => setWorkspaceMode(rule.recommendedMode)}
          className="gf-btn-primary min-h-11"
        >
          Open it
        </button>
      </div>
    </Card>
  );
}
