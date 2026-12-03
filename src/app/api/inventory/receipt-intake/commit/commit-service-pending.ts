import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { parseReceiptSubmissionPayload } from "@/lib/receipt-intake-submission";
import {
  parsePurchaseRequisitionPayload,
  PURCHASE_REQUISITION_REPORT_TYPE
} from "@/lib/requisition-workflow";

import { RECEIPT_SUBMISSION_REPORT_TYPE } from "./commit-types";
import { requireCompanyId } from "@/lib/db/company-context";
import type { ScopedInput } from "@/lib/db/scoped-prisma";

function isPendingSubmission(payloadJson: string, requisitionId?: string) {
  const submission = parseReceiptSubmissionPayload(payloadJson);
  return submission?.status === "SUBMITTED" && submission.submissionStatus === "PENDING_REVIEW" &&
    (!requisitionId || submission.draft.requisitionId === requisitionId);
}

export async function createPendingServiceSubmission(
  requisitionId: string,
  data: ScopedInput<Prisma.SummaryReportUncheckedCreateInput>
): Promise<{ id: string } | { message: string }> {
  return prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<Array<{ payloadJson: string }>>`
      SELECT "payloadJson" FROM "SummaryReport"
      WHERE id = ${requisitionId} AND "reportType" = ${PURCHASE_REQUISITION_REPORT_TYPE} AND "companyId" = ${requireCompanyId("requisition lock")}
      FOR UPDATE`;
    const requisition = parsePurchaseRequisitionPayload(locked?.payloadJson ?? null);
    if (requisition?.payload.type !== "PROJECT_SERVICE" || requisition.payload.status !== "APPROVED") {
      return { message: "Only approved requisitions can proceed to purchase and receipt posting." };
    }

    const { purchase } = requisition.payload;
    const linkedSubmission = purchase.receiptSubmissionId
      ? await tx.summaryReport.findFirst({
          where: { id: purchase.receiptSubmissionId, reportType: RECEIPT_SUBMISSION_REPORT_TYPE },
          select: { payloadJson: true }
        })
      : null;
    const alreadyPending = linkedSubmission && isPendingSubmission(linkedSubmission.payloadJson);
    // Submissions created before the requisition recorded the submission ID still block a second post.
    const legacySubmissions = alreadyPending ? [] : await tx.summaryReport.findMany({
      where: { reportType: RECEIPT_SUBMISSION_REPORT_TYPE, payloadJson: { contains: requisitionId } },
      select: { payloadJson: true }
    });
    if (alreadyPending || legacySubmissions.some((row) => isPendingSubmission(row.payloadJson, requisitionId))) {
      return { message: "This invoice is already waiting for a Manager to finalize. It is not a cost until they do." };
    }

    const submission = await tx.summaryReport.create({ data, select: { id: true } });
    await tx.summaryReport.update({
      where: { id: requisitionId },
      data: {
        payloadJson: JSON.stringify({
          ...requisition.sourcePayload,
          purchase: { ...purchase, receiptSubmissionId: submission.id }
        })
      }
    });
    return submission;
  });
}

// Q11 F-5: one pending receipt per purchase request. A second submission for the same request
// while the first is still waiting for review is refused instead of filling the review queue.
export async function createPendingRequisitionSubmission(
  requisitionId: string,
  data: ScopedInput<Prisma.SummaryReportUncheckedCreateInput>
): Promise<{ id: string } | { message: string }> {
  return prisma.$transaction(async (tx) => {
    // Lock the request row so two concurrent submits cannot both pass the check.
    await tx.$queryRaw`
      SELECT id FROM "SummaryReport"
      WHERE id = ${requisitionId} AND "reportType" = ${PURCHASE_REQUISITION_REPORT_TYPE} AND "companyId" = ${requireCompanyId("requisition lock")}
      FOR UPDATE`;
    const existing = await tx.summaryReport.findMany({
      where: { reportType: RECEIPT_SUBMISSION_REPORT_TYPE, payloadJson: { contains: requisitionId } },
      select: { payloadJson: true }
    });
    if (existing.some((row) => isPendingSubmission(row.payloadJson, requisitionId))) {
      return { message: "A receipt for this purchase request is already waiting for review. Finish or reject that one first." };
    }
    return tx.summaryReport.create({ data, select: { id: true } });
  });
}

export async function releasePendingServiceSubmission(submissionId: string, draft: Record<string, unknown>) {
  const requisitionId = typeof draft.requisitionId === "string" ? draft.requisitionId : "";
  if (!requisitionId) return;
  await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<Array<{ payloadJson: string }>>`
      SELECT "payloadJson" FROM "SummaryReport"
      WHERE id = ${requisitionId} AND "reportType" = ${PURCHASE_REQUISITION_REPORT_TYPE} AND "companyId" = ${requireCompanyId("requisition lock")}
      FOR UPDATE`;
    const requisition = parsePurchaseRequisitionPayload(locked?.payloadJson ?? null);
    if (requisition?.payload.type !== "PROJECT_SERVICE") return;
    if (requisition.payload.purchase.receiptSubmissionId !== submissionId) return;
    if (requisition.payload.purchase.postedAt) return;
    await tx.summaryReport.update({
      where: { id: requisitionId },
      data: {
        payloadJson: JSON.stringify({
          ...requisition.sourcePayload,
          purchase: { ...requisition.payload.purchase, receiptSubmissionId: null }
        })
      }
    });
  });
}
