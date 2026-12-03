// Q11 F-11 / F-12: form defaults use the user's local day, and OCR never invents a receipt date.
// Run with TZ=America/Chicago (the script re-execs itself if TZ is not set).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { localDateInputValue } from "../src/lib/local-date";
import { extractHeaderFields } from "../src/lib/inventory-receipt-intake-ocr";

if (process.env.TZ !== "America/Chicago") {
  execFileSync(process.execPath, process.execArgv.concat([fileURLToPath(import.meta.url)]), {
    stdio: "inherit", env: { ...process.env, TZ: "America/Chicago" }
  });
  process.exit(0);
}

// Tuesday 1 Dec 2026, 7:30 PM CST = Wednesday 01:30 UTC.
const tuesdayEvening = new Date("2026-12-02T01:30:00.000Z");
assert.equal(tuesdayEvening.toISOString().slice(0, 10), "2026-12-02", "UTC already says Wednesday");
assert.equal(localDateInputValue(tuesdayEvening), "2026-12-01", "a form opened on Tuesday evening shows Tuesday");
assert.equal(localDateInputValue(new Date("2026-12-01T15:00:00.000Z")), "2026-12-01");

// F-12: a scan with no date leaves the date empty; a scan with a date keeps it.
assert.equal(extractHeaderFields("SUPPLIER LTD\nTOTAL 100.00", "scan.jpg").header.receiptDate, "");
assert.equal(extractHeaderFields("SUPPLIER LTD\nDate: 2026-11-28\nTOTAL 100.00", "scan.jpg").header.receiptDate, "2026-11-28");

// Client form defaults no longer use the UTC day.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
for (const file of [
  "src/components/services/service-request-form.tsx",
  "src/app/inventory/inventory-page-content.tsx",
  "src/components/modules/project-invoice-collections-panel.tsx",
  "src/components/modules/project-labor-cost-panel.tsx",
  "src/components/modules/project-operating-costs-panel.tsx",
  "src/app/maintenance/maintenance-page-types.ts",
  "src/components/inventory/receipt-intake-review-state-builders.ts",
  "src/components/inventory/receipt-currency-review.tsx",
  "src/components/dashboard/company-dashboard-helpers.tsx",
  "src/app/api/inventory/receipt-intake/extract/extract-fallback.ts"
]) {
  assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/, file);
}
console.log("Q11 F-11/F-12 passed: Tuesday-evening forms show Tuesday; OCR leaves a missing date empty.");
