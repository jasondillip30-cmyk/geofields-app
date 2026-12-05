import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { extendCompanyTrial } from "@/lib/plans/company-plans";
import { isPlatformAdmin } from "@/lib/plans/platform-admin";

async function handlePOST(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireSignedInAccount(request, { verifiedEmail: true });
  if (!auth.ok) return auth.response;
  if (!isPlatformAdmin(auth.accountId)) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const body = await request.json().catch(() => null);
  const companyId = typeof body?.companyId === "string" ? body.companyId.trim() : "";
  if (!companyId) return NextResponse.json({ message: "Missing company." }, { status: 400 });
  const name = auth.account?.name ?? auth.company?.name ?? "platform";
  try {
    const row = await extendCompanyTrial(companyId, { id: auth.accountId, name });
    return NextResponse.json({ data: row });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not extend the trial.";
    return NextResponse.json({ message }, { status: 400 });
  }
}

export const POST = withCompanyRequest(handlePOST);
