import { canAccess, rolePermissionMatrix } from "@/lib/auth/permissions";
import type { UserRole } from "@/lib/types";
import { prisma } from "@/lib/prisma";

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
// Zero-width and invisible formatting characters that hide a label from an exact match.
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;
// Cyrillic and Greek letters that look like Latin ones (applied after lower-casing).
const LOOKALIKES: Record<string, string> = {
  "\u0430": "a", "\u0435": "e", "\u043E": "o", "\u0440": "p", "\u0441": "c", "\u0443": "y", "\u0445": "x",
  "\u0456": "i", "\u0458": "j", "\u0455": "s", "\u04CF": "l", "\u0501": "d", "\u043D": "h", "\u0442": "t",
  "\u03B1": "a", "\u03BF": "o", "\u03C1": "p", "\u03BD": "v", "\u03B9": "i", "\u03C5": "u"
};

/** Lower case, NFKC, no invisible characters, look-alike letters folded, punctuation and spaces collapsed to one space. */
export function normalizePayLabel(value: string) {
  return value
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .toLowerCase()
    .replace(/[\u0400-\u04FF\u0370-\u03FF]/g, (ch) => LOOKALIKES[ch] ?? ch)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Single-word entries of the export list become whole-word matches; multi-word entries become phrases.
// Known spelling variants of the same words are added (the list itself stays the source).
const LIST_NORMALIZED = PAY_LABEL_LIST.map(normalizePayLabel);
const PAY_WORDS = new Set([
  ...LIST_NORMALIZED.filter((label) => !label.includes(" ")),
  "labors", "labours", "laborer", "laborers", "labourer", "labourers"
]);
const PAY_PHRASES = [...LIST_NORMALIZED.filter((label) => label.includes(" ")), "pay roll"];

/**
 * A label is pay when, once normalised, it is one of the export's labels, contains one of the pay words as a
 * whole word ("Wages - Juma", "Casual labour", "Driller salary"), or contains a pay phrase ("crew pay").
 * Substrings inside other words ("Collaboration") do not count.
 */
export function isPayLabel(value: unknown) {
  if (typeof value !== "string") return false;
  const label = normalizePayLabel(value);
  if (!label) return false;
  if (label.split(" ").some((word) => PAY_WORDS.has(word))) return true;
  const padded = ` ${label} `;
  return PAY_PHRASES.some((phrase) => padded.includes(` ${phrase} `));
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
  receiptNumber?: string | null;
  rejectionReason?: string | null;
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
  if ("receiptNumber" in output) output.receiptNumber = null;
  if ("rejectionReason" in output) output.rejectionReason = null;
  if ("enteredBy" in output) output.enteredBy = null;
  if ("approvedBy" in output) output.approvedBy = null;
  return output;
}

/** Labour entries are pay by definition. Hours and rate are hidden with the name, so the cost cannot be turned back into a rate. */
const LABOR_ENTRY_HIDDEN_FIELDS = ["personLabel", "crewRole", "hoursWorked", "hourlyRate", "notes", "createdBy"] as const;

export function redactLaborEntryForViewer<T extends object>(entry: T, role: string | null | undefined): T {
  if (canViewIndividualPay(role)) return entry;
  const output = { ...entry } as Record<string, unknown>;
  for (const key of LABOR_ENTRY_HIDDEN_FIELDS) {
    if (key in output) output[key] = null;
  }
  return output as T;
}

const AUDIT_EXPENSE_HIDDEN_FIELDS = ["vendor", "quantity", "unitCost", "notes", "receiptUrl", "receiptFileName", "receiptNumber", "rejectionReason", "enteredBy", "approvedBy", "merchant"] as const;

/**
 * What is known about the expense an audit entry is about, looked up at read time. Expense snapshots carry no notes,
 * so a pay label that is only the legacy "Subcategory: X" first notes line has to come from the current row.
 * - missing: the expense was deleted, so its notes are unknown.
 * - updatedAt: if the expense changed after the audit entry was written, its notes at that time are unknown.
 */
export type AuditExpenseLookup = ReadonlyMap<string, { category: string; subcategory: string | null; notes: string | null; updatedAt: Date }>;

function currentRowProvesNotPay(
  entry: { entityId: string; createdAt: Date },
  lookup: AuditExpenseLookup | undefined
) {
  const current = lookup?.get(entry.entityId);
  if (!current) return false;
  if (current.updatedAt.getTime() > entry.createdAt.getTime()) return false;
  return !isPayExpense(current);
}

function redactAuditSnapshot(
  entry: { entityType: string; entityId: string; createdAt: Date },
  snapshot: unknown,
  lookup: AuditExpenseLookup | undefined
): unknown {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return snapshot;
  const record = snapshot as Record<string, unknown>;
  if (entry.entityType === "project_labor_entry") {
    return redactLaborEntryForViewer(record, null);
  }
  const category = typeof record.category === "string" ? record.category : null;
  const subcategory = typeof record.subcategory === "string" ? record.subcategory : null;
  const notes = typeof record.notes === "string" ? record.notes : null;
  const payBySnapshot = isPayExpense({ category, subcategory, notes });
  // A snapshot with a subcategory or its own notes can be judged on its own. A null subcategory may hide a legacy note.
  const undecidable = entry.entityType === "expense" && !payBySnapshot && !subcategory && !notes;
  if (!payBySnapshot && !(undecidable && !currentRowProvesNotPay(entry, lookup))) return snapshot;
  const output = { ...record };
  for (const key of AUDIT_EXPENSE_HIDDEN_FIELDS) {
    if (key in output) output[key] = null;
  }
  return output;
}

/**
 * Audit history keeps before/after snapshots. For viewers without pay access, labour entries lose person, role,
 * hours, rate and notes, and any snapshot whose category or subcategory is a pay label loses names and rates.
 * Amounts, categories and dates stay.
 */
export function redactAuditValueForViewer(
  entry: { entityType: string; entityId: string; createdAt: Date },
  value: unknown,
  role: string | null | undefined,
  lookup?: AuditExpenseLookup
) {
  return canViewIndividualPay(role) ? value : redactAuditSnapshot(entry, value, lookup);
}

/** Expense ids whose audit snapshots may need the current row to decide (expense entries with a null subcategory). */
export function auditExpenseIdsNeedingLookup(
  logs: ReadonlyArray<{ entityType: string; entityId: string; beforeValueJson: string | null; afterValueJson: string | null }>
) {
  const ids = new Set<string>();
  for (const log of logs) {
    if (log.entityType !== "expense") continue;
    for (const json of [log.beforeValueJson, log.afterValueJson]) {
      if (!json) continue;
      try {
        const value = JSON.parse(json) as unknown;
        if (value && typeof value === "object" && !Array.isArray(value) && !(value as Record<string, unknown>).subcategory) {
          ids.add(log.entityId);
        }
      } catch {
        // Unparseable snapshots are returned as null by parseAuditJson, so there is nothing to redact.
      }
    }
  }
  return [...ids];
}

/**
 * Receipt files can be attached to an expense, to a stock movement, or both. A file is pay when any expense that
 * carries it is a pay row, or any movement that carries it is linked to a pay expense. Callers hide the link (or
 * refuse the download) for roles without finance:edit.
 */
export async function loadPayReceiptUrls(receiptUrls: ReadonlyArray<string | null | undefined>) {
  const urls = [...new Set(receiptUrls.filter((url): url is string => typeof url === "string" && url.length > 0))];
  const payUrls = new Set<string>();
  if (urls.length === 0) return payUrls;
  const labelSelect = { category: true, subcategory: true, notes: true } as const;
  const [expenses, movements] = await Promise.all([
    prisma.expense.findMany({ where: { receiptUrl: { in: urls } }, select: { receiptUrl: true, ...labelSelect } }),
    prisma.inventoryMovement.findMany({
      where: { receiptUrl: { in: urls } },
      select: { receiptUrl: true, expense: { select: labelSelect } }
    })
  ]);
  for (const expense of expenses) {
    if (expense.receiptUrl && isPayExpense(expense)) payUrls.add(expense.receiptUrl);
  }
  for (const movement of movements) {
    if (movement.receiptUrl && movement.expense && isPayExpense(movement.expense)) payUrls.add(movement.receiptUrl);
  }
  return payUrls;
}

/** Which of these expenses are pay rows (category, subcategory or legacy note). */
export async function loadPayExpenseIds(expenseIds: ReadonlyArray<string | null | undefined>) {
  const ids = [...new Set(expenseIds.filter((id): id is string => typeof id === "string" && id.length > 0))];
  const payIds = new Set<string>();
  if (ids.length === 0) return payIds;
  const rows = await prisma.expense.findMany({
    where: { id: { in: ids } },
    select: { id: true, category: true, subcategory: true, notes: true }
  });
  for (const row of rows) if (isPayExpense(row)) payIds.add(row.id);
  return payIds;
}

type PayLabels = { category: string; subcategory: string | null; notes: string | null };

type MovementLike = {
  receiptUrl?: string | null;
  receiptFileName?: string | null;
  notes?: string | null;
  expenseId?: string | null;
  expense?: ({ id?: string } & Partial<PayLabels> & { receiptUrl?: string | null; enteredBy?: unknown }) | null;
};

/**
 * Response-side redaction for stock movement rows . The linked expense's pay
 * status is looked up by id, so the response shape does not need the expense's labels.
 */
export async function redactMovementRowsForViewer<T extends MovementLike>(movements: T[], role: string | null | undefined): Promise<T[]> {
  if (canViewIndividualPay(role) || movements.length === 0) return movements;
  const [payUrls, payExpenseIds] = await Promise.all([
    loadPayReceiptUrls(movements.flatMap((m) => [m.receiptUrl, m.expense?.receiptUrl])),
    loadPayExpenseIds(movements.flatMap((m) => [m.expenseId, m.expense?.id]))
  ]);
  return movements.map((movement) => {
    const expenseIsPay =
      Boolean(movement.expenseId && payExpenseIds.has(movement.expenseId)) ||
      Boolean(movement.expense?.id && payExpenseIds.has(movement.expense.id)) ||
      Boolean(movement.expense && typeof movement.expense.category === "string" && isPayExpense(movement.expense as PayLabels));
    const receiptIsPay = Boolean(movement.receiptUrl && payUrls.has(movement.receiptUrl));
    const expenseReceiptIsPay = Boolean(movement.expense?.receiptUrl && payUrls.has(movement.expense.receiptUrl));
    if (!expenseIsPay && !receiptIsPay && !expenseReceiptIsPay) return movement;
    const output = { ...movement } as Record<string, unknown>;
    if ("receiptUrl" in output) output.receiptUrl = null;
    if ("receiptFileName" in output) output.receiptFileName = null;
    if (expenseIsPay && "notes" in output) output.notes = null;
    if (movement.expense) {
      const expense = { ...(movement.expense as Record<string, unknown>) };
      if ("receiptUrl" in expense) expense.receiptUrl = null;
      if ("enteredBy" in expense) expense.enteredBy = null;
      output.expense = expense;
    }
    return output as T;
  });
}
