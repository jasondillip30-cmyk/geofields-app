// GET current plan/trial/pilot state and the catalog. 404 when ENABLE_COMPANY_PLANS is off.
import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { companyAccess, countdownForUser, daysLeftFrom } from "@/lib/plans/access";
import { PLAN_CATALOG, annualPriceUsd } from "@/lib/plans/catalog";
import { loadCompanyPlan } from "@/lib/plans/company-plans";

async function handleGET(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  const now = new Date();
  const row = await loadCompanyPlan(auth.session.companyId, now);
  const access = companyAccess(row, now, true);
  const countdown = countdownForUser(access);
  return NextResponse.json({
    data: {
      access,
      daysLeft: daysLeftFrom(access, now),
      countdownVisible: countdown.visibleToUsers,
      endsAt: countdown.endsAt,
      plan: row,
      catalog: PLAN_CATALOG.filter((p) => p.code !== "pilot").map((p) => ({
        ...p,
        annualUsd: annualPriceUsd(p.monthlyUsd)
      }))
    }
  });
}

export const GET = withCompanyRequest(handleGET);
