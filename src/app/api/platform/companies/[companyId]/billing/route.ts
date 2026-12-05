import { NextResponse, type NextRequest } from "next/server";

import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { setBillingProvider } from "@/lib/billing/provider";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { manualBillingProvider } from "@/lib/plans/company-plans";
import { isPlatformAdmin } from "@/lib/plans/platform-admin";

setBillingProvider(manualBillingProvider);

export const POST = async (request: NextRequest, context: { params: Promise<{ companyId: string }> }) => {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireSignedInAccount(request, { verifiedEmail: true });
  if (!auth.ok) return auth.response;
  if (!isPlatformAdmin(auth.accountId)) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const { companyId } = await context.params;
  if (!companyId) return NextResponse.json({ message: "Missing company." }, { status: 400 });
  const body = await request.json().catch(() => null);
  const action = body?.action;
  try {
    if (action === "mark_paid") await manualBillingProvider.onPaymentReceived(companyId);
    else if (action === "mark_unpaid") await manualBillingProvider.onPaymentFailedOrLapsed(companyId);
    else return NextResponse.json({ message: "action must be mark_paid or mark_unpaid." }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not update billing state.";
    return NextResponse.json({ message }, { status: 400 });
  }
};
