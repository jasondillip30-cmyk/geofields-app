import { NextResponse, type NextRequest } from "next/server";

import { getActiveSessionFromRequest } from "@/lib/auth/active-session";
import {
  canViewIndividualPay,
  isPayLabel,
  PAY_EXPENSE_CATEGORIES,
  redactPayDetail,
  type PayContribution
} from "@/lib/pay-visibility";
import { prisma } from "@/lib/prisma";

type RouteHandler<Rest extends unknown[]> = (request: NextRequest, ...rest: Rest) => Promise<Response>;

function isPayRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return isPayLabel(row.category) || isPayLabel(row.categoryName) || isPayLabel(row.kind);
}

async function loadPayVisibilityContext() {
  const [payExpenses, postedCrew] = await Promise.all([
    prisma.expense.findMany({
      where: { category: { in: PAY_EXPENSE_CATEGORIES }, approvalStatus: "APPROVED" },
      select: { id: true, amount: true, date: true, projectId: true, rigId: true }
    }),
    prisma.projectOperatingCostDraft.findMany({
      where: { status: "POSTED", expenseId: { not: null }, plan: { kind: "CREW_PAY" }, expense: { approvalStatus: "APPROVED" } },
      select: {
        employeeId: true,
        amountCents: true,
        costDate: true,
        projectId: true,
        expenseId: true,
        expense: { select: { rigId: true } }
      }
    })
  ]);
  const contributions: PayContribution[] = postedCrew
    .filter((row) => row.employeeId)
    .map((row) => ({
      expenseId: row.expenseId,
      amount: row.amountCents / 100,
      date: row.costDate,
      projectId: row.projectId,
      rigId: row.expense?.rigId || null,
      personKey: row.employeeId as string
    }));
  const attributed = new Set(contributions.map((row) => row.expenseId).filter(Boolean));
  for (const expense of payExpenses) {
    if (attributed.has(expense.id)) continue;
    // Unattributed labour still counts as labour in the scope, but does not
    // prove a second person, so the Labor line stays hidden unless two
    // identified people are already known.
    contributions.push({
      expenseId: expense.id,
      amount: expense.amount,
      date: expense.date,
      projectId: expense.projectId,
      rigId: expense.rigId,
      personKey: `expense:${expense.id}`
    });
  }
  return {
    payExpenseIds: new Set(payExpenses.map(({ id }) => id)),
    payAmounts: payExpenses.map(({ amount }) => amount),
    contributions
  };
}

/**
 * Wraps a finance read route so viewers without pay permission (Office and
 * below) never receive individual pay (A6, Sentinel H4, 19:50 CST decision).
 * Overall totals, trends and percents stay as real numbers. A Labor line is
 * a real total in every scope with labour, even one person's (Jason, 11:54
 * CST 2 Dec 2026). Names and per-entry labour rows are omitted or redacted.
 * Admin and Manager responses are returned unchanged.
 */
export function withPayVisibility<Rest extends unknown[]>(handler: RouteHandler<Rest>): RouteHandler<Rest> {
  return async (request, ...rest) => {
    const response = await handler(request, ...rest);
    if (!response.ok || !(response.headers.get("content-type") || "").includes("application/json")) {
      return response;
    }
    const session = await getActiveSessionFromRequest(request);
    if (session && canViewIndividualPay(session.role)) {
      return response;
    }
    const payload = (await response.json()) as unknown;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    if (payload && typeof payload === "object" && isPayRecord((payload as { data?: unknown }).data)) {
      return NextResponse.json({ message: "Expense not found." }, { status: 404, headers });
    }
    const context = await loadPayVisibilityContext();
    return NextResponse.json(redactPayDetail(payload, context), { status: response.status, headers });
  };
}
