// Shared age buckets for Approvals badges: under 24h, 24h to under 3 days, and 3 days or more.
export type PendingAgeBucket = "UNDER_24_HOURS" | "OVER_24_HOURS" | "OVER_3_DAYS";

export type PendingAgeCounts = {
  under24: number;
  over24: number;
  over3d: number;
};

export function pendingAgeBucket(
  value: Date | string | number | null | undefined,
  now: number = Date.now()
): PendingAgeBucket | null {
  const timestamp =
    value instanceof Date ? value.getTime() : typeof value === "number" ? value : value ? new Date(value).getTime() : Number.NaN;
  if (!Number.isFinite(timestamp)) return null;
  const hours = Math.max(0, (now - timestamp) / (1000 * 60 * 60));
  if (hours >= 72) return "OVER_3_DAYS";
  if (hours >= 24) return "OVER_24_HOURS";
  return "UNDER_24_HOURS";
}

export function pendingAgeCounts(
  values: Array<Date | string | number | null | undefined>,
  now: number = Date.now()
): PendingAgeCounts {
  const counts: PendingAgeCounts = { under24: 0, over24: 0, over3d: 0 };
  for (const value of values) {
    const bucket = pendingAgeBucket(value, now);
    if (bucket === "OVER_3_DAYS") counts.over3d += 1;
    else if (bucket === "OVER_24_HOURS") counts.over24 += 1;
    else if (bucket === "UNDER_24_HOURS") counts.under24 += 1;
  }
  return counts;
}

export function addPendingAgeCounts(into: PendingAgeCounts, part: PendingAgeCounts) {
  into.under24 += part.under24;
  into.over24 += part.over24;
  into.over3d += part.over3d;
  return into;
}

export function readPendingAgeCounts(counts: unknown): PendingAgeCounts | null {
  if (!counts || typeof counts !== "object") return null;
  const value = counts as Record<string, unknown>;
  if (typeof value.under24 !== "number" || typeof value.over24 !== "number" || typeof value.over3d !== "number") {
    return null;
  }
  return { under24: value.under24, over24: value.over24, over3d: value.over3d };
}
