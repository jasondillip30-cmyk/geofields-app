import { canAccess, type Permission } from "@/lib/auth/permissions";
import type { UserRole } from "@/lib/types";

export interface NavItem {
  href: string;
  label: string;
  permission?: Permission;
  anyOf?: Permission[];
  roles?: UserRole[];
}

export interface NavChildItem {
  href: string;
  label: string;
  permission: Permission;
}

export function isNavItemAllowedForRole(role: UserRole, item: NavItem) {
  if (item.roles && !item.roles.includes(role)) {
    return false;
  }
  return (item.permission && canAccess(role, item.permission)) ||
    (item.anyOf?.some((permission) => canAccess(role, permission)) ?? false);
}

export const navItems: NavItem[] = [
  { href: "/", label: "Dashboard", permission: "dashboard:view" },
  { href: "/projects", label: "Projects", permission: "projects:view" },
  { href: "/rigs", label: "Rigs", permission: "rigs:view" },
  { href: "/expenses", label: "Purchase Requests", permission: "requisitions:view" },
  { href: "/services", label: "Services", permission: "requisitions:view", roles: ["ADMIN", "MANAGER", "OFFICE"] },
  { href: "/breakdowns", label: "Breakdowns", permission: "breakdowns:view" },
  { href: "/maintenance", label: "Maintenance", permission: "maintenance:view" },
  { href: "/workshop-updates", label: "Workshop Updates", permission: "workshop-updates:view" },
  { href: "/safety-incidents", label: "Safety Incidents", permission: "safety:report" },
  { href: "/safety-incidents/hours", label: "Hours and rates", permission: "safety:report" },
  { href: "/inventory", label: "Inventory", permission: "inventory:view" },
  { href: "/approvals", label: "Approvals", permission: "reports:view" },
  { href: "/spending", label: "Project Operations", anyOf: ["finance:view", "drilling:view"] },
  { href: "/drilling-summaries", label: "Drilling Summaries", permission: "drilling:view" },
  { href: "/activity-log", label: "Activity Log", permission: "reports:view" },
  { href: "/clients", label: "Clients", permission: "clients:view" },
  { href: "/employees", label: "Employees", permission: "employees:view" },
  { href: "/settings", label: "Settings", permission: "settings:manage" },
  { href: "/inventory/suppliers", label: "Vendors", permission: "inventory:view" },
  { href: "/inventory/locations", label: "Locations", permission: "inventory:view" }
];

export const inventoryNavChildren: NavChildItem[] = [
  { href: "/inventory/items", label: "Items", permission: "inventory:view" },
  { href: "/inventory/stock-movements", label: "Stock Movements", permission: "inventory:view" },
  { href: "/inventory/suppliers", label: "Vendors", permission: "inventory:view" },
  { href: "/inventory/locations", label: "Locations", permission: "inventory:view" }
];

export const setupNavChildren: NavChildItem[] = [
  { href: "/rigs/setup", label: "Rigs", permission: "rigs:manage" },
  { href: "/projects/setup", label: "Projects", permission: "projects:manage" },
  { href: "/clients/setup", label: "Clients", permission: "clients:manage" },
  { href: "/employees/setup", label: "Employees", permission: "employees:manage" },
  { href: "/inventory/suppliers", label: "Vendors", permission: "inventory:view" },
  { href: "/inventory/locations", label: "Locations", permission: "inventory:view" }
];

// Backward-compatible export for older sidebar implementations.
export const receiptProcessingChildren: NavChildItem[] = [
  { href: "/purchasing/receipt-follow-up", label: "Complete Purchase", permission: "requisitions:view" },
  { href: "/purchasing/receipt-follow-up?view=history", label: "Intake History", permission: "requisitions:view" }
];
