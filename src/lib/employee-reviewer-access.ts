import { Prisma, type UserRole } from "@prisma/client";
import { NextResponse } from "next/server";
import { recordAuditLog } from "@/lib/audit";
import { isSafetyReviewerEligible } from "@/lib/safety-incident-policy";
import { rawScoped } from "@/lib/db/raw-scoped";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";

type EmployeeAccess = { id: string; role: UserRole; isActive: boolean; isSafetyReviewer: boolean; fullName: string };

export class EmployeeAccessError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function employeeAccessFailure(error: unknown) {
  if (error instanceof EmployeeAccessError) return NextResponse.json({ message: error.message }, { status: error.status });
  // A foreign key still pointing at the row (P2003) is a conflict, not a server error (Sentinel B2-12: the old hard
  // delete of a member who created an invite answered 500). Removal no longer deletes; this is the safety net.
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
    return NextResponse.json({ message: "This person is still referenced by other records. Remove them instead of deleting." }, { status: 409 });
  }
  throw error;
}

/**
 * `requireManager: false` is for a member acting on their own membership (leave, spec 3.3 item 6): the actor only
 * has to be an ACTIVE, active member; everything else (the last-Admin set) is locked the same way.
 */
export async function lockEmployeeAccess(tx: ScopedTransactionClient, actorId: string, targetId = actorId, options: { requireManager?: boolean } = {}) {
  // One statement, ordered by id: the actor, the target and every ACTIVE Admin membership of the company (the
  // last-Admin guard of spec 3.3 rule 4 reads the locked set, so two parallel demotions cannot both pass).
  const rows = await rawScoped<Array<EmployeeAccess & { status: string }>>(tx, "employee access lock", (company) => Prisma.sql`
    SELECT "id", "role", "isActive", "isSafetyReviewer", "fullName", "status"::text AS "status"
    FROM "User"
    WHERE ("id" IN (${actorId}, ${targetId}) OR ("role" = 'ADMIN'::"UserRole" AND "isActive" AND "status" = 'ACTIVE'::"MembershipStatus"))
      AND ${company()}
    ORDER BY "id" FOR UPDATE
  `);
  const actor = rows.find(({ id }) => id === actorId);
  if (options.requireManager === false) {
    if (!actor || !actor.isActive || actor.status !== "ACTIVE") throw new EmployeeAccessError("Member not found.", 404);
  } else if (!actor || actor.status !== "ACTIVE" || !isSafetyReviewerEligible(actor.role, actor.isActive)) {
    throw new EmployeeAccessError("Only active Managers and Admins can manage employee access.", 403);
  }
  const activeAdminIds = rows.filter((r) => r.role === "ADMIN" && r.isActive && r.status === "ACTIVE").map((r) => r.id);
  return { actor, target: rows.find(({ id }) => id === targetId), activeAdminIds };
}

/**
 * Spec 3.3 rule 4: a change that would leave the company without an ACTIVE Admin is refused. `activeAdminIds` comes
 * from lockEmployeeAccess (rows locked FOR UPDATE in the same transaction).
 */
export function assertLastAdminKept(
  activeAdminIds: readonly string[],
  target: EmployeeAccess,
  next: { role: UserRole; isActive: boolean } | "delete"
) {
  if (!activeAdminIds.includes(target.id)) return;
  const staysAdmin = next !== "delete" && next.role === "ADMIN" && next.isActive;
  if (!staysAdmin && activeAdminIds.length <= 1) {
    throw new EmployeeAccessError("This company needs at least one active Admin. Make someone else an Admin first.", 409);
  }
}

/**
 * Sentinel M2, Scout F-4 and spec 3.3 rules 2 and 3: employee management cannot be used to escalate access.
 * - Only an Admin creates, promotes, demotes, edits, deactivates or deletes Admin accounts.
 * - Only an Admin gives the Manager role, and only an Admin changes the role or active state of a Manager or
 *   deletes one (rule 2). A Manager may still edit a Manager's profile and reviewer flag (GF-5 decision).
 * - Nobody changes their own role or active state, or deletes themselves (rule 3).
 * - Nobody appoints themselves as a safety reviewer (removing your own flag is fine).
 */
export function assertEmployeeChangeAllowed(
  actor: EmployeeAccess,
  target: EmployeeAccess | null | undefined,
  next: { role: UserRole; isSafetyReviewer: boolean; isActive?: boolean; passwordChanged?: boolean } | "delete"
) {
  if (actor.role !== "ADMIN") {
    if (next === "delete") {
      if (target?.role === "ADMIN") throw new EmployeeAccessError("Only an Admin can remove an Admin account.", 403);
      if (target?.role === "MANAGER") throw new EmployeeAccessError("Only an Admin can remove a Manager.", 403);
    } else if (next.role === "ADMIN" && target?.role !== "ADMIN") {
      throw new EmployeeAccessError("Only an Admin can create or promote Admin accounts.", 403);
    } else if (target?.role === "ADMIN") {
      throw new EmployeeAccessError("Only an Admin can change or deactivate an Admin account.", 403);
    } else if (next.role === "MANAGER" && target?.role !== "MANAGER") {
      throw new EmployeeAccessError("Only an Admin can give the Manager role.", 403);
    } else if (target?.role === "MANAGER" && (next.role !== target.role || (next.isActive !== undefined && next.isActive !== target.isActive))) {
      throw new EmployeeAccessError("Only an Admin can change the role or active state of a Manager.", 403);
    }
  }
  if (target && target.id === actor.id) {
    if (next === "delete") throw new EmployeeAccessError("You cannot remove yourself here.", 403);
    if (next.role !== target.role) {
      throw new EmployeeAccessError("You cannot change your own role. Ask an Admin.", 403);
    }
    if (next.isActive !== undefined && next.isActive !== target.isActive) {
      throw new EmployeeAccessError("You cannot deactivate or reactivate yourself. Ask an Admin.", 403);
    }
    if (next.isSafetyReviewer && !target.isSafetyReviewer) {
      throw new EmployeeAccessError("Another Manager or Admin must appoint you as a safety reviewer.", 403);
    }
  }
}

export function resolveSafetyReviewerFlag(value: unknown, role: UserRole, isActive: boolean, existing = false) {
  if (value !== undefined && typeof value !== "boolean") {
    throw new EmployeeAccessError("Safety reviewer must be on or off.", 400);
  }
  const eligible = isSafetyReviewerEligible(role, isActive);
  if (value === true && !eligible) {
    throw new EmployeeAccessError("Only active Managers and Admins can be safety reviewers.", 400);
  }
  return eligible && (value ?? existing);
}

export async function auditSafetyReviewerChange(tx: ScopedTransactionClient, actor: EmployeeAccess, targetId: string, before: boolean, after: boolean) {
  if (before === after) return;
  await recordAuditLog({
    db: tx, module: "employees", entityType: "employee", entityId: targetId,
    action: after ? "grant_safety_reviewer" : "revoke_safety_reviewer",
    description: after ? "Granted safety reviewer access." : "Removed safety reviewer access.",
    before: { isSafetyReviewer: before }, after: { isSafetyReviewer: after },
    actor: { id: actor.id, name: actor.fullName, role: actor.role }
  });
}

/** Spec 3.3 rule 5 and item 4: role change, deactivation, reactivation, removal, leaving and denial write AuditLog. */
export async function auditMembershipChange(
  tx: ScopedTransactionClient,
  actor: EmployeeAccess,
  target: EmployeeAccess,
  next: { role: UserRole; isActive: boolean } | "delete" | "leave" | "deny"
) {
  const entry = (action: string, description: string, before: Record<string, unknown>, after: Record<string, unknown>) => recordAuditLog({
    db: tx, module: "employees", entityType: "employee", entityId: target.id, action, description, before, after,
    actor: { id: actor.id, name: actor.fullName, role: actor.role }
  });
  if (next === "delete") {
    await entry("remove_member", `Removed ${target.fullName}.`, { role: target.role, isActive: target.isActive, status: "ACTIVE" }, { status: "REMOVED", isActive: false });
    return;
  }
  if (next === "leave") {
    await entry("leave_company", `${target.fullName} left the company.`, { role: target.role, isActive: target.isActive, status: "ACTIVE" }, { status: "REMOVED", isActive: false });
    return;
  }
  if (next === "deny") {
    await entry("membership_denied", `Denied ${target.fullName}'s request to join.`, { role: target.role, status: "PENDING" }, { status: "REMOVED" });
    return;
  }
  if (next.role !== target.role) {
    await entry("change_role", `Changed ${target.fullName} from ${target.role.toLowerCase()} to ${next.role.toLowerCase()}.`, { role: target.role }, { role: next.role });
  }
  if (next.isActive !== target.isActive) {
    await entry(next.isActive ? "reactivate_member" : "deactivate_member", `${next.isActive ? "Reactivated" : "Deactivated"} ${target.fullName}.`, { isActive: target.isActive }, { isActive: next.isActive });
  }
}
