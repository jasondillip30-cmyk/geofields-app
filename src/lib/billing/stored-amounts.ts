// F-P1 / F-P3 (stored amount is the truth): the money routes (dashboard, profit, revenue, summary report) read each drill report's STORED billableAmount, exactly as the
// drilling-report list and the spending summary do. The only read-time recompute is the shared legacy rule in report-billable.ts (stored 0 + the report has billable lines + not
// before the project start): such a row is priced from its lines with the rate in force on its date. Reports with a non-zero stored amount, or no lines, cost no extra query.
import type { ScopedPrismaClient, ScopedTransactionClient } from "@/lib/db/scoped-prisma";
import { reportBillableAmount, reportRateSelect, shouldRecomputeLegacyAmount } from "./report-billable";

type Db = ScopedTransactionClient | Pick<ScopedPrismaClient, "drillReportBillableLine" | "project" | "projectBillingRateItem">;
type StoredReport = { id: string; projectId: string; date: Date; totalMetersDrilled: number; billableAmount: number };

const CHUNK = 2000;
const chunks = <T,>(items: T[]) => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));

export async function withStoredBillableAmounts<T extends StoredReport>(db: Db, reports: T[]): Promise<T[]> {
  const zero = reports.filter((report) => Number(report.billableAmount) === 0);
  if (zero.length === 0) return reports;
  const lines = new Map<string, Array<{ itemCode: string; unit: string; quantity: number }>>();
  for (const ids of chunks(zero.map((report) => report.id))) {
    const rows = await db.drillReportBillableLine.findMany({ where: { drillReportId: { in: ids } }, select: { drillReportId: true, itemCode: true, unit: true, quantity: true } });
    for (const row of rows) lines.set(row.drillReportId, [...(lines.get(row.drillReportId) ?? []), { itemCode: row.itemCode, unit: row.unit, quantity: row.quantity }]);
  }
  const withLines = zero.filter((report) => (lines.get(report.id)?.length ?? 0) > 0);
  if (withLines.length === 0) return reports;
  const projectIds = [...new Set(withLines.map((report) => report.projectId))];
  const [projects, rates] = await Promise.all([
    db.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, startDate: true } }),
    db.projectBillingRateItem.findMany({ where: { projectId: { in: projectIds }, isActive: true }, select: reportRateSelect })
  ]);
  const start = new Map(projects.map((project) => [project.id, project.startDate]));
  const priced = new Map<string, number>();
  for (const report of withLines) {
    const projectStart = start.get(report.projectId);
    if (!projectStart) continue;
    const billableLines = lines.get(report.id)!;
    if (!shouldRecomputeLegacyAmount({ billableAmount: report.billableAmount, date: report.date, billableLines }, projectStart)) continue;
    priced.set(report.id, reportBillableAmount({ billableAmount: report.billableAmount, date: report.date, billableLines, totalMetersDrilled: report.totalMetersDrilled }, {
      projectStart, rates: rates.filter((rate) => rate.projectId === report.projectId), contractRatePerM: 0
    }));
  }
  return priced.size === 0 ? reports : reports.map((report) => (priced.has(report.id) ? { ...report, billableAmount: priced.get(report.id)! } : report));
}
