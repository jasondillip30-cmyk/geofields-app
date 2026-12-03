import type { Prisma, UserRole } from "@prisma/client";
import { NextResponse } from "next/server";
import { recordAuditLog } from "@/lib/audit";
import { isSafetyReviewerEligible } from "@/lib/safety-incident-policy";
import { requireCompanyId } from "@/lib/db/company-context";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";

type EmployeeAccess = { id: string; role: UserRole; isActive: boolean; isSafetyReviewer: boolean; fullName: string };

export class EmployeeAccessError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function employeeAccessFailure(error: unknown) {
  if (error instanceof EmployeeAccessError) return NextResponse.json({ message: error.message }, { status: error.status });
  throw error;
}

export async function lockEmployeeAccess(tx: ScopedTransactionClient, actorId: string, targetId = actorId) {
  const companyId = requireCompanyId("employee access lock");
  const rows = await tx.$queryRaw<EmployeeAccess[]>`
    SELECT "id", "role", "isActive", "isSafetyReviewer", "fullName"
    FROM "User" WHERE "id" IN (${actorId}, ${targetId}) AND "companyId" = ${companyId}
    ORDER BY "id" FOR UPDATE
  `;
  const actor = rows.find(({ id }) => id === actorId);
  if (!actor || !isSafetyReviewerEligible(actor.role, actor.isActive)) {
    throw new EmployeeAccessError("Only active Managers and Admins can manage employee access.", 403);
  }
  return { actor, target: rows.find(({ id }) => id === targetId) };
}

/**
 * Sentinel M2 and Scout F-4: employee management cannot be used to escalate access.
 * Only an Admin creates, promotes, demotes, re-passwords, edits, deactivates or
 * deletes Admin accounts (consistent with "only Admins create Managers");
 * nobody changes their own role; and nobody appoints themselves as a safety reviewer
 * (removing your own flag is fine).
 */
export function assertEmployeeChangeAllowed(
  actor: EmployeeAccess,
  target: EmployeeAccess | null | undefined,
  next: { role: UserRole; isSafetyReviewer: boolean; passwordChanged?: boolean } | "delete"
) {
  if (actor.role !== "ADMIN") {
    if (next === "delete") {
      if (target?.role === "ADMIN") throw new EmployeeAccessError("Only an Admin can remove an Admin account.", 403);
    } else if (next.role === "ADMIN" && target?.role !== "ADMIN") {
      throw new EmployeeAccessError("Only an Admin can create or promote Admin accounts.", 403);
    } else if (target?.role === "ADMIN") {
      throw new EmployeeAccessError("Only an Admin can change or deactivate an Admin account.", 403);
    }
  }
  if (target && next !== "delete" && target.id === actor.id) {
    if (next.role !== target.role) {
      throw new EmployeeAccessError("You cannot change your own role. Ask an Admin.", 403);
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
