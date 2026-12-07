// The online plod form must always post Day or Night. The server still accepts a missing shift from old or offline clients.
import assert from "node:assert/strict";
import { createEmptyForm } from "../src/app/drilling-reports/drilling-reports-page-utils";
import { persistDrillingReport } from "../src/app/drilling-reports/drilling-reports-page-save";
import { suggestedShiftStart } from "../src/lib/drilling-shifts";
import type { DrillReportFormState } from "../src/app/drilling-reports/drilling-reports-page-types";

async function main() {
const start = suggestedShiftStart();
const form = createEmptyForm("proj-1", "rig-1");
assert.equal(form.date, start.date);
assert.ok(form.shift === "DAY" || form.shift === "NIGHT", "a new form is never missing a shift");
assert.equal(form.shift, start.shift);

const posted: Array<{ url: string; init?: RequestInit }> = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  posted.push({ url: String(url), init });
  return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

function params(over: Partial<DrillReportFormState> = {}) {
  return {
    form: { ...form, date: "2026-11-12", shift: "DAY" as const, holeNumber: "QA-1", workHours: "8", rigMoves: "0", standbyHours: "0", delayHours: "0", ...over },
    formMode: "create" as const,
    editingReportId: null,
    formProjectLocation: "QA",
    formProjectRigOptions: [{ id: "rig-1", rigCode: "QA-1" }],
    formProjectBillingItems: [],
    guidedBillableLinesResult: { lines: [], error: null, stagedUnallocatedMeters: 0, autoFilledItemCodes: [], hasStagedAutoAllocation: false, stagedAllocatedMeters: 0, stagedAllocationPreview: [] },
    derivedHoleNumber: "QA-1",
    metersDrilledToday: 12,
    derivedFromMeter: 0,
    derivedToMeter: 12,
    requiresContinuityOverride: false,
    stagedConsumables: [],
    consumablesPoolByItemId: new Map()
  };
}

const refused = await persistDrillingReport(params({ shift: "" }));
assert.equal(refused.ok, false);
assert.match(refused.error ?? "", /Day or Night/);
assert.equal(posted.length, 0, "a form without a shift never reaches the API");

const saved = await persistDrillingReport(params());
assert.equal(saved.ok, true);
assert.equal(posted.length, 1);
assert.equal(posted[0].url, "/api/drilling-reports");
const body = JSON.parse(String(posted[0].init?.body));
assert.equal(body.shift, "DAY");
assert.equal(body.date, "2026-11-12");

posted.length = 0;
const night = await persistDrillingReport(params({ shift: "NIGHT" }));
assert.equal(night.ok, true);
assert.equal(JSON.parse(String(posted[0].init?.body)).shift, "NIGHT");

globalThis.fetch = originalFetch;
console.log("Online plod form always posts a Day or Night shift.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
