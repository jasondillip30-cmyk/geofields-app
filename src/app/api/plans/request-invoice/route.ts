import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { loginClientIp, invoiceRequestThrottleKeys, reserveInvoiceRequest, releaseInvoiceRequest, INVOICE_REQUEST_THROTTLED_MESSAGE } from "@/lib/db/login-throttle";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { isPricedPlanCode, type PlanInterval } from "@/lib/plans/catalog";
import { requestInvoice } from "@/lib/plans/company-plans";
import { planRouteError } from "@/lib/plans/access";

async function handlePOST(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  const keys = invoiceRequestThrottleKeys({ companyId: auth.session.companyId, ip: loginClientIp(request) });
  const allowed = await reserveInvoiceRequest(keys);
  if (!allowed) return NextResponse.json({ message: INVOICE_REQUEST_THROTTLED_MESSAGE }, { status: 429 });
  const body = await request.json().catch(() => null);
  const planCode = typeof body?.planCode === "string" ? body.planCode : "";
  const interval = body?.interval === "annual" ? "annual" : "monthly";
  if (!isPricedPlanCode(planCode)) {
    await releaseInvoiceRequest(keys);
    return NextResponse.json({ message: "Choose a plan to invoice." }, { status: 400 });
  }
  try {
    const row = await requestInvoice(auth.session.companyId, planCode, interval as PlanInterval, { accountId: auth.session.accountId, name: auth.session.name });
    return NextResponse.json({
      data: { id: row.id, message: "We'll contact you to invoice. No payment was taken." }
    }, { status: 201 });
  } catch (error) {
    await releaseInvoiceRequest(keys);
    const { message, status } = planRouteError(error, "Could not record the invoice request.");
    return NextResponse.json({ message }, { status });
  }
}

async function handleGET(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  const { listCompanyInvoiceRequests } = await import("@/lib/plans/company-plans");
  const rows = await listCompanyInvoiceRequests();
  return NextResponse.json({ data: rows });
}

export const POST = withCompanyRequest(handlePOST);
export const GET = withCompanyRequest(handleGET);
