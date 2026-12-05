// GET compact plan/trial/pilot status for any signed-in member (banner and Pilot badge).
import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { requireActiveApiSession } from "@/lib/auth/api-guard";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { companyAccess } from "@/lib/plans/access";
import { loadCompanyPlan } from "@/lib/plans/company-plans";

async function handleGET(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireActiveApiSession(request);
  if (!auth.ok) return auth.response;
  const now = new Date();
  const row = await loadCompanyPlan(auth.session.companyId, now);
  const access = companyAccess(row, now, true);
  return NextResponse.json({
    data: {
      kind: access.kind,
      reason: "reason" in access ? access.reason : null,
      endsAt: "endsAt" in access ? access.endsAt : null
    }
  });
}

export const GET = withCompanyRequest(handleGET);
