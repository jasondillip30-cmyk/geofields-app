import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { extendCompanyTrial } from "@/lib/plans/company-plans";

async function handlePOST(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  try {
    const row = await extendCompanyTrial(auth.session.companyId, { id: auth.session.userId, name: auth.session.name });
    return NextResponse.json({ data: row });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not extend the trial.";
    return NextResponse.json({ message }, { status: 400 });
  }
}

export const POST = withCompanyRequest(handlePOST);
