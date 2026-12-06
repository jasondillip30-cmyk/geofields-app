import { canResolveBreakdown } from "@/lib/auth/breakdown-access";
import { canAccess } from "@/lib/auth/permissions";
import type { UserRole } from "@/lib/types";

export const BREAKDOWN_RESOLVE_PERMISSION = "breakdowns:submit";

export function canShowBreakdownResolveAction(role: UserRole) {
  return canAccess(role, BREAKDOWN_RESOLVE_PERMISSION) && canResolveBreakdown(role);
}

export function breakdownResolveFailureMessage(status: number, serverMessage?: string) {
  if (status === 409) {
    return "Close the linked maintenance job first";
  }
  return serverMessage || "Failed to resolve breakdown.";
}
