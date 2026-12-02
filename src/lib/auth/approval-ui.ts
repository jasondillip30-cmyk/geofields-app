// Approvals-page button visibility. Every check goes through the same policy functions the
// API uses (canDecideDrillingReport, canReviewRequisition, canDecideStockUsage), so the UI
// cannot offer an action the server would refuse under the current Settings values.
// Capabilities are optional: if they have not loaded or the call failed, self-approval
// and the S5-off Manager path stay hidden (stricter).

import {
  canDecideDrillingReport,
  canDecideStockUsage,
  canManageInventoryApprovalActions,
  canReviewRequisition
} from "@/lib/auth/approval-policy";
import type { WorkflowCapabilities } from "@/lib/auth/workflow-capabilities";

export function canActOnDrillingReport(input: {
  role: string | null | undefined;
  actorId: string | null | undefined;
  submittedById: string | null | undefined;
  action: "approve" | "reject";
  capabilities: WorkflowCapabilities | null;
}) {
  if (!input.actorId) return false;
  return canDecideDrillingReport({
    role: input.role,
    actorId: input.actorId,
    submittedById: input.submittedById ?? null,
    action: input.action,
    settings: {
      officeCanDecide: input.role !== "OFFICE" || input.capabilities?.canDecideDrillingReports !== false,
      officeCanApproveOwn: input.capabilities?.canApproveOwnDrillingReport === true,
      managerAdminCanApproveOwn: input.capabilities?.canApproveOwnDrillingReport === true
    }
  }).ok;
}

export function canActOnRequisition(input: {
  role: string | null | undefined;
  actorId: string | null | undefined;
  requisition: { type: string; submittedBy: { userId: string } };
  capabilities: WorkflowCapabilities | null;
}) {
  return canReviewRequisition(input.role, input.actorId, input.requisition, {
    managerMayApproveOwn: input.capabilities?.canApproveOwnRestock === true
  });
}

export function canActOnStockUsage(input: {
  role: string | null | undefined;
  actorId: string | null | undefined;
  requestedById: string | null | undefined;
  requesterRole: string | null | undefined;
  action: "approve" | "issue" | "reject";
  capabilities: WorkflowCapabilities | null;
}) {
  if (!input.actorId) return false;
  return canDecideStockUsage({
    role: input.role,
    actorId: input.actorId,
    requestedById: input.requestedById ?? null,
    requesterRole: input.requesterRole ?? null,
    action: input.action,
    officeCanApproveOwn: officeCanApproveOwnUsage(input.role, input.capabilities)
  }).ok;
}

// S5, derived from capabilities without exposing the raw key. Office: canApproveOwnStockUse.
// Manager: canDecideOfficeStockUse is only true while S5 is off. Unknown capabilities
// behave like S5 ON for Managers (no buttons) and like S5 OFF for Office self-approval
// (own approve/issue hidden; reject and other people's requests still allowed).
function officeCanApproveOwnUsage(role: string | null | undefined, capabilities: WorkflowCapabilities | null) {
  if (canManageInventoryApprovalActions(role)) {
    return capabilities?.canApproveOwnStockUse === true;
  }
  return capabilities?.canDecideOfficeStockUse !== true;
}
