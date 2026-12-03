import { NextResponse, type NextRequest } from "next/server";

import { logLegacyFinanceApiUsage, withLegacyFinanceDeprecationHeaders } from "@/lib/api-deprecation";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { canViewIndividualPay, isPayExpenseCategory, withLaborSplit } from "@/lib/pay-visibility";
import { withPayVisibility } from "@/lib/pay-visibility-server";
import {
  buildBudgetDateOverlapWhere,
  deriveBudgetRowState,
  nullableFilter,
  parseDateOrNull,
  roundCurrency,
  summarizeBudgetAlerts,
  type BudgetVsActualSummaryResponse
} from "@/lib/budget-vs-actual";
import { debugLog } from "@/lib/observability";
import { prisma } from "@/lib/prisma";
import { buildRecognizedSpendContext } from "@/lib/recognized-spend-context";
import { withCompanyRequest } from "@/lib/db/company-context";

const UNASSIGNED_RIG_ID = "__unassigned_rig__";
const UNASSIGNED_RIG_NAME = "Unassigned Rig";
const UNASSIGNED_PROJECT_ID = "__unassigned_project__";
const UNASSIGNED_PROJECT_NAME = "Unassigned Project";

async function getHandler(request: NextRequest) {
  const auth = await requireApiPermission(request, "finance:view");
  if (!auth.ok) {
    return auth.response;
  }
  logLegacyFinanceApiUsage("/api/budgets/summary");

  const rawClientId = nullableFilter(request.nextUrl.searchParams.get("clientId"));
  const rawRigId = nullableFilter(request.nextUrl.searchParams.get("rigId"));
  const projectId = nullableFilter(request.nextUrl.searchParams.get("projectId"));
  const clientId = projectId ? null : rawClientId;
  const rigId = projectId ? null : rawRigId;
  const fromDate = parseDateOrNull(request.nextUrl.searchParams.get("from"));
  const toDate = parseDateOrNull(request.nextUrl.searchParams.get("to"), true);

  const spendContext = await buildRecognizedSpendContext({
    clientId,
    rigId,
    projectId,
    fromDate,
    toDate
  });

  // F-A: viewers without pay access get an exact, nameless Labor total lifted out of the category
  // totals (they sum to recognized spend), instead of the redaction heuristic double counting it.
  const laborExpenseIds = canViewIndividualPay(auth.session.role)
    ? new Set<string>()
    : new Set(spendContext.recognizedExpenses.filter((entry) => isPayExpenseCategory(entry.category)).map((entry) => entry.id));
  const categoryTotals = laborExpenseIds.size
    ? withLaborSplit(spendContext.categoryTotals as Record<string, number>, spendContext.classifiedRows, laborExpenseIds)
    : spendContext.categoryTotals;
  const auditCategoryTotals = laborExpenseIds.size
    ? withLaborSplit(spendContext.classificationAudit.categoryTotals as Record<string, number>, spendContext.classifiedRows, laborExpenseIds)
    : spendContext.classificationAudit.categoryTotals;

  const budgetWhere = {
    isActive: true,
    ...buildBudgetDateOverlapWhere({ fromDate, toDate }),
    ...(projectId
      ? {
          scopeType: "PROJECT" as const,
          projectId
        }
      : {
          ...(clientId ? { clientId } : {}),
          ...(rigId
            ? {
                OR: [
                  {
                    scopeType: "RIG" as const,
                    rigId
                  },
                  {
                    scopeType: "PROJECT" as const,
                    project: {
                      assignedRigId: rigId
                    }
                  }
                ]
              }
            : {})
        })
  };

  const budgetPlans = await prisma.budgetPlan.findMany({
      where: budgetWhere,
      include: {
        rig: { select: { id: true, rigCode: true } },
        project: { select: { id: true, name: true } }
      },
      orderBy: [{ periodStart: "asc" }, { createdAt: "asc" }]
    });
  const rawExpenses = spendContext.rawExpenses;
  const expenses = spendContext.recognizedExpenses;

  const spendByRig = new Map<string, { id: string; name: string; spend: number }>();
  const spendByProject = new Map<string, { id: string; name: string; spend: number }>();
  let totalRecognizedSpend = 0;

  for (const expense of expenses) {
    totalRecognizedSpend += expense.amount;

    const rigKey = expense.rigId || UNASSIGNED_RIG_ID;
    const rigName = expense.rig?.rigCode || UNASSIGNED_RIG_NAME;
    const rigEntry = spendByRig.get(rigKey) || { id: rigKey, name: rigName, spend: 0 };
    rigEntry.spend += expense.amount;
    spendByRig.set(rigKey, rigEntry);

    const projectKey = expense.projectId || UNASSIGNED_PROJECT_ID;
    const projectName = expense.project?.name || UNASSIGNED_PROJECT_NAME;
    const projectEntry = spendByProject.get(projectKey) || { id: projectKey, name: projectName, spend: 0 };
    projectEntry.spend += expense.amount;
    spendByProject.set(projectKey, projectEntry);
  }

  const budgetByRig = new Map<string, { id: string; name: string; budget: number }>();
  const budgetByProject = new Map<string, { id: string; name: string; budget: number }>();
  let totalBudget = 0;

  for (const plan of budgetPlans) {
    totalBudget += plan.amount;

    if (plan.scopeType === "RIG") {
      const rigKey = plan.rigId || UNASSIGNED_RIG_ID;
      const rigName = plan.rig?.rigCode || UNASSIGNED_RIG_NAME;
      const rigEntry = budgetByRig.get(rigKey) || { id: rigKey, name: rigName, budget: 0 };
      rigEntry.budget += plan.amount;
      budgetByRig.set(rigKey, rigEntry);
      continue;
    }

    const projectKey = plan.projectId || UNASSIGNED_PROJECT_ID;
    const projectName = plan.project?.name || UNASSIGNED_PROJECT_NAME;
    const projectEntry = budgetByProject.get(projectKey) || { id: projectKey, name: projectName, budget: 0 };
    projectEntry.budget += plan.amount;
    budgetByProject.set(projectKey, projectEntry);
  }

  const rigKeys = new Set([...spendByRig.keys(), ...budgetByRig.keys()]);
  const byRig = Array.from(rigKeys)
    .map((key) => {
      const spend = spendByRig.get(key)?.spend || 0;
      const budget = budgetByRig.get(key)?.budget || 0;
      const name = spendByRig.get(key)?.name || budgetByRig.get(key)?.name || UNASSIGNED_RIG_NAME;
      const derived = deriveBudgetRowState(spend, budget);
      return {
        id: key,
        name,
        budgetAmount: roundCurrency(budget),
        recognizedSpend: roundCurrency(spend),
        remainingBudget: roundCurrency(budget - spend),
        percentUsed: derived.percentUsed,
        status: derived.status,
        alertLevel: derived.alertLevel,
        statusLabel: derived.statusLabel
      };
    })
    .sort((a, b) => {
      if (b.recognizedSpend !== a.recognizedSpend) {
        return b.recognizedSpend - a.recognizedSpend;
      }
      if (b.budgetAmount !== a.budgetAmount) {
        return b.budgetAmount - a.budgetAmount;
      }
      return a.name.localeCompare(b.name);
    });

  const projectKeys = new Set([...spendByProject.keys(), ...budgetByProject.keys()]);
  const byProject = Array.from(projectKeys)
    .map((key) => {
      const spend = spendByProject.get(key)?.spend || 0;
      const budget = budgetByProject.get(key)?.budget || 0;
      const name = spendByProject.get(key)?.name || budgetByProject.get(key)?.name || UNASSIGNED_PROJECT_NAME;
      const derived = deriveBudgetRowState(spend, budget);
      return {
        id: key,
        name,
        budgetAmount: roundCurrency(budget),
        recognizedSpend: roundCurrency(spend),
        remainingBudget: roundCurrency(budget - spend),
        percentUsed: derived.percentUsed,
        status: derived.status,
        alertLevel: derived.alertLevel,
        statusLabel: derived.statusLabel
      };
    })
    .sort((a, b) => {
      if (b.recognizedSpend !== a.recognizedSpend) {
        return b.recognizedSpend - a.recognizedSpend;
      }
      if (b.budgetAmount !== a.budgetAmount) {
        return b.budgetAmount - a.budgetAmount;
      }
      return a.name.localeCompare(b.name);
    });

  const overspentCount = byProject.filter((entry) => entry.status === "OVERSPENT").length;
  const alerts = summarizeBudgetAlerts(byProject);

  const response: BudgetVsActualSummaryResponse = {
    meta: {
      expenseBasis: "recognized"
    },
    filters: {
      projectId: projectId || "all",
      clientId: clientId || "all",
      rigId: rigId || "all",
      from: request.nextUrl.searchParams.get("from"),
      to: request.nextUrl.searchParams.get("to")
    },
    totals: {
      totalBudget: roundCurrency(totalBudget),
      recognizedSpend: roundCurrency(totalRecognizedSpend),
      remainingBudget: roundCurrency(totalBudget - totalRecognizedSpend),
      overspentCount
    },
    byRig,
    byProject,
    alerts,
    classification: {
      rows: spendContext.classifiedRows.map((row) => ({
        expenseId: row.expenseId,
        date: row.date,
        amount: row.amount,
        purposeBucket: row.purposeBucket,
        purposeLabel: row.purposeLabel,
        accountingCategoryKey: row.accountingCategoryKey,
        accountingCategoryLabel: row.accountingCategoryLabel,
        traceability: row.traceability,
        sourceType: row.sourceType,
        linkedProjectId: row.linkedProjectId,
        linkedRigId: row.linkedRigId,
        maintenanceRequestId: row.maintenanceRequestId,
        breakdownReportId: row.breakdownReportId,
        requisitionCode: row.requisitionCode,
        movementSummary: row.movementSummary,
        legacyFlags: row.legacyFlags
      })),
      purposeTotals: spendContext.purposeTotals,
      categoryTotals,
      audit: { ...spendContext.classificationAudit, categoryTotals: auditCategoryTotals }
    }
  };

  debugLog(
    "[budgets][summary]",
    {
      filters: response.filters,
      rawExpenseCount: rawExpenses.length,
      recognizedExpenseCount: expenses.length,
      recognition: spendContext.recognitionStats,
      recognizedSpend: response.totals.recognizedSpend,
      purposeTotals: response.classification?.purposeTotals,
      legacyUnlinkedCount: response.classification?.audit.legacyUnlinkedCount,
      reconciliationDelta: response.classification?.audit.reconciliationDelta
    },
    { channel: "finance" }
  );

  return withLegacyFinanceDeprecationHeaders(
    NextResponse.json(response),
    "/api/budgets/summary"
  );
}

// Office and other roles without pay access never receive labour/crew-pay detail (A6, Sentinel H4).
export const GET = withCompanyRequest(withPayVisibility(getHandler));
