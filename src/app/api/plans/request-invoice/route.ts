import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { isPricedPlanCode, type PlanInterval } from "@/lib/plans/catalog";
import { requestInvoice } from "@/lib/plans/company-plans";

async function handlePOST(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const planCode = typeof body?.planCode === "string" ? body.planCode : "";
  const interval = body?.interval === "annual" ? "annual" : "monthly";
  if (!isPricedPlanCode(planCode)) return NextResponse.json({ message: "Choose a plan to invoice." }, { status: 400 });
  try {
    const row = await requestInvoice(auth.session.companyId, planCode, interval as PlanInterval, { accountId: auth.session.accountId, name: auth.session.name });
    return NextResponse.json({
      data: { id: row.id, message: "We'll contact you to invoice. No payment was taken." }
    }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not record the invoice request.";
    return NextResponse.json({ message }, { status: 400 });
  }
}

export const POST = withCompanyRequest(handlePOST);
