import { NextResponse, type NextRequest } from "next/server";

import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { listOpenInvoiceRequests } from "@/lib/plans/company-plans";
import { isPlatformAdmin } from "@/lib/plans/platform-admin";

export const GET = async (request: NextRequest) => {
  if (!isCompanyPlansEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireSignedInAccount(request, { verifiedEmail: true });
  if (!auth.ok) return auth.response;
  if (!isPlatformAdmin(auth.accountId)) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const rows = await listOpenInvoiceRequests();
  return NextResponse.json({
    data: rows.map((row) => ({
      id: row.id,
      companyId: row.companyId,
      companyName: row.company.name,
      companyCode: row.company.code,
      companyStatus: row.company.status,
      planCode: row.planCode,
      planInterval: row.planInterval,
      requestedByName: row.requestedByName,
      createdAt: row.createdAt
    }))
  });
};
