export const DEFAULT_EXPENSE_CATEGORIES = [
  "Fuel",
  "Maintenance",
  "Labor",
  "Camp Food",
  "Transport",
  "Spare Parts",
  "Rentals",
  "Accommodation",
  "Office Costs",
  // Wave 1 (B0, Jason Q7): a label for exploration spend. It is an ordinary approved expense, so it counts in project cost
  // and profit like any other; the list is code, not a Prisma enum, so there is no migration.
  "Exploration",
  "Other"
] as const;

export type ExpenseCategory = (typeof DEFAULT_EXPENSE_CATEGORIES)[number];

export function isSupportedExpenseCategory(value: string) {
  return DEFAULT_EXPENSE_CATEGORIES.includes(value as ExpenseCategory);
}
