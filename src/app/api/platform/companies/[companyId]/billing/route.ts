import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { setBillingProvider } from "@/lib/billing/provider";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { planRouteError } from "@/lib/plans/access";
import { manualBillingProvider } from "@/lib/plans/company-plans";
import { requirePlatformAdmin } from "@/lib/plans/platform-admin";

setBillingProvider(manualBillingProvider);

async function handlePOST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requirePlatformAdmin(request);
  if (!auth.ok) return auth.response;
  const { companyId } = await context.params;
  if (!companyId) return NextResponse.json({ message: "Missing company." }, { status: 400 });
  const body = await request.json().catch(() => null);
  const action = body?.action;
  const planCode = typeof body?.planCode === "string" ? body.planCode : undefined;
  const actor = { accountId: auth.accountId, name: auth.name, planCode };
  try {
    if (action === "mark_paid") await manualBillingProvider.onPaymentReceived(companyId, actor);
    else if (action === "mark_unpaid") await manualBillingProvider.onPaymentFailedOrLapsed(companyId, actor);
    else return NextResponse.json({ message: "action must be mark_paid or mark_unpaid." }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const { message, status } = planRouteError(error, "Could not update billing state.");
    return NextResponse.json({ message }, { status });
  }
}

export const POST = withCompanyRequest(handlePOST);
