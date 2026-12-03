import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { sessionVersionBump } from "@/lib/auth/session-version";
import { parseMemberRole, roleOfferedInCompany } from "@/lib/auth/member-rules";
import { assertEmployeeChangeAllowed, assertLastAdminKept, auditMembershipChange, auditSafetyReviewerChange, EmployeeAccessError, employeeAccessFailure, lockEmployeeAccess, resolveSafetyReviewerFlag } from "@/lib/employee-reviewer-access";
import { prisma } from "@/lib/prisma";
import { requireCompanyId, withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.3 rules 2-5 and section 10 item 6: no password or email edits here (sign-in uses the person's own
// account); role and active changes follow rule 2, nobody changes their own (rule 3), the last ACTIVE Admin stays
// (rule 4, rows locked in lockEmployeeAccess), and changes bump the membership sessionVersion and are audited (rule 5).

type ProfileKey = "phone" | "title" | "profileImageUrl" | "currentAssignment";

/** Left out: unchanged. A string: trimmed. Anything else (null): cleared. */
function profileField(body: Record<string, unknown> | null, key: ProfileKey): Partial<Record<ProfileKey, string | null>> {
  if (!body || body[key] === undefined) return {};
  const value = body[key];
  return { [key]: typeof value === "string" ? value.trim() : null };
}

async function handlePUT(
  request: NextRequest,
  { params }: { params: Promise<{ employeeId: string }> }
) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) {
    return auth.response;
  }

  const { employeeId } = await params;
  const body = await request.json().catch(() => null);
  const fullName = typeof body?.fullName === "string" ? body.fullName.trim() : "";

  if (!fullName) {
    return NextResponse.json({ message: "fullName is required." }, { status: 400 });
  }

  // Sentinel should-fix 1 (finding 4): sign-in checks the person's Account password, so writing User.passwordHash
  // here would look like a reset while the old password still worked. Refused until account password reset exists.
  if (body?.password !== undefined && body?.password !== null && body?.password !== "") {
    return NextResponse.json({ message: "Passwords cannot be changed here. The person resets their own password from the sign-in page." }, { status: 400 });
  }

  const role = body?.role === undefined ? null : parseMemberRole(body.role);
  if (body?.role !== undefined && (!role || !roleOfferedInCompany(role, requireCompanyId("employee edit")))) {
    return NextResponse.json({ message: "Choose a role." }, { status: 400 });
  }
  try {
    const updated = await prisma.$transaction(async (tx) => {
      const { actor, target, activeAdminIds } = await lockEmployeeAccess(tx, auth.session.userId, employeeId);
      if (!target) throw new EmployeeAccessError("Employee not found.", 404);
      // Sentinel B2-02: a PENDING (or REMOVED) membership is changed by approval, not here (an edit would flip
      // isActive back on and put a not-yet-approved person into pickers).
      if (target.status !== "ACTIVE") throw new EmployeeAccessError("This person has not been approved yet. Approve them first.", 409);
      const nextRole = role ?? target.role;
      // Sentinel B2-10: a field the request leaves out keeps its current value (a partial PUT never deactivates
      // someone or blanks their profile by omission).
      const isActive = body?.isActive === undefined ? target.isActive : body.isActive !== false;
      const isSafetyReviewer = resolveSafetyReviewerFlag(body?.isSafetyReviewer, nextRole, isActive, target.isSafetyReviewer);
      assertEmployeeChangeAllowed(actor, target, { role: nextRole, isActive, isSafetyReviewer, passwordChanged: false });
      assertLastAdminKept(activeAdminIds, target, { role: nextRole, isActive });
      const roleRef = nextRole === target.role ? undefined : await tx.role.findUnique({ where: { name: nextRole } });
      const employee = await tx.user.update({
        where: { id: employeeId },
        data: {
          fullName,
          ...(roleRef === undefined ? {} : { role: nextRole, roleId: roleRef?.id ?? null }),
          ...profileField(body, "phone"),
          ...profileField(body, "title"),
          ...profileField(body, "profileImageUrl"),
          ...profileField(body, "currentAssignment"),
          isActive,
          isSafetyReviewer,
          // Spec 3.2/3.3: role change and (de)activation end that user's sessions.
          ...sessionVersionBump({ roleChanged: nextRole !== target.role, activeChanged: isActive !== target.isActive })
        },
        select: {
          id: true,
          fullName: true,
          email: true,
          role: true,
          isActive: true,
          isSafetyReviewer: true,
          phone: true,
          title: true,
          profileImageUrl: true,
          currentAssignment: true
        }
      });
      await auditMembershipChange(tx, actor, target, { role: nextRole, isActive });
      await auditSafetyReviewerChange(tx, actor, employeeId, target.isSafetyReviewer, employee.isSafetyReviewer);
      return employee;
    });
    return NextResponse.json({ data: updated });
  } catch (error) { return employeeAccessFailure(error); }
}

async function handleDELETE(
  request: NextRequest,
  { params }: { params: Promise<{ employeeId: string }> }
) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) {
    return auth.response;
  }

  const { employeeId } = await params;
  try {
    await prisma.$transaction(async (tx) => {
      const { actor, target, activeAdminIds } = await lockEmployeeAccess(tx, auth.session.userId, employeeId);
      if (!target) throw new EmployeeAccessError("Employee not found.", 404);
      assertEmployeeChangeAllowed(actor, target, "delete");
      assertLastAdminKept(activeAdminIds, target, "delete");
      if (target.isSafetyReviewer) throw new EmployeeAccessError("Remove safety reviewer access before deleting this employee.", 409);
      await auditMembershipChange(tx, actor, target, "delete");
      await tx.user.delete({ where: { id: employeeId } });
    });
    return NextResponse.json({ ok: true });
  } catch (error) { return employeeAccessFailure(error); }
}

export const PUT = withCompanyRequest(handlePUT);
export const DELETE = withCompanyRequest(handleDELETE);
