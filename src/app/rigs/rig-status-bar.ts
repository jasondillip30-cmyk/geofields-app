const rigStatuses = [
  { key: "ACTIVE", label: "Active", tone: "good" },
  { key: "IDLE", label: "Idle", tone: "idle" },
  { key: "MAINTENANCE", label: "Maintenance", tone: "warn" },
  { key: "BREAKDOWN", label: "Breakdown", tone: "danger" },
] as const;

export function rigStatusSegments(rigs: readonly { status: string }[]) {
  return rigStatuses.map((status) => ({
    ...status,
    count: rigs.filter((rig) => rig.status === status.key).length,
  }));
}

export function rigStatusTitle(count: number, isScoped: boolean) {
  return `${count} ${count === 1 ? "rig" : "rigs"}${isScoped ? " in scope" : ""}`;
}

export function nextStatusFilter(current: string, key: string) {
  return current === key ? "ALL" : key;
}

type StatusFilterRig = {
  status: string;
  condition?: string;
  conditionScore?: number;
};

export function filterRigsByStatus<T extends StatusFilterRig>(rigs: readonly T[], statusFilter: string): T[] {
  if (statusFilter === "ALL") return [...rigs];
  if (statusFilter === "NEEDS_ATTENTION") {
    return rigs.filter(
      (rig) =>
        rig.status === "BREAKDOWN" ||
        rig.status === "MAINTENANCE" ||
        ["POOR", "CRITICAL"].includes((rig.condition || "").toUpperCase()) ||
        (rig.conditionScore ?? 100) < 45
    );
  }
  return rigs.filter((rig) => rig.status === statusFilter);
}
