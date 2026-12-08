import { canAccess, rolePermissionMatrix } from "@/lib/auth/permissions";
import type { UserRole } from "@/lib/types";

/**
 * D-031 pay privacy for expense rows: pay is anonymous. Roles without
 * finance:edit (Office and below) may see pay AMOUNTS and totals, but never the
 * names or rates attached to a pay row. Admin and Manager see everything.
 *
 * A row is pay when its category OR its subcategory is a pay label. The label
 * list matches the export loader's list (feat/post-launch-export,
 * src/lib/pay-visibility.ts PAY_LABEL_LIST) so the two cannot drift.
 */
export const PAY_LABEL_LIST: readonly string[] = [
  "labor",
  "labour",
  "salary",
  "salaries",
  "wage",
  "wages",
  "payroll",
  "crew pay",
  "crew_pay",
  "labor cost",
  "labour cost"
];
const PAY_LABELS = new Set(PAY_LABEL_LIST);

export function isPayLabel(value: unknown) {
  return typeof value === "string" && PAY_LABELS.has(value.trim().toLowerCase());
}

// Older rows stored the subcategory as a "Subcategory: X" first line of the notes.
const LEGACY_SUBCATEGORY_NOTE = /^Subcategory:\s*(.+?)(?:\r?\n|$)/i;

/**
 * One shared predicate: pay by category OR by subcategory, including the
 * legacy subcategory stored in the notes (the detail and status serializers
 * return the raw note, the list serializer has already split it out).
 */
export function isPayExpense(expense: { category?: string | null; subcategory?: string | null; notes?: string | null }) {
  if (isPayLabel(expense.category) || isPayLabel(expense.subcategory)) return true;
  if (!expense.subcategory && expense.notes) {
    return isPayLabel(expense.notes.match(LEGACY_SUBCATEGORY_NOTE)?.[1]);
  }
  return false;
}

export function canViewIndividualPay(role: string | null | undefined) {
  // Fail closed: an unknown or missing role never gets pay access.
  return typeof role === "string" && Object.hasOwn(rolePermissionMatrix, role) && canAccess(role as UserRole, "finance:edit");
}

type PayRedactable = {
  category: string;
  subcategory: string | null;
  vendor?: string | null;
  quantity?: number | null;
  unitCost?: number | null;
  notes?: string | null;
  receiptUrl?: string | null;
  receiptFileName?: string | null;
  enteredBy?: unknown;
  approvedBy?: unknown;
};

/**
 * Hides names and rates on a pay row for viewers without pay access. Amount,
 * dates, category, status and project/rig links stay, so every total and
 * count is numerically unchanged. Works on a raw or a serialized row.
 */
export function redactPayExpenseForViewer<T extends PayRedactable>(expense: T, role: string | null | undefined): T {
  if (canViewIndividualPay(role) || !isPayExpense(expense)) {
    return expense;
  }
  const output: T = { ...expense };
  if ("vendor" in output) output.vendor = null;
  if ("quantity" in output) output.quantity = null;
  if ("unitCost" in output) output.unitCost = null;
  if ("notes" in output) output.notes = null;
  if ("receiptUrl" in output) output.receiptUrl = null;
  if ("receiptFileName" in output) output.receiptFileName = null;
  if ("enteredBy" in output) output.enteredBy = null;
  if ("approvedBy" in output) output.approvedBy = null;
  return output;
}
