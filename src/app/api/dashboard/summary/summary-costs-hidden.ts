// dec4 §1 cost toggle, Scout F-CT4: with costs hidden the dashboard is rebuilt from an ALLOW-LIST of operational fields on the server.
// Key-name redaction alone leaked recognized spend, category totals and the whole profit forecast, so nothing outside this list is sent.
type Payload = Record<string, unknown>;
const SNAPSHOT_KEYS = [
  "totalClients", "totalProjects", "totalRigs", "activeRigs", "idleRigs", "maintenanceRigs", "totalMeters",
  "pendingApprovals", "rejectedThisWeek", "approvedToday", "approvalBreakdown", "inventoryLowStockCount", "inventoryOutOfStockCount"
] as const;
const pick = (source: unknown, keys: readonly string[]) => {
  const rec = (source && typeof source === "object" ? source : {}) as Record<string, unknown>;
  return Object.fromEntries(keys.filter((k) => k in rec).map((k) => [k, rec[k]]));
};

/** Operational dashboard only: counts, approvals, meters, rig status and project assignments without rates. No revenue, spend, profit or forecast. */
export function dashboardWithoutCosts(payload: Payload): Payload {
  const assignments = Array.isArray(payload.projectAssignments) ? payload.projectAssignments : [];
  return {
    costsHidden: true,
    filters: payload.filters,
    snapshot: pick(payload.snapshot, SNAPSHOT_KEYS),
    trendGranularity: payload.trendGranularity,
    metersTrend: payload.metersTrend,
    rigStatusData: payload.rigStatusData,
    expenseStatusCounts: payload.expenseStatusCounts,
    projectAssignments: assignments.map((row) => pick(row, ["id", "name", "location", "status", "assignedRigCode"]))
  };
}
