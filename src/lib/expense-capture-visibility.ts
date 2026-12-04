// Product call (Dec 4): expenses:manual is a CAPTURE permission, not a cost permission. With costs OFF a user may still submit a manual
// expense, see their OWN rows (amount, receipt, status) and edit or delete their own row while it is pending (DRAFT or SUBMITTED).
// Lists of other people's rows, totals, analytics, approvals and margins stay hidden.
import type { EntryApprovalStatus } from "@prisma/client";

export const HIDDEN_EXPENSE = { message: "Expense not found." } as const;
export const isOwnExpense = (row: { enteredByUserId: string | null }, userId: string) => row.enteredByUserId === userId;
export const isPendingExpense = (status: EntryApprovalStatus) => status === "DRAFT" || status === "SUBMITTED";
/** With costs OFF: only the caller's own row, and (for a change) only while it is pending. */
export function costsOffExpenseAccess(row: { enteredByUserId: string | null; approvalStatus: EntryApprovalStatus }, userId: string, change: boolean) {
  if (!isOwnExpense(row, userId)) return "not-found" as const;
  if (change && !isPendingExpense(row.approvalStatus)) return "locked" as const;
  return "ok" as const;
}
