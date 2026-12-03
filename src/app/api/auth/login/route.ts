import { randomBytes } from "node:crypto";

import { compare, hash } from "bcryptjs";
import { NextResponse } from "next/server";

import { AuthConfigurationError } from "@/lib/auth/secret";
import { signSessionToken, setSessionCookie } from "@/lib/auth/session";
import { normalizeCompanyCode, LEGACY_DEFAULT_COMPANY_CODE } from "@/lib/company-code";
import { bindRequestCompany, enterRequestCompanyContext } from "@/lib/db/company-context";
import { unscopedPrisma } from "@/lib/db/unscoped";
import { prisma } from "@/lib/prisma";

// Compared against when the company or user is unknown, so timing does not reveal which part was wrong.
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= hash(randomBytes(24).toString("hex"), 10));
const INVALID = "Invalid login credentials.";

export async function POST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!email || !password) {
    return NextResponse.json({ message: "Email and password are required." }, { status: 400 });
  }

  // Company first (spec 3.1, Jason 12:45: company code + email + password). TRANSITIONAL: the login form has
  // no company-code field until phase 3, so a request without one means company #1 ("geofields").
  const rawCode = typeof body?.companyCode === "string" && body.companyCode.trim() ? body.companyCode : LEGACY_DEFAULT_COMPANY_CODE;
  const companyCode = normalizeCompanyCode(rawCode);
  const company = companyCode
    ? await unscopedPrisma.company.findUnique({ where: { code: companyCode }, select: { id: true, status: true } }) // unscoped: no company yet
    : null;
  if (company?.status === "ACTIVE") bindRequestCompany(company.id);
  // Lock / suspension states get their own handling in phase 3; until then only ACTIVE companies sign in.
  const user = company && company.status === "ACTIVE"
    ? await prisma.user.findUnique({ where: { companyId_email: { companyId: company.id, email } } }) // scoped to that company
    : null;

  if (!user || !user.isActive) {
    await compare(password, await getDummyHash());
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
