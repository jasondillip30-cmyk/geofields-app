import { canAccess } from "@/lib/auth/permissions";
import { canReviewServiceRequisition } from "@/lib/service-requisition";
import type { UserRole } from "@/lib/types";

// A1/A1b/A7 (owner decisions 2026-12-01): Office, Manager or Admin approves or rejects drilling
// reports, including a report they submitted themselves. Field, staff and mechanics never approve.
export function canManageDrillingApprovalActions(role: string | null | undefined) {
  return role === "ADMIN" || role === "MANAGER" || role === "OFFICE";
}

// Editing other people's reports and reopening approved ones stays Admin/Manager only.
export function canUseElevatedDrillingEdit(role: string | null | undefined) {
  return role === "ADMIN" || role === "MANAGER";
}

export function canManageExpenseApprovalActions(role: string | null | undefined) {
  return role === "ADMIN" || role === "MANAGER";
}

export function canManageRequisitionApprovalActions(role: string | null | undefined) {
  return canManageExpenseApprovalActions(role);
}

// A2 FINAL (19:18): a Manager's own restock request needs a second Manager unless an Admin has
// turned on Settings switch S4. Admin never reviews restock requests (fixed). The default
// (managerMayApproveOwn: false) keeps the live guard unchanged.
export function canReviewRequisition(
  role: string | null | undefined,
  reviewerId: string | null | undefined,
  requisition: { type: string; submittedBy: { userId: string } },
  options: { managerMayApproveOwn?: boolean } = {}
) {
  if (requisition.type === "PROJECT_SERVICE") {
    return canReviewServiceRequisition(role, reviewerId, requisition);
  }
  if (requisition.type === "INVENTORY_STOCK_UP") {
    return (
      role === "MANAGER" &&
      Boolean(reviewerId) &&
      (options.managerMayApproveOwn === true || reviewerId !== requisition.submittedBy.userId)
    );
  }
  return canManageRequisitionApprovalActions(role);
}

export function isOwnRequisition(reviewerId: string | null | undefined, requisition: { submittedBy: { userId: string } }) {
  return Boolean(reviewerId) && reviewerId === requisition.submittedBy.userId;
}

export interface DrillingDecisionSettings {
  officeCanDecide: boolean;
  officeCanApproveOwn: boolean;
  managerAdminCanApproveOwn: boolean;
}

// GF-6 S1-S3 wrap A1/A1b/A7 and the 19:01 decision. Defaults (all true) equal the GF-5 rule.
// Field, staff and mechanics never decide (fixed). Rejecting your own report is never blocked.
export function canDecideDrillingReport({
  role,
  actorId,
  submittedById,
  action,
  settings
}: {
  role: string | null | undefined;
  actorId: string;
  submittedById: string | null;
  action: "approve" | "reject";
  settings: DrillingDecisionSettings;
}): { ok: true; selfApprovedRule: string | null } | { ok: false; message: string } {
  if (!canManageDrillingApprovalActions(role)) {
    return { ok: false, message: "Only Office, Manager or Admin can approve or reject drilling reports." };
  }
  if (role === "OFFICE" && !settings.officeCanDecide) {
    return { ok: false, message: "Office cannot approve drilling reports right now." };
  }
  const own = Boolean(submittedById) && submittedById === actorId;
  if (action !== "approve" || !own) return { ok: true, selfApprovedRule: null };
  if (role === "OFFICE") {
    return settings.officeCanApproveOwn
      ? { ok: true, selfApprovedRule: "drilling.office_can_approve_own" }
      : { ok: false, message: "A different person must approve this report." };
  }
  return settings.managerAdminCanApproveOwn
    ? { ok: true, selfApprovedRule: "drilling.manager_admin_can_approve_own" }
    : { ok: false, message: "A different person must approve this report." };
}

// GF-6 S5 + Q3. Office may approve/issue stock use it created while S5 is on (A3). With S5 off,
// another Office user or a Manager approves Office's own requests. Field/staff never approve.
export function canDecideStockUsage({
  role,
  actorId,
  requestedById,
  requesterRole,
  action,
  officeCanApproveOwn
}: {
  role: string | null | undefined;
  actorId: string;
  requestedById: string | null;
  requesterRole: string | null;
  action: "approve" | "issue" | "reject";
  officeCanApproveOwn: boolean;
}): { ok: true; selfApprovedRule: string | null } | { ok: false; message: string } {
  const own = Boolean(requestedById) && requestedById === actorId;
  if (canManageInventoryApprovalActions(role)) {
    if (own && action !== "reject") {
      return officeCanApproveOwn
        ? { ok: true, selfApprovedRule: "stock.office_can_approve_own_usage" }
        : { ok: false, message: "A different person must approve this request." };
    }
    return { ok: true, selfApprovedRule: null };
  }
  if (role === "MANAGER" && !officeCanApproveOwn && requesterRole === "OFFICE" && !own) {
    return { ok: true, selfApprovedRule: null };
  }
  return { ok: false, message: "Forbidden: missing required permission 'inventory:approve'." };
}

export function canViewApprovalWorkspace(role: string | null | undefined) {
  return canRoleAccess(role, "reports:view");
}

export function canSubmitMaintenanceRequests(role: string | null | undefined) {
  return canRoleAccess(role, "maintenance:submit");
}

export function canReportMaintenanceActivity(role: string | null | undefined) {
  return canSubmitMaintenanceRequests(role);
}

export function canManageMaintenanceApprovalActions(role: string | null | undefined) {
  return canRoleAccess(role, "maintenance:approve");
}

export function canManageInventoryApprovalActions(role: string | null | undefined) {
  return canRoleAccess(role, "inventory:approve");
}

function canRoleAccess(role: string | null | undefined, permission: Parameters<typeof canAccess>[1]) {
  const normalizedRole = normalizeUserRole(role);
  if (!normalizedRole) {
    return false;
  }
  return canAccess(normalizedRole, permission);
}

function normalizeUserRole(role: string | null | undefined): UserRole | null {
  if (
    role === "ADMIN" ||
    role === "MANAGER" ||
    role === "STAFF" ||
    role === "OFFICE" ||
    role === "MECHANIC" ||
    role === "FIELD"
  ) {
    return role;
  }
  return null;
}
