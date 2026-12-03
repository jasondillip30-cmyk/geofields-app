import type { IntakeAllocationStatus, NoticeTone, ReviewState } from "./receipt-intake-panel-types";
import { formatCurrency } from "@/lib/utils";

export function resolveReceiptCommitNotice({
  receipt,
  movementCount,
  totalValue,
  allocationStatus,
  allocationMessage,
  outcomeReasons,
  auto
}: {
  receipt: Pick<ReviewState, "receiptClassification" | "receiptPurpose" | "requisitionType">;
  movementCount: number;
  totalValue: number;
  allocationStatus: IntakeAllocationStatus;
  allocationMessage: string;
  outcomeReasons: string[];
  auto: boolean;
}): { tone: NoticeTone; message: string | null } {
  if (movementCount === 0) {
    if (
      receipt.receiptClassification === "EXPENSE_ONLY" ||
      receipt.receiptPurpose === "BUSINESS_EXPENSE_ONLY" ||
      receipt.requisitionType === "PROJECT_SERVICE"
    ) {
      return { tone: "SUCCESS", message: null };
    }
    return {
      tone: "WARNING",
      message:
        outcomeReasons[0] ||
        "Receipt saved as evidence only. No stock-in movement was created because all lines were set to evidence-only or skipped."
    };
  }

  const movementSummary = `${movementCount} stock-in movement(s) created (${formatCurrency(totalValue)}).`;
  if (allocationStatus === "UNALLOCATED") {
    return {
      tone: "WARNING",
      message: `${allocationMessage || "Saved with missing project/client context"} ${movementSummary} You can complete linkage later.`
    };
  }
  if (allocationStatus === "PARTIALLY_ALLOCATED") {
    return {
      tone: "WARNING",
      message: `${allocationMessage || "Saved with partial project/client context"} ${movementSummary}`
    };
  }
  return {
    tone: "SUCCESS",
    message: `${auto ? "Saved automatically." : "Saved to inventory."} ${movementSummary}`
  };
}
