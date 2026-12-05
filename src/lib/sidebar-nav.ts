import { BarChart3, Boxes, ClipboardList, Drill, Factory, Gauge, HardHat, LayoutDashboard, Settings, Wrench } from "lucide-react";

import { isNavItemAllowedForRole, navItems } from "@/lib/navigation";
import { SIDEBAR_GROUPS } from "@/lib/redesign-nav";
import type { UserRole } from "@/lib/types";
import { MODE_VISIBLE_NAV_LABELS, type WorkspaceMode } from "@/lib/workspace-mode";

export const iconMap: Record<string, typeof LayoutDashboard> = {
  Dashboard: LayoutDashboard,
  Clients: Factory,
  Projects: ClipboardList,
  "Drilling Reports": Drill,
  Breakdowns: Drill,
  "Project Operations": BarChart3,
  Approvals: ClipboardList,
  "Purchase Requests": Gauge,
  Services: ClipboardList,
  Inventory: Boxes,
  Items: Boxes,
  "Stock Movements": ClipboardList,
  Vendors: Factory,
  Locations: Factory,
  "Activity Log": ClipboardList,
  Rigs: HardHat,
  Employees: Settings,
  Maintenance: Wrench,
  "Workshop Updates": ClipboardList,
  "Safety Incidents": HardHat,
  "Hours and rates": HardHat,
  Settings: Settings
};

// Redesign A: the laptop sidebar groups are Work, Money, Workshop, Company (src/lib/redesign-nav.ts).
export const navGroups: Array<{ title: string; labels: string[] }> = SIDEBAR_GROUPS.map(({ title, labels }) => ({ title, labels: [...labels] }));

export function visibleSidebarNavGroups(role: UserRole | null, mode: WorkspaceMode) {
  if (!role) return [];

  const allowedLabels = new Set(MODE_VISIBLE_NAV_LABELS[mode]);
  const visibleByLabel = new Map(
    navItems
      .filter((item) => allowedLabels.has(item.label) && isNavItemAllowedForRole(role, item))
      .map((item) => [item.label, item])
  );

  return navGroups
    .map(({ title, labels }) => ({
      title,
      items: labels
        .map((label) => visibleByLabel.get(label))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
    }))
    .filter((group) => group.items.length > 0);
}
