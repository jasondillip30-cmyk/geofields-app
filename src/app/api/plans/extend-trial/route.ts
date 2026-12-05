import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { planRouteError } from "@/lib/plans/access";
import { extendCompanyTrial } from "@/lib/plans/company-plans";
import { requirePlatformAdmin } from "@/lib/plans/platform-admin";

async function handlePOST(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requirePlatformAdmin(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const companyId = typeof body?.companyId === "string" ? body.companyId.trim() : "";
  if (!companyId) return NextResponse.json({ message: "Missing company." }, { status: 400 });
  try {
    const row = await extendCompanyTrial(companyId, { id: auth.accountId, name: auth.name });
    return NextResponse.json({ data: row });
  } catch (error) {
    const { message, status } = planRouteError(error, "Could not extend the trial.");
    return NextResponse.json({ message }, { status });
  }
}

export const POST = withCompanyRequest(handlePOST);
