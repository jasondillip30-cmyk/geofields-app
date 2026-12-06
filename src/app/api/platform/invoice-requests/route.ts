import { NextResponse, type NextRequest } from "next/server";

import { withCompanyRequest } from "@/lib/db/company-context";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { listOpenInvoiceRequests } from "@/lib/plans/company-plans";
import { requirePlatformAdmin } from "@/lib/plans/platform-admin";

async function handleGET(request: NextRequest) {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requirePlatformAdmin(request);
  if (!auth.ok) return auth.response;
  const rows = await listOpenInvoiceRequests();
  return NextResponse.json({
    data: rows.map((row) => ({
      id: row.id,
      companyId: row.companyId,
      companyName: row.company.name,
      companyCode: row.company.code,
      companyStatus: row.company.status,
      companyPlanCode: row.company.planCode,
      planCode: row.planCode,
      planInterval: row.planInterval,
      requestedByName: row.requestedByName,
      createdAt: row.createdAt
    }))
  });
}

export const GET = withCompanyRequest(handleGET);
