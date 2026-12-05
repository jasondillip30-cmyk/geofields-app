import { redactCostFields } from "@/lib/cost-visibility";

/**
 * Purchase requisition estimates are costs (F-CT7). With costs OFF the money subtrees of a requisition
 * (`lineItems[].estimated*`, `totals.*Cost`, `service.estimatedAmount`) are redacted to "hidden" through the shared
 * redactCostFields (COST_KEYS), except the expenses:manual rule: a user still sees their OWN requisition while it is
 * SUBMITTED (there is no draft status; the form is the draft) or REJECTED (read-only, like a rejected expense). Approved and completed ones are hidden for everyone.
 * Redaction is output only: stored payloads, status transitions and receipt commits always use the real values.
 */
export type RequisitionViewer = { costsVisible: boolean; userId: string };

type RequisitionMoneyShape = {
  status?: string;
  submittedBy?: { userId?: string | null } | null;
  lineItems?: unknown;
  totals?: unknown;
  service?: unknown;
};

export function requisitionMoneyVisible(payload: RequisitionMoneyShape, viewer: RequisitionViewer): boolean {
  if (viewer.costsVisible) return true;
  return (payload.status === "SUBMITTED" || payload.status === "REJECTED") && Boolean(viewer.userId) && payload.submittedBy?.userId === viewer.userId;
}

/** Returns `row` with only its money subtrees redacted when the viewer may not see this requisition's money. */
export function redactRequisitionMoney<T extends RequisitionMoneyShape>(row: T, viewer: RequisitionViewer): T {
  if (requisitionMoneyVisible(row, viewer)) return row;
  const money = redactCostFields({ lineItems: row.lineItems, totals: row.totals, service: row.service }, false);
  const out: Record<string, unknown> = { ...row };
  for (const key of ["lineItems", "totals", "service"] as const) {
    if (key in row) out[key] = money[key];
  }
  return out as T;
}
