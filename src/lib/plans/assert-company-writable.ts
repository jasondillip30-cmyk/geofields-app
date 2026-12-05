import { NextResponse, type NextRequest } from "next/server";

import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { evaluateWrite } from "@/lib/plans/access";
import { loadCompanyPlan } from "@/lib/plans/company-plans";

/** Central write gate: used by the API session guards. Flag OFF = no-op. SUSPENDED stays refused. */
export async function assertCompanyWritable(request: NextRequest, companyId: string) {
  if (!isCompanyPlansEnabled()) return { ok: true as const };
  const url = new URL(request.url);
  const row = await loadCompanyPlan(companyId);
  const decision = evaluateWrite(row, new Date(), true, request.method, url.pathname);
  if (decision.ok) return { ok: true as const };
  return {
    ok: false as const,
    response: NextResponse.json({ message: decision.message, code: decision.code }, { status: decision.status })
  };
}

/** Returns the refusal Response, or null when the company may write. */
export async function refuseUnlessCompanyWritable(request: NextRequest, companyId: string) {
  const decision = await assertCompanyWritable(request, companyId);
  return decision.ok ? null : decision.response;
}
