import type { MaybeHiddenMoney } from "@/lib/cost-visibility";
import type { ServiceDetails } from "@/lib/service-requisition";

export interface ServiceRequestRow {
  id: string;
  requisitionCode: string;
  status: "SUBMITTED" | "APPROVED" | "REJECTED" | "PURCHASE_COMPLETED";
  type: string;
  requestedVendorName: string | null;
  notes: string | null;
  service: ServiceDetails | null;
  submittedAt: string;
  submittedBy: { userId: string; name: string; role: string };
  context: { projectId: string | null; rigId: string | null };
  contextLabels: { projectName: string | null; rigCode: string | null };
  totals: { estimatedTotalCost: MaybeHiddenMoney; actualPostedCost: MaybeHiddenMoney };
  approval: { rejectionReason: string | null };
  purchase: { receiptSubmissionId: string | null; expenseId: string | null; postedAt: string | null };
}

export interface ProjectOption {
  id: string;
  name: string;
  clientId: string;
}

export interface RigOption {
  id: string;
  name: string;
}

export async function readServiceApiError(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
  return body?.message || body?.error || fallback;
}
