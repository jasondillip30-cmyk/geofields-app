// GF-7: extra checks when a receipt is posted against an approved PROJECT_SERVICE request.
// A service invoice is expense-only: it never adds or removes stock, needs the invoice file,
// a supplier, the invoice date and an actual amount, and cannot post to a closed project.
import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { unclosedProjectWhere } from "@/lib/project-status-policy";
import { privateReceiptUrlPrefix } from "@/lib/private-receipt-storage";
import { isReceiptDate } from "@/lib/receipt-currency";
import {
  mapRequisitionToReceiptPurpose,
  type PurchaseRequisitionPayload
} from "@/lib/requisition-workflow";
import {
  canRaiseOrPostServiceRequisition,
  isServiceRigRequired,
  serviceExpenseCategory,
  serviceTypeLabel
} from "@/lib/service-requisition";
import type { IntakeLinePayload, ReceiptPurpose } from "./commit-types";

export interface ServiceExpenseDescriptor {
  category: string;
  subcategory: string;
  requisitionCode: string;
}

function reject(message: string, status = 400) {
  return NextResponse.json({ message }, { status });
}

export async function validateServiceReceiptPost(input: {
  role: string;
  requisition: PurchaseRequisitionPayload;
  receiptPurpose: ReceiptPurpose;
  rawLines: IntakeLinePayload[];
  projectId: string | null;
  rigId: string | null;
  receiptUrl: string;
  receiptDate: unknown;
  supplierName: string;
  originalTotal: number;
}): Promise<{ ok: true; expense: ServiceExpenseDescriptor } | { ok: false; response: NextResponse }> {
  const { requisition } = input;
  if (!canRaiseOrPostServiceRequisition(input.role)) {
    return { ok: false, response: reject("Only Office, Managers and Admins can post a service invoice.", 403) };
  }
  const service = requisition.service;
  if (!service) {
    return { ok: false, response: reject("Linked service request is missing its service details.", 422) };
  }
  if (input.receiptPurpose !== mapRequisitionToReceiptPurpose("PROJECT_SERVICE")) {
    return { ok: false, response: reject("A service invoice is posted as a business expense only.") };
  }
  if (input.rawLines.some((line) => line?.mode === "MATCH" || line?.mode === "NEW" || line?.selectedItemId)) {
    return { ok: false, response: reject("A service request cannot add stock. Remove the inventory lines.") };
  }
  if (!input.projectId) {
    return { ok: false, response: reject("A service invoice must be posted to a project.") };
  }
  if (isServiceRigRequired(service.serviceType) && !input.rigId) {
    return { ok: false, response: reject(`${serviceTypeLabel(service.serviceType)} needs a rig.`) };
  }
  if (!input.receiptUrl.startsWith(privateReceiptUrlPrefix)) {
    return { ok: false, response: reject("Attach the invoice or receipt photo before posting a service cost.") };
  }
  if (!input.supplierName) {
    return { ok: false, response: reject("Enter the supplier on the invoice.") };
  }
  if (!isReceiptDate(input.receiptDate)) {
    return { ok: false, response: reject("Enter the invoice date (YYYY-MM-DD).") };
  }
  if (!(input.originalTotal > 0)) {
    return { ok: false, response: reject("Enter the actual invoice amount. The estimate is not a cost.") };
  }
  const open = await prisma.project.findFirst({
    where: { id: input.projectId, ...unclosedProjectWhere() },
    select: { id: true }
  });
  if (!open) {
    return { ok: false, response: reject("This project is closed and cannot take a new cost.", 409) };
  }
  return {
    ok: true,
    expense: {
      category: serviceExpenseCategory(service.serviceType),
      subcategory: serviceTypeLabel(service.serviceType),
      requisitionCode: requisition.requisitionCode
    }
  };
}
