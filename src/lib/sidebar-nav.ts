import { BarChart3, Boxes, ClipboardList, Drill, Factory, Gauge, HardHat, LayoutDashboard, Settings, Wrench } from "lucide-react";

import { isNavItemAllowedForRole, navItems } from "@/lib/navigation";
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

export const navGroups: Array<{ title: string; labels: string[] }> = [
  {
    title: "Core Workflow",
    labels: [
      "Dashboard",
      "Projects",
      "Purchase Requests",
      "Services",
      "Clients",
      "Employees",
      "Rigs",
      "Breakdowns",
      "Maintenance",
      "Workshop Updates",
      "Safety Incidents",
      "Hours and rates",
      "Inventory",
      "Approvals"
    ]
  },
  {
    title: "Profitability",
    labels: ["Project Operations"]
  },
  {
    title: "System",
    labels: ["Activity Log", "Settings"]
  }
];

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
