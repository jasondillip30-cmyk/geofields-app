import { NextResponse, type NextRequest } from "next/server";
import { resolveActiveSession } from "@/lib/auth/active-session";
import { getSessionFromRequest } from "@/lib/auth/session";
import { enterRequestCompanyContext } from "@/lib/db/company-context";
import { prisma } from "@/lib/prisma";
import { isSafetyReviewerEligible } from "@/lib/safety-incident-policy";
import { isActiveMember } from "@/lib/auth/member-rules";
import { assertCompanyWritable } from "@/lib/plans/assert-company-writable";

export const safetyResponse = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export class SafetyInputError extends Error {
  constructor(message: string, public status = 400, public code?: string) { super(message); }
}

export function safetyFailure(error: unknown) {
  return error instanceof SafetyInputError
    ? safetyResponse({ message: error.message, ...(error.code ? { code: error.code } : {}) }, error.status)
    : safetyResponse({ message: "The safety record could not be saved or loaded. Try again." }, 500);
}

export async function safetyActor(request: NextRequest) {
  enterRequestCompanyContext(); // first, synchronous statement: request company context for the caller
  // The DB re-check binds the context to the user's company; inactive keeps its 403.
  const active = await resolveActiveSession(await getSessionFromRequest(request));
  if (active.status === "inactive") throw new SafetyInputError("This account is not active.", 403);
  if (active.status === "company_inactive") throw new SafetyInputError("This company account is not active.", 403);
  if (active.status === "needs_2fa_enrollment") throw new SafetyInputError("Set up your authenticator app to continue.", 403);
  if (active.status !== "active") throw new SafetyInputError("Sign in to continue.", 401);
  const session = active.session;
  const writable = await assertCompanyWritable(request, session.companyId);
  if (!writable.ok) {
    const body = (await writable.response.clone().json().catch(() => null)) as { message?: string; code?: string } | null;
    throw new SafetyInputError(body?.message ?? "This company is read-only.", writable.response.status, body?.code);
  }
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, role: true, isActive: true, status: true, isSafetyReviewer: true, fullName: true }
  });
  if (!isActiveMember(user)) throw new SafetyInputError("This account is not active.", 403);
  return {
    id: user.id,
    name: user.fullName,
    role: user.role,
    canCoordinate: user.role === "OFFICE",
    canReview: user.isSafetyReviewer && isSafetyReviewerEligible(user.role, user.isActive)
  };
}

export async function safetyBody(request: NextRequest) {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new SafetyInputError("Enter the report details.");
  return body as Record<string, unknown>;
}

export function safetyText(value: unknown, label: string, max: number, required = false): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length > max || (required && !text)) {
    throw new SafetyInputError(`Enter ${label} (${max} characters or fewer).`);
  }
  return text;
}

export function safetyDate(value: unknown, label: string, dateOnly = false) {
  const text = safetyText(value, label, 35, true);
  const pattern = dateOnly ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  const date = new Date(dateOnly ? text + "T00:00:00.000Z" : text);
  if (!pattern.test(text) || !Number.isFinite(date.getTime()) ||
      (dateOnly ? date.toISOString().slice(0, 10) : date.toISOString()) !== text) {
    throw new SafetyInputError(`Enter a valid ${label}.`);
  }
  return date;
}
