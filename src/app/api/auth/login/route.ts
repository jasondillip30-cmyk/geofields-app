import { compare } from "bcryptjs";
import { NextResponse } from "next/server";

import { AuthConfigurationError } from "@/lib/auth/secret";
import { signSessionToken, setSessionCookie } from "@/lib/auth/session";
import { normalizeCompanyCode } from "@/lib/company-code";
import { bindRequestCompany, enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import { unscopedPrisma } from "@/lib/db/unscoped";
import { prisma } from "@/lib/prisma";

// Compared against when the company or user is unknown, so timing does not reveal which part was wrong.
// A fixed bcrypt hash (cost 10, same as stored passwords) of a random string that was thrown away: it
// never matches, and there is nothing to compute on the first miss (Sentinel P2 F2: a lazily built
// dummy hash made the first miss after a cold start take one extra hash).
const DUMMY_PASSWORD_HASH = "$2b$10$97QZOjoAZx3DTZqVAcoV7uqNymJG4waA1orgqJt3fh/G5yF3jj7AK";
const INVALID = "Invalid company code, email or password."; // spec 3.1: one message for every failure

async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!email || !password) {
    return NextResponse.json({ message: "Email and password are required." }, { status: 400 });
  }

  // Company first (spec 3.1, Jason 12:45: company code + email + password). The code is required: a missing,
  // empty, whitespace-only, malformed or non-string code fails like an unknown one (same 401, same dummy compare).
  const companyCode = typeof body?.companyCode === "string" ? normalizeCompanyCode(body.companyCode) : null;
  const company = companyCode
    ? await unscopedPrisma.company.findUnique({ where: { code: companyCode }, select: { id: true, status: true } }) // unscoped: no company yet
    : null;
  if (company?.status === "ACTIVE") bindRequestCompany(company.id);
  // Lock / suspension states get their own handling in phase 3; until then only ACTIVE companies sign in.
  const user = company && company.status === "ACTIVE"
    ? await prisma.user.findUnique({ where: { companyId_email: { companyId: company.id, email } } }) // scoped to that company
    : null;

  if (!user || !user.isActive) {
    await compare(password, DUMMY_PASSWORD_HASH);
    return NextResponse.json({ message: INVALID }, { status: 401 });
  }

  const passwordMatches = await compare(password, user.passwordHash);
  if (!passwordMatches) {
    return NextResponse.json({ message: INVALID }, { status: 401 });
  }

  let token: string;
  try {
    token = await signSessionToken({
      userId: user.id,
      email: user.email,
      name: user.fullName,
      role: user.role,
      companyId: user.companyId,
      sv: user.sessionVersion
    });
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return NextResponse.json(
        { message: "Server auth configuration error: missing AUTH_SECRET." },
        { status: 500 }
      );
    }
    throw error;
  }

  const response = NextResponse.json({
    user: {
      id: user.id,
      name: user.fullName,
      email: user.email,
      role: user.role
    }
  });

  setSessionCookie(response, token);
  return response;
}

export const POST = withCompanyRequest(handlePOST);
