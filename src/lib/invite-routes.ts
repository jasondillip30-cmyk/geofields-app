// Shared bits of the invite / join-link / member routes (route files may only export handlers).
import { NextResponse } from "next/server";

import type { AuthSession } from "@/lib/auth/session-types";
import { InviteRuleError, type InviteActor } from "@/lib/invites";

export const inviteActor = (session: AuthSession): InviteActor => ({ membershipId: session.userId, role: session.role, name: session.name });

export function inviteRuleFailure(error: unknown) {
  if (error instanceof InviteRuleError) return NextResponse.json({ message: error.message, ...error.details }, { status: error.status });
  throw error;
}
