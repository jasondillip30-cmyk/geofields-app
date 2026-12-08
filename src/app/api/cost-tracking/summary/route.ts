import { NextResponse, type NextRequest } from "next/server";

import { logLegacyFinanceApiUsage, withLegacyFinanceDeprecationHeaders } from "@/lib/api-deprecation";
import { requireApiPermission } from "@/lib/auth/api-guard";
import {
  calculatePercent,
  COST_SPENDING_CATEGORY_LABELS,
  type CostByMaintenanceRequestRow,
  type CostTrackingSummaryPayload,
  buildTrendBucketKey,
  formatTrendBucketLabel,
  nullableFilter,
  parseDateOrNull,
  resolveTrendGranularity,
  roundCurrency
} from "@/lib/cost-tracking";
import { buildMaintenanceBreakdownLinkedTotals } from "@/lib/cost-tracking-maintenance-breakdown";
import {
  buildCostByProjectAndRig,
  UNASSIGNED_PROJECT_ID,
  UNASSIGNED_RIG_ID
} from "@/lib/cost-tracking-project-rig-totals";
import { debugLog } from "@/lib/observability";
import { prisma } from "@/lib/prisma";
import { UNASSIGNED_RIG_NAME } from "@/lib/project-rig-cost-basis";
import { loadProjectRigNames } from "@/lib/project-rig-cost-names";
import { buildRecognizedSpendContext } from "@/lib/recognized-spend-context";

interface TrendAccumulator {
  bucketStart: string;
  totalRecognizedCost: number;
  maintenanceCost: number;
  inventoryCost: number;
  nonInventoryCost: number;
}

export async function GET(request: NextRequest) {
  const auth = await requireApiPermission(request, "finance:view");
  if (!auth.ok) {
    return auth.response;
  }
  logLegacyFinanceApiUsage("/api/cost-tracking/summary");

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

  const rawExpenses = spendContext.rawExpenses;
  const expenses = spendContext.recognizedExpenses;
  const maintenanceRequests = spendContext.maintenanceRequests;
  const classifiedRows = spendContext.classifiedRows;
  const purposeTotals = spendContext.purposeTotals;
  const categoryTotals = spendContext.categoryTotals;
  const classificationAudit = spendContext.classificationAudit;

  const maintenanceRequestMap = new Map(maintenanceRequests.map((entry) => [entry.id, entry]));
  const breakdownIds = new Set<string>();
  for (const row of classifiedRows) {
    if (row.breakdownReportId) {
      breakdownIds.add(row.breakdownReportId);
    }
  }
  for (const maintenanceRequest of maintenanceRequests) {
    if (maintenanceRequest.breakdownReportId) {
      breakdownIds.add(maintenanceRequest.breakdownReportId);
    }
  }

  const breakdownRows = breakdownIds.size
    ? await prisma.breakdownReport.findMany({
        where: { id: { in: Array.from(breakdownIds) } },
        select: {
          id: true,
          title: true,
          severity: true,
          status: true,
          rig: { select: { rigCode: true } }
        }
      })
    : [];
  const breakdownById = new Map(breakdownRows.map((entry) => [entry.id, entry]));

  const names = await loadProjectRigNames(classifiedRows);
  const rigCodeById = names.rigs;
  const { costByProject, costByRig } = buildCostByProjectAndRig(classifiedRows, names);
  const maintenanceBreakdownMap = buildMaintenanceBreakdownLinkedTotals(classifiedRows);
  const trendMap = new Map<string, TrendAccumulator>();

  const trendGranularity = resolveTrendGranularity({
    fromDate,
    toDate,
    dates: classifiedRows
      .map((entry) => new Date(entry.date))
      .filter((entry) => !Number.isNaN(entry.getTime()))
  });

  for (const row of classifiedRows) {
    const parsedDate = new Date(row.date);
    if (!Number.isNaN(parsedDate.getTime())) {
      const trendKey = buildTrendBucketKey(parsedDate, trendGranularity);
      const trendEntry = trendMap.get(trendKey) || {
        bucketStart: trendKey,
        totalRecognizedCost: 0,
        maintenanceCost: 0,
        inventoryCost: 0,
        nonInventoryCost: 0
      };
      trendEntry.totalRecognizedCost += row.amount;
      if (row.purposeBucket === "MAINTENANCE_COST" || row.purposeBucket === "BREAKDOWN_COST") {
        trendEntry.maintenanceCost += row.amount;
      } else if (row.purposeBucket === "STOCK_REPLENISHMENT") {
        trendEntry.inventoryCost += row.amount;
      } else {
        trendEntry.nonInventoryCost += row.amount;
      }
      trendMap.set(trendKey, trendEntry);
    }
  }

  const totalRecognizedSpend = purposeTotals.recognizedSpendTotal;
  const totalMaintenanceRelatedCost = roundCurrency(
    purposeTotals.breakdownCost + purposeTotals.maintenanceCost
  );
  const totalInventoryRelatedCost = purposeTotals.stockReplenishmentCost;
  const totalNonInventoryExpenseCost = roundCurrency(
    purposeTotals.operatingCost + purposeTotals.otherUnlinkedCost
  );

  const costByMaintenanceRequest: CostByMaintenanceRequestRow[] = Array.from(
    maintenanceBreakdownMap.values()
  )
    .map((entry) => {
      if (entry.type === "BREAKDOWN") {
        const breakdown = breakdownById.get(entry.id);
        return {
          id: entry.id,
          reference: breakdown?.title ? `Breakdown: ${breakdown.title}` : `Breakdown ${entry.id.slice(-6).toUpperCase()}`,
          rigName:
            (entry.rigId ? rigCodeById.get(entry.rigId) : null) ||
            breakdown?.rig?.rigCode ||
            UNASSIGNED_RIG_NAME,
          totalLinkedCost: roundCurrency(entry.totalLinkedCost),
          linkedPurchaseCount: entry.linkedPurchaseCount,
          urgency: breakdown?.severity || null,
          status: breakdown?.status || "OPEN"
        };
      }

      const maintenance = maintenanceRequestMap.get(entry.id);
      return {
        id: entry.id,
        reference: maintenance?.requestCode || `Maintenance ${entry.id.slice(-6).toUpperCase()}`,
        rigName:
          (entry.rigId ? rigCodeById.get(entry.rigId) : null) ||
          maintenance?.rig?.rigCode ||
          UNASSIGNED_RIG_NAME,
        totalLinkedCost: roundCurrency(entry.totalLinkedCost),
        linkedPurchaseCount: entry.linkedPurchaseCount,
        urgency: maintenance?.urgency || null,
        status: maintenance?.status || null
      };
    })
    .sort((a, b) => b.totalLinkedCost - a.totalLinkedCost);

  const spendingCategoryBreakdown = (
    Object.keys(COST_SPENDING_CATEGORY_LABELS) as Array<keyof typeof COST_SPENDING_CATEGORY_LABELS>
  )
    .map((key) => {
      const totalCost = categoryTotals[key] || 0;
      return {
        key,
        label: COST_SPENDING_CATEGORY_LABELS[key],
        totalCost: roundCurrency(totalCost),
        percentOfTotalSpend: calculatePercent(totalCost, totalRecognizedSpend)
      };
    })
    .sort((a, b) => b.totalCost - a.totalCost);

  const costTrend = Array.from(trendMap.values())
    .sort((a, b) => a.bucketStart.localeCompare(b.bucketStart))
    .map((entry) => ({
      bucketStart: entry.bucketStart,
      label: formatTrendBucketLabel(entry.bucketStart, trendGranularity),
      totalRecognizedCost: roundCurrency(entry.totalRecognizedCost),
      maintenanceCost: roundCurrency(entry.maintenanceCost),
      inventoryCost: roundCurrency(entry.inventoryCost),
      nonInventoryCost: roundCurrency(entry.nonInventoryCost)
    }));

  const highestCostRig = costByRig.find((entry) => entry.id !== UNASSIGNED_RIG_ID) || costByRig[0] || null;
  const highestCostProject =
    costByProject.find((entry) => entry.id !== UNASSIGNED_PROJECT_ID) || costByProject[0] || null;

  const response: CostTrackingSummaryPayload = {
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
    overview: {
      totalRecognizedSpend: roundCurrency(totalRecognizedSpend),
      totalMaintenanceRelatedCost: roundCurrency(totalMaintenanceRelatedCost),
      totalInventoryRelatedCost: roundCurrency(totalInventoryRelatedCost),
      totalNonInventoryExpenseCost: roundCurrency(totalNonInventoryExpenseCost),
      highestCostRig: highestCostRig
        ? {
            id: highestCostRig.id,
            name: highestCostRig.name,
            totalRecognizedCost: highestCostRig.totalRecognizedCost
          }
        : null,
      highestCostProject: highestCostProject
        ? {
            id: highestCostProject.id,
            name: highestCostProject.name,
            totalRecognizedCost: highestCostProject.totalRecognizedCost
          }
        : null
    },
    trendGranularity,
    costByRig,
    costByProject,
    costByMaintenanceRequest,
    spendingCategoryBreakdown,
    costTrend,
    classificationAudit
  };

  debugLog(
    "[cost-tracking][summary]",
    {
      filters: response.filters,
      approvedExpenseCount: rawExpenses.length,
      recognizedExpenseCount: expenses.length,
      recognition: spendContext.recognitionStats,
      totalRecognizedSpend: response.overview.totalRecognizedSpend,
      purposeTotals: classificationAudit.purposeTotals,
      legacyUnlinkedCount: classificationAudit.legacyUnlinkedCount,
      reconciliationDelta: classificationAudit.reconciliationDelta
    },
    { channel: "finance" }
  );

  return withLegacyFinanceDeprecationHeaders(
    NextResponse.json(response),
    "/api/cost-tracking/summary"
  );
}
