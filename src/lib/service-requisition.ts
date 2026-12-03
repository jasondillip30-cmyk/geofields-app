// GF-7: non-stock "project service" requests (truck hire, crane hire, other site services, and
// pump-to-rig fuel). The request is stored in the existing purchase-requisition JSON (no schema change).
// A request or an approval is never a cost. The cost is recognised once, when the invoice is posted
// as an expense-only receipt against the approved request. No inventory movement is ever written.

// Q12 (Jason, 2 Dec 2026): OTHER records other non-stock project spends (camp food, travel, misc.)
// through the same request-and-invoice path, so receipts still always need a request (A4).
export const SERVICE_TYPES = ["TRUCK_HIRE", "CRANE_HIRE", "OTHER_SITE_SERVICE", "PUMP_TO_RIG_FUEL", "OTHER"] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];
export const SERVICE_CURRENCIES = ["USD", "TZS"] as const;
export type ServiceCurrency = (typeof SERVICE_CURRENCIES)[number];

interface ServiceTypeDefinition {
  label: string;
  // Derived, never typed by the user: the expense category the posted invoice gets.
  expenseCategory: "Transport" | "Rentals" | "Fuel" | "Other";
  // A rig is required for hire of a truck or crane (decision 19:55). Optional for the rest.
  rigRequired: boolean;
}

export const SERVICE_TYPE_DEFINITIONS: Record<ServiceType, ServiceTypeDefinition> = {
  TRUCK_HIRE: { label: "Truck hire (rig move)", expenseCategory: "Transport", rigRequired: true },
  CRANE_HIRE: { label: "Crane hire", expenseCategory: "Rentals", rigRequired: true },
  OTHER_SITE_SERVICE: { label: "Other site service", expenseCategory: "Transport", rigRequired: false },
  PUMP_TO_RIG_FUEL: { label: "Fuel pumped to rig", expenseCategory: "Fuel", rigRequired: false },
  OTHER: { label: "Other (camp food, travel, misc.)", expenseCategory: "Other", rigRequired: false }
};

// "Other" needs a short note saying what the spend is, so the posted cost is not anonymous.
export function isServiceNoteRequired(type: ServiceType) {
  return type === "OTHER";
}

export interface ServiceDetails {
  serviceType: ServiceType;
  // Date the cost should hit the project (YYYY-MM-DD). The posted receipt date must be on the invoice.
  serviceDate: string;
  // Informational only. Never recognised as cost; the posted invoice amount is the cost.
  estimatedAmount: number | null;
  estimateCurrency: ServiceCurrency | null;
  // Pump-to-rig fuel only: litres expected. Informational; litres must not also be entered as
  // consumables on a drilling report, or the project would be charged twice.
  litres: number | null;
}

export function parseServiceType(value: unknown): ServiceType | null {
  return typeof value === "string" && (SERVICE_TYPES as readonly string[]).includes(value)
    ? (value as ServiceType)
    : null;
}

export function parseServiceCurrency(value: unknown): ServiceCurrency | null {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  return normalized === "USD" || normalized === "TZS" ? normalized : null;
}

export function serviceTypeLabel(type: ServiceType) {
  return SERVICE_TYPE_DEFINITIONS[type].label;
}

export function serviceExpenseCategory(type: ServiceType) {
  return SERVICE_TYPE_DEFINITIONS[type].expenseCategory;
}

export function isServiceRigRequired(type: ServiceType) {
  return SERVICE_TYPE_DEFINITIONS[type].rigRequired;
}

// Roles that may raise a service request or post its invoice (Field and Mechanic never do).
export function canRaiseOrPostServiceRequisition(role: string | null | undefined) {
  return role === "OFFICE" || role === "MANAGER" || role === "ADMIN";
}

// Only a Manager or Admin approves, never Office, and never the person who raised it
// (including a Manager). Workshop switch S4 (restock self-approval) does not apply here.
export function canReviewServiceRequisition(
  role: string | null | undefined,
  reviewerId: string | null | undefined,
  requisition: { submittedBy: { userId: string } }
) {
  return (
    (role === "MANAGER" || role === "ADMIN") &&
    Boolean(reviewerId) &&
    reviewerId !== requisition.submittedBy.userId
  );
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function parseServiceDate(value: unknown) {
  if (typeof value !== "string" || !DATE_ONLY.test(value.trim())) {
    return null;
  }
  const normalized = value.trim();
  const parsed = new Date(`${normalized}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized
    ? null
    : normalized;
}
