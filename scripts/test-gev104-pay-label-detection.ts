// GEV-104 follow-up (Sentinel P3): pay detection normalises (NFKC, zero-width, case, punctuation, common
// look-alike letters) and matches whole words, so "Wages - Juma", "Casual labour" and "Driller salary" are pay.
// The export's label list stays the source. Non-pay labels must not be caught by accident. Pure, no database.
import assert from "node:assert/strict";

import { isPayExpense, isPayLabel, PAY_LABEL_LIST } from "../src/lib/expense-pay-visibility";

const PAY = [
  // the export list itself, in every spelling
  ...PAY_LABEL_LIST,
  "Labor", "LABOUR", " wages ", "Salaries", "Payroll", "Crew Pay", "crew_pay", "Labour Cost", "Labor cost",
  // qualified labels (the gap Sentinel found)
  "Wages - Juma", "Casual labour", "Driller salary", "Wages: field crew", "Salary (October)", "Labourers", "Laborer day rate",
  "Pay roll", "payroll-Nov", "CREW PAY / night shift",
  // hidden-character and look-alike evasions
  "Wa\u200Bges", "Lab\u2060our", "W\u00ADages", "\uFF37ages", "Ｗａｇｅｓ", "Wаges" /* Cyrillic a */, "Sаlary" /* Cyrillic a */, "Lаbоur" /* Cyrillic a, o */,
  "Wages\u00A0-\u00A0Juma", "Wages\tJuma"
];
for (const label of PAY) assert.equal(isPayLabel(label), true, `pay label expected: ${JSON.stringify(label)}`);

const NOT_PAY = [
  "Fuel", "Diesel", "Maintenance", "Camp Food", "Transport", "Spare Parts", "Rentals", "Accommodation", "Office Costs", "Other",
  "Collaboration tools", "Elaborate signage", "Belabored paint", "Payment terms", "Pay phone", "Roll bar", "Salad", "Salaried" /* not a pay word */,
  "Wagestar" /* substring only */, "Overlabour" /* substring only */, "", "   ", "-", "  \u200B "
];
for (const label of NOT_PAY) assert.equal(isPayLabel(label), false, `non-pay label expected: ${JSON.stringify(label)}`);
for (const value of [null, undefined, 5, {}, []]) assert.equal(isPayLabel(value as never), false);

// category OR subcategory OR the legacy first-line note
assert.equal(isPayExpense({ category: "Other", subcategory: "Wages - Juma" }), true);
assert.equal(isPayExpense({ category: "Casual labour", subcategory: null }), true);
assert.equal(isPayExpense({ category: "Other", subcategory: null, notes: "Subcategory: Driller salary\nrest" }), true);
assert.equal(isPayExpense({ category: "Other", subcategory: null, notes: "Subcategory: Diesel\nWages for Juma" }), false, "only the legacy first line counts as a label");
assert.equal(isPayExpense({ category: "Fuel", subcategory: "Diesel", notes: "fuel" }), false);
assert.equal(isPayExpense({ category: "Fuel", subcategory: null, notes: null }), false);

console.log("GEV-104 pay label detection checks passed.");
