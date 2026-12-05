import { canonicalUnit, decToCents, mulDec, normalizeItemCode, ratesInForce, toDec, type RateLine } from "@/lib/billing/summary-billable";
import { hasStoredBillableAmount, isBeforeProjectStart, isoDay, shouldRecomputeLegacyAmount } from "@/lib/billing/report-billable";

interface BillableLineInput {
  itemCode: string;
  quantity: number;
  unit: string;
}

interface DrillReportInput {
  date?: Date | string;
  billableLines?: BillableLineInput[] | null;
  /** The STORED report amount. When given (spending summary), the breakdown adds up to it exactly: see STORED_ADJUSTMENT_CODE. */
  billableAmount?: number | string | null;
}

/** Row that makes the breakdown add up to the stored report amounts (a rate or contract edit after pricing, or a report priced by the contract fallback, is not a line x rate). */
export const STORED_ADJUSTMENT_CODE = "STORED_ADJUSTMENT";

interface BillingRateItemInput {
  itemCode: string;
  label: string;
  unit: string;
  unitRate: number;
  effectiveFrom?: Date | string | null;
  effectiveTo?: Date | string | null;
  originalCurrency?: string | null;
  fxRate?: unknown | null;
  isActive?: boolean;
}

export interface ProjectRevenueLineItem {
  itemCode: string;
  label: string;
  unit: string;
  quantity: number;
  unitRate: number;
  revenue: number;
}

export interface ProjectRevenueCalculationResult {
  lineItems: ProjectRevenueLineItem[];
  totalRevenue: number;
}

export function calculateProjectRevenueFromBillableLines(options: {
  approvedReports: DrillReportInput[];
  activeRateItems: BillingRateItemInput[];
  /** When set, each report is priced with the rate in force on its date (NULL from = this start). */
  projectStart?: Date | string | null;
}): ProjectRevenueCalculationResult {
  try {
    if (options.projectStart) {
      return revenueByRateInForce(options.approvedReports, options.activeRateItems, options.projectStart);
    }
    return revenueByCurrentRate(options.approvedReports, options.activeRateItems);
  } catch {
    return {
      lineItems: [],
      totalRevenue: 0
    };
  }
}

/** Spending summary path: quantity x the rate in force on each report's date, exact half-up, one row per code+rate. */
function revenueByRateInForce(
  reports: DrillReportInput[],
  rateItems: BillingRateItemInput[],
  projectStart: Date | string
): ProjectRevenueCalculationResult {
  const rateLines: Array<RateLine & { label: string; held: boolean }> = rateItems
    .filter((item) => item.isActive !== false)
    .map((item) => {
      const itemCode = normalizeItemCode(item.itemCode);
      const label = typeof item.label === "string" ? item.label.trim() : "";
      const unit = typeof item.unit === "string" ? item.unit.trim() : "";
      const unitRate = Number(item.unitRate ?? 0);
      if (!itemCode || !label || !unit || !Number.isFinite(unitRate) || unitRate < 0) return null;
      return {
        itemCode,
        label,
        unit,
        unitRate,
        effectiveFrom: item.effectiveFrom ? isoDay(item.effectiveFrom) : null,
        effectiveTo: item.effectiveTo ? isoDay(item.effectiveTo) : null,
        held: Boolean(item.originalCurrency && item.originalCurrency.trim().toUpperCase() !== "USD" && (item.fxRate === null || item.fxRate === undefined))
      };
    })
    .filter((item): item is RateLine & { label: string; held: boolean } => Boolean(item));

  const groups = new Map<string, ProjectRevenueLineItem>();
  let adjustment = 0;
  for (const report of reports) {
    if (!report.date) continue;
    const beforeStart = isBeforeProjectStart(report.date, projectStart);
    let reportRows = 0;
    if (!beforeStart) {
      const inForce = new Map(
        ratesInForce(rateLines, isoDay(report.date), isoDay(projectStart)).map((row) => [row.itemCode, row as RateLine & { label: string; held: boolean }])
      );
      const lines = Array.isArray(report.billableLines) ? report.billableLines : [];
      for (const line of lines) {
        const itemCode = normalizeItemCode(line.itemCode);
        const rate = inForce.get(itemCode);
        if (!itemCode || !rate || rate.held) continue;
        const quantity = Number(line.quantity ?? 0);
        if (!Number.isFinite(quantity) || quantity < 0) continue;
        if (canonicalUnit(line.unit) !== canonicalUnit(rate.unit)) continue;
        const revenue = Number(decToCents(mulDec(toDec(quantity), toDec(rate.unitRate))));
        reportRows = Number((reportRows + revenue).toFixed(2));
        const key = `${itemCode}\t${rate.unitRate}\t${rate.unit}`;
        const current = groups.get(key);
        if (current) {
          current.quantity += quantity;
          current.revenue = Number((current.revenue + revenue).toFixed(2));
        } else {
          groups.set(key, {
            itemCode: rate.itemCode,
            label: rate.label,
            unit: rate.unit,
            quantity,
            unitRate: rate.unitRate,
            revenue
          });
        }
      }
    }
    // F-P3: the stored amount is the truth (same rule as the list). Only a legacy never-priced row (stored 0 + lines + not before the project start) takes the live price.
    if (report.billableAmount !== undefined && report.billableAmount !== null) {
      const stored = hasStoredBillableAmount(report.billableAmount) ? Number(report.billableAmount) : 0;
      const target = shouldRecomputeLegacyAmount({ billableAmount: stored, date: report.date, billableLines: report.billableLines }, projectStart) ? reportRows : stored;
      adjustment = Number((adjustment + (target - reportRows)).toFixed(2));
    }
  }
  if (Math.abs(adjustment) >= 0.005) {
    groups.set(STORED_ADJUSTMENT_CODE, { itemCode: STORED_ADJUSTMENT_CODE, label: "Adjustment to stored report amounts", unit: "", quantity: 0, unitRate: 0, revenue: adjustment });
  }
  return finish(Array.from(groups.values()));
}

/** Undated path kept for callers that have not moved onto dated rates (existing unit tests). */
function revenueByCurrentRate(reports: DrillReportInput[], rateItems: BillingRateItemInput[]): ProjectRevenueCalculationResult {
  const rateItemByCode = new Map(
    rateItems
      .map((item) => normalizeRateItem(item))
      .filter((item): item is BillingRateItemInput => Boolean(item))
      .map((item) => [normalizeItemCode(item.itemCode), item])
  );

  const quantityByCode = new Map<string, number>();

  for (const report of reports) {
    const lines = Array.isArray(report.billableLines) ? report.billableLines : [];
    for (const line of lines) {
      const itemCode = normalizeItemCode(line.itemCode);
      const rateItem = rateItemByCode.get(itemCode);
      if (!itemCode || !rateItem) {
        continue;
      }

      const quantity = Number(line.quantity ?? 0);
      if (!Number.isFinite(quantity) || quantity < 0) {
        continue;
      }

      if (!unitsMatch(line.unit, rateItem.unit)) {
        continue;
      }

      quantityByCode.set(itemCode, (quantityByCode.get(itemCode) || 0) + quantity);
    }
  }

  const lineItems: ProjectRevenueLineItem[] = [];
  for (const [itemCode, quantity] of quantityByCode.entries()) {
    const rateItem = rateItemByCode.get(itemCode);
    if (!rateItem) {
      continue;
    }
    if (!Number.isFinite(quantity) || quantity < 0) {
      continue;
    }

    const unitRate = Number(rateItem.unitRate ?? 0);
    if (!Number.isFinite(unitRate) || unitRate < 0) {
      continue;
    }

    const revenue = quantity * unitRate;
    if (!Number.isFinite(revenue)) {
      continue;
    }

    lineItems.push({
      itemCode: rateItem.itemCode,
      label: rateItem.label,
      unit: rateItem.unit,
      quantity,
      unitRate,
      revenue
    });
  }
  return finish(lineItems);
}

function finish(lineItems: ProjectRevenueLineItem[]): ProjectRevenueCalculationResult {
  lineItems.sort((left, right) => right.revenue - left.revenue);
  const totalRevenue = lineItems.reduce((sum, item) => sum + item.revenue, 0);
  return {
    lineItems,
    totalRevenue: Number.isFinite(totalRevenue) ? totalRevenue : 0
  };
}

function normalizeRateItem(value: BillingRateItemInput): BillingRateItemInput | null {
  const itemCode = normalizeItemCode(value.itemCode);
  const label = typeof value.label === "string" ? value.label.trim() : "";
  const unit = typeof value.unit === "string" ? value.unit.trim() : "";
  const unitRate = Number(value.unitRate ?? 0);

  if (!itemCode || !label || !unit || !Number.isFinite(unitRate) || unitRate < 0) {
    return null;
  }

  return {
    itemCode: value.itemCode,
    label,
    unit,
    unitRate
  };
}

function unitsMatch(sourceUnit: string, targetUnit: string) {
  return sourceUnit.trim().toLowerCase() === targetUnit.trim().toLowerCase();
}
