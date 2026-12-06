// Redesign A slice 1 section 6: the project overview, Simple layout. Pure helpers (no React, no database) so the rules are tested directly.
//  - One main action: Record drilling. Everything else is a plain list of links, not a row of equal buttons.
//  - The Profit card comes first and exists only when the server decided money is visible (finance:view AND costs ON). It is never drawn as $0.
//  - The budget check is ONE status line (label + headline), not the full Budget Health card (that stays in Detailed).
import type { ProjectBudgetHealth } from "@/lib/project-budget-health";
import { formatPlodDate } from "@/lib/projects-list";

export type OverviewLink = { key: string; label: string; href: string };

/** The secondary links list (Simple). `money` = the server's pageMoneyVisible result; Profit is listed only then. Setup only for a manager. */
export function projectOverviewLinks(input: { projectId: string; money: boolean; canManage: boolean; shiftLog?: boolean }): OverviewLink[] {
  const scope = `workspace=project&projectId=${encodeURIComponent(input.projectId)}`;
  return [
    { key: "drilling-reports", label: "Drilling reports", href: `/spending?${scope}&view=drilling-reports` },
    { key: "spending", label: "Spending", href: `/spending?${scope}` },
    ...(input.money ? [{ key: "profit", label: "Profit", href: `/spending/profit?${scope}` }] : []),
    ...(input.canManage ? [{ key: "setup", label: "Project setup", href: `/projects/setup?editProjectId=${encodeURIComponent(input.projectId)}` }] : []),
    // Scout F-RA8/F-RA7: the offline shift log is a full-height row here, not a small link under Record drilling.
    ...(input.shiftLog ? [{ key: "shift-log", label: "Offline shift log", href: "/offline-drilling.html" }] : [])
  ];
}

const BUDGET_LABEL: Record<ProjectBudgetHealth["verdict"], { label: string; tone: "green" | "amber" | "red" | "slate" }> = {
  ON_TRACK: { label: "On track", tone: "green" },
  WATCH: { label: "Watch closely", tone: "amber" },
  AT_RISK: { label: "At risk", tone: "red" },
  INSUFFICIENT: { label: "Needs info", tone: "amber" } // mockup pill (round1 after/project-*.png)
};

/** The one-line budget check: a status pill label and the headline the Budget Health card already computes. */
export function budgetStatusLine(health: Pick<ProjectBudgetHealth, "verdict" | "headline"> | null | undefined) {
  if (!health) return null;
  const entry = BUDGET_LABEL[health.verdict] ?? BUDGET_LABEL.INSUFFICIENT;
  return { label: entry.label, tone: entry.tone, text: health.headline };
}

// ---- Scout F-RA8: the Detailed dashboard grid (mockup project-detailed-desktop.png). Pure; these read no money field. ----

export type OverviewReport = {
  date: string | Date;
  holeNumber: string | null;
  totalMetersDrilled: number | null;
  workHours: number | null;
  toMeter: number | null;
  approvalStatus: string;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;
const time = (value: string | Date) => (value instanceof Date ? value : new Date(value)).getTime();
const round = (value: number) => Math.round(value * 100) / 100;

/** Approved metres per week (weeks start Monday, UTC calendar dates as stored), from the first to the last approved week; empty weeks are 0. */
export function metresPerWeek(reports: readonly OverviewReport[], maxWeeks = 12): { labels: string[]; values: number[] } {
  const approved = reports.filter((r) => r.approvalStatus === "APPROVED" && Number.isFinite(time(r.date)));
  if (approved.length === 0) return { labels: [], values: [] };
  const weekStart = (t: number) => {
    const day = Math.floor(t / DAY_MS);
    return (day - ((new Date(day * DAY_MS).getUTCDay() + 6) % 7)) * DAY_MS;
  };
  const totals = new Map<number, number>();
  for (const r of approved) {
    const week = weekStart(time(r.date));
    totals.set(week, (totals.get(week) ?? 0) + (Number(r.totalMetersDrilled) || 0));
  }
  const last = Math.max(...totals.keys());
  const first = Math.max(Math.min(...totals.keys()), last - (maxWeeks - 1) * 7 * DAY_MS);
  const labels: string[] = [];
  const values: number[] = [];
  for (let week = first; week <= last; week += 7 * DAY_MS) {
    const d = new Date(week);
    labels.push(`${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`);
    values.push(round(totals.get(week) ?? 0));
  }
  return { labels, values };
}

/** Deepest point reached per hole (rejected reports left out), sorted by hole name; percent is the share of the deepest hole. */
export function holeDepths(reports: readonly OverviewReport[], limit = 6): Array<{ hole: string; depth: number; percent: number }> {
  const deepest = new Map<string, { depth: number; latest: number }>();
  for (const r of reports) {
    const hole = r.holeNumber?.trim();
    if (!hole || r.approvalStatus === "REJECTED" || !Number.isFinite(Number(r.toMeter))) continue;
    const entry = deepest.get(hole) ?? { depth: 0, latest: 0 };
    deepest.set(hole, { depth: Math.max(entry.depth, Number(r.toMeter)), latest: Math.max(entry.latest, time(r.date) || 0) });
  }
  const holes = [...deepest.entries()].sort((a, b) => b[1].latest - a[1].latest).slice(0, limit);
  const max = Math.max(0, ...holes.map(([, v]) => v.depth)) || 1;
  return holes
    .map(([hole, v]) => ({ hole, depth: round(v.depth), percent: (v.depth / max) * 100 }))
    .sort((a, b) => a.hole.localeCompare(b.hole, undefined, { numeric: true }));
}

const REPORT_STATUS: Record<string, { status: string; tone: "green" | "amber" | "red" }> = {
  APPROVED: { status: "Approved", tone: "green" },
  REJECTED: { status: "Rejected", tone: "red" },
  SUBMITTED: { status: "Waiting", tone: "amber" },
  DRAFT: { status: "Draft", tone: "amber" }
};

/** The newest drilling reports as table rows: "3 Dec 2026", hole, "12 m", "11.0" hours, a status pill. */
export function recentReportRows(reports: readonly OverviewReport[], limit = 4) {
  return [...reports]
    .sort((a, b) => time(b.date) - time(a.date))
    .slice(0, limit)
    .map((r) => {
      const status = REPORT_STATUS[r.approvalStatus] ?? REPORT_STATUS.SUBMITTED;
      return {
        date: formatPlodDate(r.date) ?? "",
        hole: r.holeNumber?.trim() || "-",
        metres: `${round(Number(r.totalMetersDrilled) || 0)} m`,
        hours: (Number(r.workHours) || 0).toFixed(1),
        status: status.status,
        tone: status.tone
      };
    });
}

/** Header status pill: Active is green, every other status a plain grey pill. */
export function overviewStatusPill(status: string): { label: string; tone: "green" | "" } {
  const label = status
    .toLowerCase()
    .split("_")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ");
  return { label, tone: status === "ACTIVE" ? "green" : "" };
}
