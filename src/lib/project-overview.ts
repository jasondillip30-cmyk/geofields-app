// Redesign A slice 1 section 6: the project overview, Simple layout. Pure helpers (no React, no database) so the rules are tested directly.
//  - One main action: Record drilling. Everything else is a plain list of links, not a row of equal buttons.
//  - The Profit card comes first and exists only when the server decided money is visible (finance:view AND costs ON). It is never drawn as $0.
//  - The budget check is ONE status line (label + headline), not the full Budget Health card (that stays in Detailed).
import type { ProjectBudgetHealth } from "@/lib/project-budget-health";

export type OverviewLink = { key: string; label: string; href: string };

/** The secondary links list (Simple). `money` = the server's pageMoneyVisible result; Profit is listed only then. Setup only for a manager. */
export function projectOverviewLinks(input: { projectId: string; money: boolean; canManage: boolean }): OverviewLink[] {
  const scope = `workspace=project&projectId=${encodeURIComponent(input.projectId)}`;
  return [
    { key: "drilling-reports", label: "Drilling reports", href: `/spending?${scope}&view=drilling-reports` },
    { key: "spending", label: "Spending", href: `/spending?${scope}` },
    ...(input.money ? [{ key: "profit", label: "Profit", href: `/spending/profit?${scope}` }] : []),
    ...(input.canManage ? [{ key: "setup", label: "Project setup", href: `/projects/setup?editProjectId=${encodeURIComponent(input.projectId)}` }] : [])
  ];
}

const BUDGET_LABEL: Record<ProjectBudgetHealth["verdict"], { label: string; tone: "green" | "amber" | "red" | "slate" }> = {
  ON_TRACK: { label: "On track", tone: "green" },
  WATCH: { label: "Watch closely", tone: "amber" },
  AT_RISK: { label: "At risk", tone: "red" },
  INSUFFICIENT: { label: "Not enough information", tone: "slate" }
};

/** The one-line budget check: a status pill label and the headline the Budget Health card already computes. */
export function budgetStatusLine(health: Pick<ProjectBudgetHealth, "verdict" | "headline"> | null | undefined) {
  if (!health) return null;
  const entry = BUDGET_LABEL[health.verdict] ?? BUDGET_LABEL.INSUFFICIENT;
  return { label: entry.label, tone: entry.tone, text: health.headline };
}
