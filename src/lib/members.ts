// Membership approval (spec 3.3 item 3): PENDING -> ACTIVE by an Admin or Manager of the same company, final role
// within rule 2. Scoped client (company forced), actor and target row-locked like the employee routes.
import { recordAuditLog } from "@/lib/audit";
import { canGrantRole, parseMemberRole } from "@/lib/auth/member-rules";
import { sessionVersionBump } from "@/lib/auth/session-version";
import { requireCompanyId } from "@/lib/db/company-context";
import { EmployeeAccessError, lockEmployeeAccess } from "@/lib/employee-reviewer-access";
import { prisma } from "@/lib/prisma";

export async function approveMembership(actorId: string, membershipId: string, requestedRole: unknown) {
  return prisma.$transaction(async (tx) => {
    const { actor, target } = await lockEmployeeAccess(tx, actorId, membershipId);
    if (!target || target.id === actor.id) throw new EmployeeAccessError("Member not found.", 404);
    const row = await tx.user.findFirst({ where: { id: target.id }, select: { status: true } });
    if (row?.status !== "PENDING") throw new EmployeeAccessError("This person is not waiting for approval.", 409);
    const role = requestedRole === undefined || requestedRole === null ? target.role : parseMemberRole(requestedRole);
    if (!role) throw new EmployeeAccessError("Choose a role.", 400);
    if (!canGrantRole(actor.role, role, requireCompanyId("approveMembership"))) throw new EmployeeAccessError("You cannot approve someone with this role.", 403);
    const roleRef = await tx.role.findUnique({ where: { name: role }, select: { id: true } });
    const updated = await tx.user.update({
      where: { id: target.id },
      // Sentinel B2-02: PENDING members are created inactive; approval activates them.
      data: { status: "ACTIVE", isActive: true, role, roleId: roleRef?.id ?? null, ...sessionVersionBump({ roleChanged: role !== target.role, activeChanged: true }) },
      select: { id: true, fullName: true, role: true, status: true }
    });
    await recordAuditLog({
      db: tx, module: "employees", entityType: "employee", entityId: target.id, action: "membership_approved",
      description: `Approved as ${role.toLowerCase()}.`, before: { status: "PENDING", role: target.role }, after: { status: "ACTIVE", role },
      actor: { id: actor.id, name: actor.fullName, role: actor.role }
    });
    return updated;
  });
}
