import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { planRouteError } from "@/lib/plans/access";
import { startCompanyTrial } from "@/lib/plans/company-plans";
import { isPricedPlanCode, type PlanInterval } from "@/lib/plans/catalog";

async function handlePOST(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const planCode = typeof body?.planCode === "string" ? body.planCode : "";
  const interval = body?.interval === "annual" ? "annual" : "monthly";
  if (!isPricedPlanCode(planCode)) return NextResponse.json({ message: "Choose a plan." }, { status: 400 });
  try {
    const row = await startCompanyTrial(auth.session.companyId, planCode, interval as PlanInterval, { id: auth.session.userId, name: auth.session.name });
    return NextResponse.json({ data: row }, { status: 201 });
  } catch (error) {
    const { message, status } = planRouteError(error, "Could not start the trial.");
    return NextResponse.json({ message }, { status });
  }
}

export const POST = withCompanyRequest(handlePOST);
