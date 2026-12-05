// Scout F-CT5: with costs OFF the dashboard tiles must show "Hidden", never a real-looking $0 or 0.0%.
// Pure (no DB). The production path is dashboardWithoutCosts (server) -> normalize -> dashboardFinancialKpiValues (tiles).
import assert from "node:assert/strict";

import { dashboardWithoutCosts } from "../src/app/api/dashboard/summary/summary-costs-hidden";
import {
  dashboardFinancialKpiValues,
  dashboardHidesFinancials,
  HIDDEN_FINANCIAL,
  normalizeDashboardSummaryPayload
} from "../src/components/dashboard/company-dashboard-helpers";
import { emptySummary } from "../src/components/dashboard/company-dashboard-types";
import { formatCurrency } from "../src/lib/utils";

const zeroMoney = formatCurrency(0);
assert.equal(zeroMoney, "$0", "formatCurrency(0) is the false-zero the tiles used to show");

const visible = {
  ...emptySummary,
  snapshot: { ...emptySummary.snapshot, totalRevenue: 0, totalExpenses: 0, grossProfit: 0, totalMeters: 10 }
};

const realZero = dashboardFinancialKpiValues(true, visible);
assert.equal(realZero.hidden, false);
assert.deepEqual([realZero.revenue, realZero.expenses, realZero.profit, realZero.margin], [zeroMoney, zeroMoney, zeroMoney, "0.0%"]);

const earned = dashboardFinancialKpiValues(true, {
  snapshot: { totalRevenue: 200, totalExpenses: 50, grossProfit: 150 }
});
assert.equal(earned.hidden, false);
assert.deepEqual([earned.revenue, earned.expenses, earned.profit, earned.margin], [formatCurrency(200), formatCurrency(50), formatCurrency(150), "75.0%"]);

// Session costsVisible is off: hide even if a stale payload still has numbers.
const fromSession = dashboardFinancialKpiValues(false, {
  snapshot: { totalRevenue: 999, totalExpenses: 1, grossProfit: 998 }
});
assert.equal(fromSession.hidden, true);
assert.deepEqual([fromSession.revenue, fromSession.expenses, fromSession.profit, fromSession.margin], [
  HIDDEN_FINANCIAL, HIDDEN_FINANCIAL, HIDDEN_FINANCIAL, HIDDEN_FINANCIAL
]);
for (const value of [fromSession.revenue, fromSession.expenses, fromSession.profit, fromSession.margin]) {
  assert.notEqual(value, zeroMoney);
  assert.notEqual(value, "0.0%");
}

// Missing server fields (allow-list snapshot), including after normalize fills zeros.
const rawHidden = dashboardWithoutCosts({
  snapshot: {
    totalClients: 2, totalProjects: 1, totalRigs: 1, activeRigs: 1, idleRigs: 0, maintenanceRigs: 0, totalMeters: 10,
    totalRevenue: 4321.09, totalExpenses: 5555.55, grossProfit: -1234.46, pendingApprovals: 0, rejectedThisWeek: 0, approvedToday: 0
  },
  profitForecast: { forecastNext7Profit: 10, forecastNext30Profit: 20 },
  filters: { from: "2026-02-01", to: "2026-02-28" }
});
assert.equal(rawHidden.costsHidden, true);
assert.equal("totalRevenue" in (rawHidden.snapshot as object), false);

const fromMissingFields = dashboardFinancialKpiValues(true, rawHidden as never);
assert.equal(fromMissingFields.hidden, true, "missing server fields hide the tiles even if the session still says costs are visible");
assert.equal(fromMissingFields.margin, HIDDEN_FINANCIAL);
assert.notEqual(fromMissingFields.margin, "0.0%");

const normalized = normalizeDashboardSummaryPayload(rawHidden as never);
assert.equal(normalized.costsHidden, true, "normalize keeps costsHidden so ?? 0 defaults are not treated as a real zero");
assert.equal(normalized.snapshot.totalRevenue, 0, "normalize still fills the typed zeros");
const afterNormalize = dashboardFinancialKpiValues(undefined, normalized);
assert.equal(afterNormalize.hidden, true);
assert.deepEqual([afterNormalize.revenue, afterNormalize.expenses, afterNormalize.profit, afterNormalize.margin], [
  HIDDEN_FINANCIAL, HIDDEN_FINANCIAL, HIDDEN_FINANCIAL, HIDDEN_FINANCIAL
]);
assert.notEqual(afterNormalize.revenue, zeroMoney);
assert.notEqual(afterNormalize.margin, "0.0%");

assert.equal(dashboardHidesFinancials(undefined, { costsHidden: true, snapshot: visible.snapshot }), true);
assert.equal(dashboardHidesFinancials(true, visible), false);
assert.equal(dashboardHidesFinancials(null, { snapshot: { totalClients: 1 } }), true, "any omitted money field hides the set");

console.log("dashboard cost tiles passed: Hidden (not $0 / 0.0%) when costsVisible is false or server fields are missing; real zeros still show when costs are visible");
