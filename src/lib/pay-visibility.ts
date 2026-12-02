import { canAccess } from "@/lib/auth/permissions";
import type { UserRole } from "@/lib/types";

/**
 * Pay privacy (owner decision A6, Sentinel H4; rule set by Jason 2 Dec 2026,
 * 11:54 AM CST: "Pay privacy rule is anonymity. Office may see pay amounts or
 * totals as long as no name is attached. The one-person labour case is
 * accepted, with no extra hiding."). Only Admin and Manager (roles with
 * finance:edit) may see individual pay, meaning pay tied to a person.
 *
 * For Office and every other role without pay permission:
 * - Overall Expenses, Profit, recognized spend, remaining budget, trend totals
 *   and percents are real numbers, including when they contain labour.
 * - The total labour cost is shown as a real Labor line in every scope that
 *   has labour, whatever the number of people (no 5% or one-person hiding).
 * - Names and identity stay hidden: person labels, crew roles, employee ids,
 *   rates and hours, and per-entry labour rows or drill-downs (an entry can
 *   carry a name), exactly as before.
 * Labour is never folded into miscellaneous: it is lifted out as a Labor line.
 */
const roleSet = { ADMIN: 1, MANAGER: 1, STAFF: 1, OFFICE: 1, MECHANIC: 1, FIELD: 1 } as const;

export function canViewIndividualPay(role: UserRole | string | null | undefined) {
  return typeof role === "string" && Object.hasOwn(roleSet, role) && canAccess(role as UserRole, "finance:edit");
}

export const HIDDEN_PAY = "hidden" as const;
export type HiddenPayValue = typeof HIDDEN_PAY;

const PAY_LABELS = new Set([
  "labor", "labour", "salary", "salaries", "wage", "wages", "payroll", "crew pay", "crew_pay", "labor cost", "labour cost"
]);
const LABEL_KEYS = ["category", "categoryName", "categoryLabel", "name", "label", "key", "group", "costGroup", "kind"];
const IDENTITY_KEYS = ["personLabel", "crewRole", "hourlyRate", "hoursWorked", "employeeId", "employeeName", "fullName"];
const MONEY_FIELD_KEYS = ["amount", "total", "totalCost", "unitCost", "totalExpenses"];

/** Expense categories that carry pay (crew pay posts as "Labor"). */
export const PAY_EXPENSE_CATEGORIES = ["Labor", "Labour", "labor", "labour", "LABOR", "Salaries", "Wages", "Payroll"];

export function isPayLabel(value: unknown) {
  return typeof value === "string" && PAY_LABELS.has(value.trim().toLowerCase());
}

export function isHiddenPay(value: unknown): value is HiddenPayValue {
  return value === HIDDEN_PAY;
}

export type PayContribution = {
  expenseId?: string | null;
  amount: number;
  date?: string | Date | null;
  projectId?: string | null;
  rigId?: string | null;
  personKey: string;
};

export type PayVisibilityContext = {
  payExpenseIds?: ReadonlySet<string>;
  payAmounts?: readonly number[];
  contributions?: readonly PayContribution[];
  /** Used for unscoped Labor lines when contributions are not provided. */
  personCount?: number;
};

type Scope = { projectId?: string; rigId?: string; date?: string; month?: string; from?: string; to?: string };

type WalkContext = {
  payExpenseIds: ReadonlySet<string>;
  paySums: ReadonlySet<number>;
  payloadCents: ReadonlySet<number>;
  contributions: readonly PayContribution[];
  personCount?: number;
  defaultScope: Scope;
};

function isPayRow(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return LABEL_KEYS.some((key) => isPayLabel(row[key]));
}

function isPayExpenseRow(value: unknown, payExpenseIds: ReadonlySet<string>) {
  if (!payExpenseIds.size || !value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return [row.expenseId, row.id, row.sourceRecordId].some((id) => typeof id === "string" && payExpenseIds.has(id));
}

function isMiscellaneousRow(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return LABEL_KEYS.some((key) => typeof row[key] === "string" && row[key].trim().toLowerCase() === "miscellaneous");
}

function isExpenseRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.category === "string" && (typeof row.date === "string" || row.date instanceof Date || typeof row.approvalStatus === "string" || typeof row.entrySource === "string");
}

function toCents(value: number) {
  return Math.round(Math.abs(value) * 100);
}

function paySumCents(amounts: readonly number[]): Set<number> {
  let reachable = new Set<number>([0]);
  for (const amount of amounts) {
    const cents = toCents(amount);
    if (cents <= 0) continue;
    const next = new Set(reachable);
    for (const sum of reachable) next.add(sum + cents);
    reachable = next;
    if (reachable.size > 100_000) break;
  }
  reachable.delete(0);
  return reachable;
}

function amountIsPayInfected(value: number, paySums: ReadonlySet<number>, payloadCents: ReadonlySet<number>) {
  const cents = toCents(value);
  if (cents === 0) return false;
  if (paySums.has(cents)) return true;
  for (const pay of paySums) {
    if (cents > pay && payloadCents.has(cents - pay) && !paySums.has(cents - pay)) return true;
  }
  return false;
}

function dayKey(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  if (/^\d{4}-\d{2}$/.test(value)) return value;
  if (/^\d{4}$/.test(value)) return value;
  return null;
}

function remainderAfterPay(value: number, paySums: ReadonlySet<number>, payloadCents: ReadonlySet<number>) {
  const cents = toCents(value);
  const sign = value < 0 ? -1 : 1;
  let best = 0;
  for (const pay of paySums) {
    if (pay <= cents && cents - pay > best && (pay === cents || payloadCents.has(cents - pay))) {
      best = cents - pay;
    }
  }
  if (best === 0 && paySums.has(cents)) return 0;
  return sign * (best / 100);
}

function contributionsInScope(contributions: readonly PayContribution[], scope: Scope) {
  return contributions.filter((row) => {
    if (scope.projectId && row.projectId && row.projectId !== scope.projectId) return false;
    if (scope.rigId && row.rigId && row.rigId !== scope.rigId) return false;
    const date = dayKey(row.date);
    if (scope.date && date && date !== scope.date) return false;
    if (scope.month && date && !date.startsWith(scope.month)) return false;
    if (scope.from && date && date < scope.from) return false;
    if (scope.to && date && date > scope.to) return false;
    return true;
  });
}

function laborAmountInScope(contributions: readonly PayContribution[], scope: Scope) {
  return contributionsInScope(contributions, scope).reduce((sum, row) => sum + row.amount, 0);
}

/**
 * Hide the Labor line only when the scope has no labour to show. The 11:54
 * anonymity rule shows the total labour line whatever the number of people,
 * so there is no per-person share threshold.
 */
export function shouldHideLaborLine(
  contributions: readonly PayContribution[],
  scope: Scope = {},
  fallbackPersonCount?: number
) {
  if (contributions.length) {
    const totalCents = contributionsInScope(contributions, scope).reduce((sum, row) => sum + toCents(row.amount), 0);
    return totalCents === 0;
  }
  if (typeof fallbackPersonCount === "number") return fallbackPersonCount < 1;
  return false;
}

function hasLaborInScope(context: WalkContext, scope: Scope) {
  if (contributionsInScope(context.contributions, scope).length) return true;
  return context.paySums.size > 0 || context.payExpenseIds.size > 0;
}

function laborValue(context: WalkContext, scope: Scope, fallback?: number) {
  if (shouldHideLaborLine(context.contributions, scope, context.personCount)) return HIDDEN_PAY;
  if (typeof fallback === "number" && Number.isFinite(fallback) && toCents(fallback) > 0) return fallback;
  const amount = laborAmountInScope(context.contributions, scope);
  return amount > 0 ? amount : HIDDEN_PAY;
}

function scopeFromRow(row: Record<string, unknown>, parentKey: string, base: Scope): Scope {
  const scope = { ...base };
  const projectId = typeof row.projectId === "string" ? row.projectId : typeof row.id === "string" && /project/i.test(parentKey) ? row.id : undefined;
  const rigId = typeof row.rigId === "string" ? row.rigId : typeof row.id === "string" && /rig/i.test(parentKey) ? row.id : undefined;
  if (projectId) scope.projectId = projectId;
  if (rigId) scope.rigId = rigId;
  const date = dayKey(row.bucketStart) || dayKey(row.date) || dayKey(row.costDate) || dayKey(row.bucketKey);
  if (date && date.length === 10) scope.date = date;
  else if (date && date.length === 7) scope.month = date;
  return scope;
}

function defaultScopeFromPayload(value: unknown): Scope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const filters = (record.filters && typeof record.filters === "object" ? record.filters : record) as Record<string, unknown>;
  const projectId = typeof filters.projectId === "string" && filters.projectId !== "all" ? filters.projectId : undefined;
  const rigId = typeof filters.rigId === "string" && filters.rigId !== "all" ? filters.rigId : undefined;
  const from = dayKey(filters.from) || undefined;
  const to = dayKey(filters.to) || undefined;
  return { projectId, rigId, from: from && from.length === 10 ? from : undefined, to: to && to.length === 10 ? to : undefined };
}


function extractLabeledPayAmounts(value: unknown, into: number[]) {
  if (Array.isArray(value)) {
    for (const entry of value) extractLabeledPayAmounts(entry, into);
    return;
  }
  if (!value || typeof value !== "object" || value instanceof Date) return;
  const record = value as Record<string, unknown>;
  if (isPayRow(record)) {
    for (const entry of Object.values(record)) {
      if (typeof entry === "number" && Number.isFinite(entry) && entry !== 0) into.push(Math.abs(entry));
    }
  }
  for (const [key, entry] of Object.entries(record)) {
    if (isPayLabel(key) && typeof entry === "number" && Number.isFinite(entry) && entry !== 0) into.push(Math.abs(entry));
    else extractLabeledPayAmounts(entry, into);
  }
}

function collectNumbers(value: unknown, into: number[]) {
  if (Array.isArray(value)) {
    for (const entry of value) collectNumbers(entry, into);
    return;
  }
  if (!value || typeof value !== "object" || value instanceof Date) return;
  for (const entry of Object.values(value as Record<string, unknown>)) {
    if (typeof entry === "number" && Number.isFinite(entry)) into.push(entry);
    else collectNumbers(entry, into);
  }
}

function hideIdentityAndEntryPay(record: Record<string, unknown>) {
  const output: Record<string, unknown> = { ...record };
  for (const key of IDENTITY_KEYS) {
    if (key in output) output[key] = HIDDEN_PAY;
  }
  for (const key of MONEY_FIELD_KEYS) {
    if (key in output) output[key] = HIDDEN_PAY;
  }
  return output;
}

function laborRowFrom(template: Record<string, unknown>, context: WalkContext, scope: Scope, amount?: number): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  let labeled = false;
  const value = laborValue(context, scope, amount);
  for (const [key, entry] of Object.entries(template)) {
    if (LABEL_KEYS.includes(key) && typeof entry === "string") {
      output[key] = key === "key" || key === "group" || key === "costGroup" || key === "kind" ? "labor" : "Labor";
      labeled = true;
    } else if (MONEY_FIELD_KEYS.includes(key) || key === "totalRecognizedCost" || key === "totalRecognizedSpend") {
      output[key] = value;
    } else if (typeof entry === "number" && /percent/i.test(key)) {
      output[key] = value === HIDDEN_PAY ? HIDDEN_PAY : entry;
    } else if (typeof entry !== "object" || entry === null) {
      output[key] = entry;
    }
  }
  if (!labeled) output.category = "Labor";
  if (!MONEY_FIELD_KEYS.some((key) => key in output) && !("totalRecognizedCost" in output)) output.total = value;
  return output;
}

function looksLikeCategoryTotals(record: Record<string, unknown>) {
  return "miscellaneous" in record && ("foodMeetings" in record || "fuel" in record || "maintenance" in record);
}

function looksLikeCategoryArray(parentKey: string, rows: unknown[]) {
  return /category|breakdown/i.test(parentKey) || rows.some((entry) => isPayRow(entry) || isMiscellaneousRow(entry));
}

function redactNode(value: unknown, context: WalkContext, parentKey = "", parentScope: Scope = context.defaultScope): unknown {
  if (Array.isArray(value)) {
    const redacted = value
      .filter((entry) => !(isExpenseRecord(entry) && (isPayRow(entry) || isPayExpenseRow(entry, context.payExpenseIds))))
      .map((entry) => redactNode(entry, context, parentKey, parentScope));
    if (looksLikeCategoryArray(parentKey, redacted) && hasLaborInScope(context, parentScope)) {
      const rows = redacted.filter((entry) => !isMiscellaneousRow(entry) || hasVisibleMoney(entry));
      if (!rows.some((entry) => isPayRow(entry))) {
        const template = rows.find((entry) => entry && typeof entry === "object" && !Array.isArray(entry));
        rows.push(
          template && typeof template === "object"
            ? laborRowFrom(template as Record<string, unknown>, context, parentScope)
            : { category: "Labor", total: laborValue(context, parentScope) }
        );
      }
      return rows;
    }
    return redacted;
  }
  if (!value || typeof value !== "object" || value instanceof Date) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const scope = scopeFromRow(record, parentKey, parentScope);

  if (isPayExpenseRow(record, context.payExpenseIds) && isExpenseRecord(record)) {
    return hideIdentityAndEntryPay(record);
  }
  if (isPayRow(record)) {
    const output = { ...record };
    for (const key of IDENTITY_KEYS) {
      if (key in output) output[key] = HIDDEN_PAY;
    }
    const sourceAmount = MONEY_FIELD_KEYS.map((key) => output[key]).find((entry) => typeof entry === "number") as number | undefined;
    const valueForLine = laborValue(context, scope, sourceAmount);
    for (const key of Object.keys(output)) {
      if (MONEY_FIELD_KEYS.includes(key) && typeof output[key] === "number") output[key] = valueForLine;
      else if (valueForLine === HIDDEN_PAY && typeof output[key] === "number" && /percent/i.test(key)) output[key] = HIDDEN_PAY;
    }
    return output;
  }
  if (isMiscellaneousRow(record)) {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      if (typeof entry === "number" && (MONEY_FIELD_KEYS.includes(key) || /cost|spend|amount|total/i.test(key)) && amountIsPayInfected(entry, context.paySums, context.payloadCents)) {
        output[key] = remainderAfterPay(entry, context.paySums, context.payloadCents);
      } else {
        output[key] = redactNode(entry, context, key, scope);
      }
    }
    return output;
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (isPayLabel(key) && (typeof entry === "number" || entry === null)) {
      output[key] = laborValue(context, scope, typeof entry === "number" ? entry : undefined);
      continue;
    }
    // A producer that already lifted labour out (see withLaborSplit) is exact: leave the rest alone.
    const laborAlreadySplit = typeof record.labor === "number";
    if ((key === "miscellaneous" || key === "other") && typeof entry === "number" && !laborAlreadySplit && amountIsPayInfected(entry, context.paySums, context.payloadCents)) {
      const remainder = remainderAfterPay(entry, context.paySums, context.payloadCents);
      output[key] = remainder;
      output.labor = laborValue(context, scope, entry - remainder);
      continue;
    }
    output[key] = redactNode(entry, context, key, scope);
  }
  if (looksLikeCategoryTotals(output) && hasLaborInScope(context, scope) && !("labor" in output) && !("Labour" in output)) {
    output.labor = laborValue(context, scope);
  }
  return output;
}

function hasVisibleMoney(value: unknown) {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(
    ([key, entry]) => (MONEY_FIELD_KEYS.includes(key) || /cost|spend|amount|total/i.test(key)) && typeof entry === "number" && entry !== 0
  );
}

function resolveContext(
  payExpenseIdsOrContext: ReadonlySet<string> | PayVisibilityContext = new Set(),
  payAmounts: readonly number[] = []
): { payExpenseIds: ReadonlySet<string>; payAmounts: readonly number[]; contributions: readonly PayContribution[]; personCount?: number } {
  if (payExpenseIdsOrContext instanceof Set) {
    return { payExpenseIds: payExpenseIdsOrContext, payAmounts, contributions: [] };
  }
  const context = (payExpenseIdsOrContext || {}) as PayVisibilityContext;
  return {
    payExpenseIds: context.payExpenseIds || new Set(),
    payAmounts: context.payAmounts || payAmounts,
    contributions: context.contributions || [],
    personCount: context.personCount
  };
}

/**
 * Applies labour privacy to a JSON payload: per-entry pay and identity stay
 * hidden; Labor aggregate lines are real numbers (no per-person threshold). Overall
 * Expenses, Profit, trends and percents are left as real numbers.
 */
export function redactPayDetail<T>(
  value: T,
  payExpenseIdsOrContext: ReadonlySet<string> | PayVisibilityContext = new Set(),
  payAmounts: readonly number[] = []
): T {
  const resolved = resolveContext(payExpenseIdsOrContext, payAmounts);
  const labeled: number[] = [];
  extractLabeledPayAmounts(value, labeled);
  const amounts = [
    ...resolved.payAmounts,
    ...resolved.contributions.map((row) => row.amount),
    ...labeled
  ];
  const numbers: number[] = [];
  collectNumbers(value, numbers);
  const context: WalkContext = {
    payExpenseIds: resolved.payExpenseIds,
    paySums: paySumCents(amounts),
    payloadCents: new Set(numbers.map(toCents)),
    contributions: resolved.contributions,
    personCount: resolved.personCount,
    defaultScope: defaultScopeFromPayload(value)
  };
  return redactNode(value, context) as T;
}

export function isPayExpenseCategory(category: unknown) {
  return typeof category === "string" && PAY_EXPENSE_CATEGORIES.includes(category);
}

/**
 * Exact labour split for category totals (F-A). The classifier folds labour into
 * "miscellaneous" (or whichever key its expense maps to); for viewers without pay access we
 * subtract the real labour rows from their own key and add one nameless `labor` total, so
 * the keys still sum to the recognized spend. No names, rates or ids are involved.
 */
export function withLaborSplit<T extends Record<string, number>>(
  totals: T,
  rows: ReadonlyArray<{ expenseId: string; amount: number; accountingCategoryKey: string }>,
  laborExpenseIds: ReadonlySet<string>
): T & { labor?: number } {
  let labor = 0;
  const output: Record<string, number> = { ...totals };
  for (const row of rows) {
    if (!laborExpenseIds.has(row.expenseId)) continue;
    labor += row.amount;
    output[row.accountingCategoryKey] = Math.round(((output[row.accountingCategoryKey] ?? 0) - row.amount) * 100) / 100;
  }
  if (labor <= 0) return totals;
  output.labor = Math.round(labor * 100) / 100;
  return output as T & { labor?: number };
}

/** Applies the pay rule for the viewer: Admin/Manager get the payload unchanged. */
export function applyPayVisibility<T>(
  payload: T,
  role: UserRole | string | null | undefined,
  payExpenseIdsOrContext: ReadonlySet<string> | PayVisibilityContext = new Set(),
  payAmounts: readonly number[] = []
): T {
  return canViewIndividualPay(role) ? payload : redactPayDetail(payload, payExpenseIdsOrContext, payAmounts);
}

const LABOR_ENTRY_PAY_FIELDS = ["personLabel", "crewRole", "hoursWorked", "hourlyRate", "totalCost", "notes", "amount"];

/**
 * Audit history must not leak individual pay to roles without pay access.
 * Labour-entry rows lose their person and rate fields, and labour-category
 * expense snapshots lose their amount (a single expense can be one person's pay).
 */
export function redactAuditValueForViewer(
  entry: { entityType: string },
  value: unknown,
  role: UserRole | string | null | undefined
) {
  if (canViewIndividualPay(role) || !value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const record = { ...(value as Record<string, unknown>) };
  if (entry.entityType === "project_labor_entry") {
    for (const field of LABOR_ENTRY_PAY_FIELDS) {
      if (field in record) record[field] = HIDDEN_PAY;
    }
    return record;
  }
  if (LABEL_KEYS.some((key) => isPayLabel(record[key]))) {
    for (const field of ["amount", "totalCost", "total", "unitCost"]) {
      if (field in record) record[field] = HIDDEN_PAY;
    }
  }
  return record;
}
