import { NextResponse, type NextRequest } from "next/server";

import { resolveActiveSession } from "@/lib/auth/active-session";
import { canAccess, type Permission } from "@/lib/auth/permissions";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { getSessionFromRequest } from "@/lib/auth/session";
import { enterRequestCompanyContext } from "@/lib/db/company-context";

async function getSafeSession(request: NextRequest) {
  try {
    // Sentinel H2: never trust the token alone. The user must still exist and be
    // active, and permissions use the role stored in the database right now.
    const active = await resolveActiveSession(await getSessionFromRequest(request));
    if (active.status === "inactive") {
      return {
        ok: false as const,
        response: NextResponse.json({ message: "This account is not active." }, { status: 403 })
      };
    }
    if (active.status === "company_inactive") {
      return {
        ok: false as const,
        response: NextResponse.json({ message: "This company account is not active." }, { status: 403 })
      };
    }
    return { ok: true as const, session: active.status === "active" ? active.session : null };
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return {
        ok: false as const,
        response: NextResponse.json(
          { message: "Server auth configuration error: missing AUTH_SECRET." },
          { status: 500 }
        )
      };
    }
    throw error;
  }
}

export async function requireApiPermission(request: NextRequest, permission: Permission) {
  // Multi-company: a fresh request context on the caller, bound to the session company once checked.
  // Must stay the first, synchronous statement (see enterRequestCompanyContext).
  enterRequestCompanyContext();
  const sessionResult = await getSafeSession(request);
  if (!sessionResult.ok) {
    return sessionResult;
  }

  const { session } = sessionResult;

  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    };
  }

  if (!canAccess(session.role, permission)) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { message: `Forbidden: missing required permission '${permission}'.` },
        { status: 403 }
      )
    };
  }

  return { ok: true as const, session };
}

export async function requireAnyApiPermission(
  request: NextRequest,
  permissions: Permission[]
) {
  // Multi-company: a fresh request context on the caller, bound to the session company once checked.
  // Must stay the first, synchronous statement (see enterRequestCompanyContext).
  enterRequestCompanyContext();
  const sessionResult = await getSafeSession(request);
  if (!sessionResult.ok) {
    return sessionResult;
  }

  const { session } = sessionResult;

  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    };
  }

  const hasPermission = permissions.some((permission) => canAccess(session.role, permission));
  if (!hasPermission) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { message: `Forbidden: missing one of required permissions [${permissions.join(", ")}].` },
        { status: 403 }
      )
    };
  }

  return { ok: true as const, session };
}

/** Signed-in, existing, active user (role from the database); no permission check. */
export async function requireActiveApiSession(request: NextRequest) {
  // Multi-company: a fresh request context on the caller, bound to the session company once checked.
  // Must stay the first, synchronous statement (see enterRequestCompanyContext).
  enterRequestCompanyContext();
  const sessionResult = await getSafeSession(request);
  if (!sessionResult.ok) {
    return sessionResult;
  }
  if (!sessionResult.session) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    };
  }
  return { ok: true as const, session: sessionResult.session };
}
