import type { UserRole } from "@/lib/types";

export type RoleScopedRequisitionType =
  | "LIVE_PROJECT_PURCHASE"
  | "INVENTORY_STOCK_UP"
  | "MAINTENANCE_PURCHASE"
  | "PROJECT_SERVICE";

const ALL_REQUISITION_TYPES: RoleScopedRequisitionType[] = [
  "LIVE_PROJECT_PURCHASE",
  "INVENTORY_STOCK_UP",
  "MAINTENANCE_PURCHASE",
  "PROJECT_SERVICE"
];

const ROLE_REQUISITION_TYPES: Partial<Record<UserRole, RoleScopedRequisitionType[]>> = {
  FIELD: ["LIVE_PROJECT_PURCHASE"],
  MECHANIC: ["INVENTORY_STOCK_UP"]
};

const WORKSHOP_REQUISITION_TYPES: RoleScopedRequisitionType[] = ["INVENTORY_STOCK_UP"];
// GF-7: Office, Manager and Admin can also raise a non-stock project service request
// (truck/crane hire, other site service, pump-to-rig fuel). Field and Mechanic cannot.
const OFFICE_REQUISITION_TYPES: RoleScopedRequisitionType[] = ["INVENTORY_STOCK_UP", "PROJECT_SERVICE"];

const ROLE_CREATABLE_REQUISITION_TYPES: Record<UserRole, RoleScopedRequisitionType[]> = {
  ADMIN: OFFICE_REQUISITION_TYPES,
  MANAGER: OFFICE_REQUISITION_TYPES,
  OFFICE: OFFICE_REQUISITION_TYPES,
  MECHANIC: WORKSHOP_REQUISITION_TYPES,
  FIELD: [],
  STAFF: []
};

export function getAllowedRequisitionTypesForRole(role: UserRole | null | undefined) {
  if (!role) {
    return ALL_REQUISITION_TYPES;
  }
  return ROLE_REQUISITION_TYPES[role] || ALL_REQUISITION_TYPES;
}

export function isRequisitionTypeAllowedForRole(
  role: UserRole | null | undefined,
  type: string
) {
  return getAllowedRequisitionTypesForRole(role).includes(type as RoleScopedRequisitionType);
}

export function getCreatableRequisitionTypesForRole(
  role: UserRole | null | undefined
) {
  if (!role) {
    return WORKSHOP_REQUISITION_TYPES;
  }
  return ROLE_CREATABLE_REQUISITION_TYPES[role];
}

export function isRequisitionTypeCreatableForRole(
  role: UserRole | null | undefined,
  type: string
) {
  return getCreatableRequisitionTypesForRole(role).includes(
    type as RoleScopedRequisitionType
  );
}

export function getRoleForcedRequisitionType(role: UserRole | null | undefined) {
  // PROJECT_SERVICE has its own "Record a service" form, so the workshop request card still
  // sees a single creatable type and keeps its fixed stock-up behaviour.
  const allowedTypes = getCreatableRequisitionTypesForRole(role).filter(
    (type) => type !== "PROJECT_SERVICE"
  );
  if (allowedTypes.length !== 1) {
    return null;
  }
  return allowedTypes[0];
}
