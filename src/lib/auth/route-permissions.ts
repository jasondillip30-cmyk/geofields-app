import type { Permission } from "@/lib/auth/permissions";

const routePermissionMap: Array<{ prefix: string; permission: Permission }> = [
  { prefix: "/executive-overview", permission: "finance:view" },
  { prefix: "/alerts-center", permission: "finance:view" },
  { prefix: "/data-quality/linkage-center", permission: "finance:view" },
  { prefix: "/clients", permission: "clients:view" },
  { prefix: "/projects", permission: "projects:view" },
  { prefix: "/employees", permission: "employees:view" },
  { prefix: "/drilling-reports", permission: "drilling:view" },
  { prefix: "/drilling-summaries", permission: "drilling:view" },
  // Redesign A rework: the one-screen plod form.
  { prefix: "/plod", permission: "drilling:submit" },
  { prefix: "/approvals", permission: "reports:view" },
  { prefix: "/breakdowns", permission: "breakdowns:view" },
  { prefix: "/spending/profit", permission: "finance:view" },
  { prefix: "/spending/expenses", permission: "finance:view" },
  { prefix: "/spending", permission: "drilling:view" },
  { prefix: "/revenue", permission: "finance:view" },
  { prefix: "/expenses", permission: "requisitions:view" },
  { prefix: "/services", permission: "requisitions:view" },
  { prefix: "/purchasing/receipt-follow-up", permission: "requisitions:view" },
  { prefix: "/cost-tracking", permission: "finance:view" },
  { prefix: "/inventory", permission: "inventory:view" },
  { prefix: "/profit", permission: "finance:view" },
  { prefix: "/forecasting", permission: "finance:view" },
  { prefix: "/activity-log", permission: "reports:view" },
  { prefix: "/settings", permission: "settings:manage" },
  { prefix: "/setup", permission: "settings:manage" },
  { prefix: "/choose-plan", permission: "settings:manage" },
  { prefix: "/platform", permission: "settings:manage" },
  { prefix: "/rigs", permission: "rigs:view" },
  { prefix: "/maintenance", permission: "maintenance:view" },
  { prefix: "/workshop-updates", permission: "workshop-updates:view" },
  { prefix: "/safety-incidents", permission: "safety:report" },
  { prefix: "/mechanics", permission: "mechanics:view" },
  { prefix: "/reports", permission: "reports:view" },
  { prefix: "/workspace-launch", permission: "rigs:view" },
  { prefix: "/", permission: "dashboard:view" }
];

/** The signed-in person's own account pages (2FA setup, spec 3.1): any role, no company permission. */
const ACCOUNT_PAGES = "/account";

export function getPermissionForPath(pathname: string): Permission | null {
  if (pathname === ACCOUNT_PAGES || pathname.startsWith(`${ACCOUNT_PAGES}/`)) return null;
  const sorted = [...routePermissionMap].sort((a, b) => b.prefix.length - a.prefix.length);
  const match = sorted.find((entry) => pathname === entry.prefix || pathname.startsWith(`${entry.prefix}/`));
  return match?.permission ?? null;
}
