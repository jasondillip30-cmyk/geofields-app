import type { UserRole } from "@/lib/types";

export type Permission =
  | "dashboard:view"
  | "clients:view"
  | "clients:manage"
  | "projects:view"
  | "projects:manage"
  | "reports:view"
  | "drilling:submit"
  | "drilling:view"
  | "breakdowns:view"
  | "breakdowns:submit"
  | "finance:view"
  | "finance:edit"
  | "expenses:manual"
  | "requisitions:view"
  | "maintenance:view"
  | "maintenance:submit"
  | "maintenance:approve"
  | "workshop-updates:view"
  | "workshop-updates:post"
  | "safety:report"
  | "mechanics:view"
  | "rigs:view"
  | "rigs:manage"
  | "inventory:view"
  | "inventory:approve"
  | "inventory:manage"
  | "employees:view"
  | "employees:manage"
  | "settings:manage";

const permissionMap: Record<UserRole, Permission[]> = {
  ADMIN: [
    "dashboard:view",
    "clients:view",
    "clients:manage",
    "projects:view",
    "projects:manage",
    "reports:view",
    "drilling:submit",
    "drilling:view",
    "breakdowns:view",
    "breakdowns:submit",
    "finance:view",
    "finance:edit",
    "expenses:manual",
    "requisitions:view",
    "maintenance:view",
    "maintenance:submit",
    "maintenance:approve",
    "workshop-updates:view",
    "mechanics:view",
    "rigs:view",
    "rigs:manage",
    "inventory:view",
    "inventory:manage",
    "employees:view",
    "employees:manage",
    // GF-6: Admin Settings (workflow switches) is Admin only.
    "settings:manage"
  ],
  MANAGER: [
    "dashboard:view",
    "clients:view",
    "clients:manage",
    "projects:view",
    "projects:manage",
    "reports:view",
    "drilling:submit",
    "drilling:view",
    "breakdowns:view",
    "finance:view",
    "finance:edit",
    "expenses:manual",
    "requisitions:view",
    "maintenance:view",
    "maintenance:approve",
    "workshop-updates:view",
    "mechanics:view",
    "rigs:view",
    "rigs:manage",
    "inventory:view",
    "inventory:manage",
    "employees:view",
    "employees:manage"
  ],
  STAFF: ["drilling:submit", "drilling:view", "projects:view", "rigs:view", "breakdowns:view", "breakdowns:submit", "inventory:view"],
  OFFICE: [
    "dashboard:view",
    "clients:view",
    "clients:manage",
    "projects:view",
    "projects:manage",
    "reports:view",
    "drilling:submit",
    "drilling:view",
    "breakdowns:view",
    "finance:view",
    "expenses:manual",
    "requisitions:view",
    "maintenance:view",
    "mechanics:view",
    "rigs:view",
    "inventory:view",
    "inventory:approve",
    "workshop-updates:view",
    "employees:view",
  ],
  MECHANIC: [
    "workshop-updates:view",
    "workshop-updates:post",
    "maintenance:view",
    "maintenance:submit",
    "rigs:view",
    "mechanics:view",
    "inventory:view",
    "requisitions:view",
    "breakdowns:view",
    "breakdowns:submit"
  ],
  FIELD: [
    "drilling:submit",
    "drilling:view",
    "projects:view",
    "rigs:view",
    "breakdowns:view",
    "breakdowns:submit"
  ]
};

export function canAccess(role: UserRole, permission: Permission) {
  if (permission === "safety:report") return Object.hasOwn(permissionMap, role);
  return permissionMap[role].includes(permission);
}

export function requirePermission(role: UserRole, permission: Permission) {
  if (!canAccess(role, permission)) {
    throw new Error(`Role ${role} is not permitted for action ${permission}`);
  }
}

export const rolePermissionMatrix = permissionMap;
