import { NextResponse, type NextRequest } from "next/server";

import { updateCompanyProfile } from "@/lib/auth/accounts/company-create";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { readCompanyProfile } from "@/lib/company-setup/profile";
import { requireCompanyId, withCompanyRequest } from "@/lib/db/company-context";
import { prisma } from "@/lib/prisma";

// Company details after creation (Frankie, Dec 5): Admins of the session company only (settings:manage). GET returns
// the current name, code and profile. PATCH uses the same validation as create (including per-account name uniqueness
// applied to this company's ACTIVE Admins). The company id is taken only from the session, never from the body.
async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  const companyId = requireCompanyId("company profile");
  const company = await prisma.company.findFirst({ where: { id: companyId }, select: { name: true, code: true, settingsJson: true } });
  return NextResponse.json(
    { data: { name: company?.name ?? "", code: company?.code ?? "", profile: readCompanyProfile(company?.settingsJson) } },
    { headers: { "Cache-Control": "no-store" } }
  );
}

async function handlePATCH(request: NextRequest) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const result = await updateCompanyProfile({
    actor: { id: auth.session.userId, name: auth.session.name, role: auth.session.role },
    body
  });
  if (!result.ok) {
    return NextResponse.json({ message: result.message, ...(result.errors ? { errors: result.errors } : {}) }, { status: result.status });
  }
  return NextResponse.json({ data: result });
}

export const GET = withCompanyRequest(handleGET);
export const PATCH = withCompanyRequest(handlePATCH);
