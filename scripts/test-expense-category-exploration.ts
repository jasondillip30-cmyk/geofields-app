// Wave 1 (B0): "Exploration" is an allowed expense category. The list is code (no enum, no migration); everything that
// validates a category uses it. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { DEFAULT_EXPENSE_CATEGORIES, isSupportedExpenseCategory } from "../src/lib/expense-categories";

assert.ok(isSupportedExpenseCategory("Exploration"));
assert.equal(isSupportedExpenseCategory("exploration"), false, "exact label, as for every other category");
assert.equal(isSupportedExpenseCategory("Exploration "), false);
assert.equal(isSupportedExpenseCategory("Prospecting"), false);
assert.deepEqual([...DEFAULT_EXPENSE_CATEGORIES], ["Fuel", "Maintenance", "Labor", "Camp Food", "Transport", "Spare Parts", "Rentals", "Accommodation", "Office Costs", "Exploration", "Other"]);
assert.equal(DEFAULT_EXPENSE_CATEGORIES.at(-1), "Other", "Other stays last");
assert.equal(new Set(DEFAULT_EXPENSE_CATEGORIES).size, DEFAULT_EXPENSE_CATEGORIES.length);
for (const label of ["Fuel", "Maintenance", "Labor", "Camp Food", "Transport", "Spare Parts", "Rentals", "Accommodation", "Office Costs", "Other"]) assert.ok(isSupportedExpenseCategory(label), `${label} still allowed`);

// Create, manual entry and edit all validate through the same function; the category is a plain string column (no enum).
for (const file of ["src/app/api/expenses/route.ts", "src/app/api/expenses/[expenseId]/route.ts"]) assert.match(readFileSync(file, "utf8"), /isSupportedExpenseCategory\(category\)/, file);
const schema = readFileSync("prisma/schema.prisma", "utf8");
const expense = schema.slice(schema.indexOf("\nmodel Expense {"), schema.indexOf("\n}", schema.indexOf("\nmodel Expense {")));
assert.match(expense, /\n\s+category\s+String\b/, "Expense.category is a string, not an enum");
assert.doesNotMatch(schema, /enum ExpenseCategory/);
console.log("exploration category passed: allowed, exact label, Other still last, validated by create/manual/edit, no schema change");
