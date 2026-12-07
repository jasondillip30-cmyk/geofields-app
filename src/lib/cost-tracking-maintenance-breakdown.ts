import type { ClassifiedApprovedSpendRow } from "@/lib/approved-spend-classification";

interface MaintenanceBreakdownAccumulator {
  key: string;
  type: "MAINTENANCE" | "BREAKDOWN";
  id: string;
  totalLinkedCost: number;
  linkedPurchaseCount: number;
  rigId: string | null;
}

export function buildMaintenanceBreakdownLinkedTotals(rows: ClassifiedApprovedSpendRow[]) {
  const totals = new Map<string, MaintenanceBreakdownAccumulator>();
  for (const row of rows) {
    const id = row.breakdownReportId || row.maintenanceRequestId;
    if (!id || row.purposeBucket === "STOCK_REPLENISHMENT") {
      continue;
    }

    const type = row.breakdownReportId ? "BREAKDOWN" : "MAINTENANCE";
    const key = `${type.toLowerCase()}:${id}`;
    const entry = totals.get(key) || { key, type, id, totalLinkedCost: 0, linkedPurchaseCount: 0, rigId: null };
    entry.totalLinkedCost += row.amount;
    entry.linkedPurchaseCount += 1;
    entry.rigId ??= row.linkedRigId || null;
    totals.set(key, entry);
  }
  return totals;
}
