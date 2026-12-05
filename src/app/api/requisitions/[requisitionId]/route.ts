import { NextResponse, type NextRequest } from "next/server";

import { canSeeCosts } from "@/lib/cost-visibility-server";
import { redactRequisitionMoney } from "@/lib/cost-visibility-requisitions";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { isRequisitionTypeAllowedForRole } from "@/lib/auth/requisition-access";
import { parsePurchaseRequisitionPayload, PURCHASE_REQUISITION_REPORT_TYPE } from "@/lib/requisition-workflow";
import { prisma } from "@/lib/prisma";
import { withCompanyRequest } from "@/lib/db/company-context";

export const runtime = "nodejs";

async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ requisitionId: string }> }
) {
  const auth = await requireApiPermission(request, "requisitions:view");
  if (!auth.ok) {
    return auth.response;
  }
  const costsVisible = await canSeeCosts(auth.session.role);

  const { requisitionId } = await params;
  if (!requisitionId) {
    return NextResponse.json({ message: "Requisition ID is required." }, { status: 400 });
  }

  const row = await prisma.summaryReport.findUnique({
    where: { id: requisitionId }
  });
  if (!row || row.reportType !== PURCHASE_REQUISITION_REPORT_TYPE) {
    return NextResponse.json({ message: "Requisition not found." }, { status: 404 });
  }

  const parsed = parsePurchaseRequisitionPayload(row.payloadJson);
  if (!parsed) {
    return NextResponse.json({ message: "Requisition payload is invalid." }, { status: 422 });
  }
  if (!isRequisitionTypeAllowedForRole(auth.session.role, parsed.payload.type)) {
    return NextResponse.json({ message: "Requisition not found." }, { status: 404 });
  }

  return NextResponse.json({
    data: redactRequisitionMoney(
      {
        id: row.id,
        reportDate: row.reportDate.toISOString(),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        ...parsed.payload
      },
      { costsVisible: costsVisible, userId: auth.session.userId }
    )
  });
}

export const GET = withCompanyRequest(handleGET);
