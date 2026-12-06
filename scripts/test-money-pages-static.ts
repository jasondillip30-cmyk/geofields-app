// Field/Staff money sweep: server pages and drilling UI (Sentinel L13, L14 and the L1 side effect),
// plus unit checks for the shared response-money helper. No database needed.
// launch-integrated: each check accepts main/wave1's form OR the redesign's stricter form (finance:view AND the cost toggle,
// pageMoneyVisible / rigFinancialsVisible / projectPageQuery), and the redesign helpers get behavioural checks of their own.
// Server pages cannot be rendered here, so the page checks read the source: each money block must sit
// behind a finance:view decision made on the server (AccessGate alone still ships props in the RSC payload).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { omitResponseMoneyFields } from "../src/lib/auth/response-money";
import { omitMoneyWithoutFinanceView, pageMoneyVisible, projectPageMoney, projectPageQuery, rigFinancialsVisible, shapeMoneyForRole } from "../src/lib/cost-visibility-pages";

const root = path.resolve(__dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const failures: string[] = [];
function check(label: string, fn: () => void) {
  try { fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
}
// Returns the source of the `{flag && (` block that contains `needle`, or null when `needle` is not inside one.
function enclosingGuard(source: string, needle: string, flag: string) {
  const at = source.indexOf(needle);
  assert.ok(at >= 0, `missing ${needle}`);
  const open = source.lastIndexOf(`{${flag} && (`, at);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") { depth -= 1; if (depth === 0) return i > at ? source.slice(open, i + 1) : null; }
  }
  return null;
}

// Helper unit checks.
check("helper strips nested money keys for FIELD and keeps the rest", () => {
  const date = new Date("2025-02-03T00:00:00.000Z");
  const input = {
    data: [{ id: "p1", contractRatePerM: 85, budgetAmount: 10, billingRateItems: [{ label: "Drilling", unitRate: 100 }], startDate: date, item: { name: "Bit", unitCost: 25 } }],
    stats: { billableActivity: 3, total: 1 }
  };
  const out = omitResponseMoneyFields(input, "FIELD");
  assert.deepEqual(out, { data: [{ id: "p1", billingRateItems: [{ label: "Drilling" }], startDate: date, item: { name: "Bit" } }], stats: { total: 1 } });
  assert.ok(out.data[0].startDate instanceof Date, "Date kept as Date");
  assert.equal(input.data[0].contractRatePerM, 85, "input not mutated");
});
check("helper leaves finance:view roles untouched", () => {
  const input = { data: { unitCost: 25, amount: 1 } };
  assert.equal(omitResponseMoneyFields(input, "OFFICE"), input);
  assert.equal(omitResponseMoneyFields(input, "MANAGER"), input);
  assert.equal(omitResponseMoneyFields(input, "ADMIN"), input);
});
check("helper strips for STAFF and MECHANIC", () => {
  for (const role of ["STAFF", "MECHANIC"] as const) {
    assert.deepEqual(omitResponseMoneyFields({ data: { id: "r1", costRatePerDay: 500, revenue: 9 } }, role), { data: { id: "r1" } });
  }
});

check("redesign shapers omit (never 0, never hidden) for roles without finance:view, even with costs ON", () => {
  const input = { data: [{ id: "p1", contractRatePerM: 85, billingRateItems: [{ label: "Drilling", unitRate: 100 }], item: { name: "Bit", unitCost: 25 } }], stats: { billableActivity: 3 } };
  for (const role of ["FIELD", "STAFF", "MECHANIC"] as const) {
    for (const costs of [true, false]) {
      assert.deepEqual(shapeMoneyForRole(input, role, costs), { data: [{ id: "p1", billingRateItems: [{ label: "Drilling" }], item: { name: "Bit" } }], stats: {} }, `${role} costs=${costs}`);
    }
    assert.deepEqual(omitMoneyWithoutFinanceView({ data: { id: "r1", costRatePerDay: 500 } }, role), { data: { id: "r1" } });
    assert.equal(pageMoneyVisible(role, true), false, `${role} with costs ON still sees no page money`);
  }
  assert.equal(shapeMoneyForRole(input, "OFFICE", true), input, "Office with costs ON keeps money");
  assert.equal(omitMoneyWithoutFinanceView(input, "OFFICE"), input);
  assert.equal(pageMoneyVisible(null, true), false, "no role fails closed");
});

// L13 rig page: hide money for every role without finance:view (Staff was not hidden before).
check("L13 rig page hides financials without finance:view", () => {
  const src = read("src/app/rigs/[rigId]/page.tsx");
  assert.doesNotMatch(src, /hideFinancials = role === "MECHANIC" \|\| role === "FIELD"/, "old role list still used");
  assert.match(src, /const hideFinancials = ((!role \|\| )?!canAccess\(role, "finance:view"\)|!rigFinancialsVisible\(role, await canSeeCosts\(role\)\));/);
  for (const role of ["FIELD", "STAFF", "MECHANIC"]) assert.equal(rigFinancialsVisible(role, true), false, `${role} sees no rig money`);
  assert.equal(rigFinancialsVisible("OFFICE", true), true);
  assert.equal(rigFinancialsVisible("OFFICE", false), false, "toggle OFF hides it too");
});

// L14 project page: rates are decided on the server.
check("L14 project page computes showRates from finance:view", () => {
  const src = read("src/app/projects/[projectId]/page.tsx");
  const mainForm = /const showRates = (Boolean\(role && canAccess\(role, "finance:view"\)\)|canAccess\(session\.role, "finance:view"\));/.test(src);
  const redesignForm = /const costsVisible = pageMoneyVisible\(session\.role, await canSeeCosts\(session\.role\)\);/.test(src) && src.includes("projectPageQuery(costsVisible)") && src.includes("projectPageMoney(project, costsVisible)");
  assert.ok(mainForm || redesignForm, "project page money decision is not finance:view-based on the server");
  // Redesign: hidden costs never READ the money (no contract fields, no unitRate selected) and expose no rate.
  const hidden = projectPageQuery(false);
  assert.deepEqual(Object.keys(hidden.omit ?? {}).sort(), ["contractDayRate", "contractLumpSumValue", "contractRatePerM"]);
  assert.ok(!("unitRate" in hidden.rateLineSelect), "unitRate not selected when costs are hidden");
  const m = projectPageMoney({ contractRatePerM: 85, billingRateItems: [{ unit: "meter", unitRate: 100 }] }, false);
  assert.equal(m.visible, false); assert.equal(m.primaryContractRate, null); assert.equal(m.rateOf({ unit: "meter", unitRate: 100 }), null);
});
{
  const src = read("src/app/projects/[projectId]/page.tsx");
  if (src.includes("const showRates =")) {
    for (const needle of ['["Contract rate", formatProjectContractRateDisplay(project)]', '<Card title="Active billing setup">', "contractRate={primaryContractRate}"]) {
      check(`L14 project page guards ${needle}`, () => {
        const guarded = src.includes(`...(showRates ? [${needle}] : [])`) || enclosingGuard(src, needle, "showRates") !== null;
        assert.ok(guarded, `${needle} is rendered without showRates`);
      });
    }
  } else {
    // Redesign form: every money render sits behind money.visible.
    for (const needle of [
      '...(money.visible ? [["Contract rate", formatProjectContractRateDisplay(project)]] : [])',
      '...(money.visible ? [formatCurrency(money.rateOf(line) ?? 0)] : [])',
      'columns={money.visible ? ["Line", "Stage / Depth", "Unit", "Rate"] : ["Line", "Stage / Depth", "Unit"]}',
      "const rateLabel = money.visible ?",
      "rateLabel={money.visible ? rateLabel : null}"
    ]) {
      check(`L14 project page guards ${needle.slice(0, 50)}`, () => assert.ok(src.includes(needle), `missing guarded form: ${needle}`));
    }
    check("L14 project page: ProjectSimpleMoney only when money.visible", () => {
      const at = src.indexOf("<ProjectSimpleMoney");
      assert.ok(at > 0 && src.lastIndexOf("{money.visible ? (", at) > src.lastIndexOf("</", at) - 400, "ProjectSimpleMoney not inside money.visible");
    });
  }
}

// L1 side effect: Field's drilling form and the project list must not show rates or the revenue preview.
check("drilling form card gates the revenue preview", () => {
  const src = read("src/app/drilling-reports/drilling-report-entry-form-card.tsx");
  const at = src.indexOf("Estimated revenue (preview)");
  assert.ok(at > 0);
  if (/showBillablePreview: boolean;/.test(src)) {
    const guard = src.lastIndexOf("{showBillablePreview ? (", at);
    assert.ok(guard > 0 && at - guard < 300, "preview is not inside {showBillablePreview ? (...) : null}");
  } else {
    // Redesign: the card decides itself from the viewer (finance:view AND toggle), so no caller can forget the flag.
    assert.match(src, /const moneyVisible = pageMoneyVisible\(role, costsVisible === true\);/);
    const guard = src.lastIndexOf("{moneyVisible ? (", at);
    assert.ok(guard > 0 && at - guard < 300, "preview is not inside {moneyVisible ? (...) : null}");
  }
});
check("drilling page decides finance on the viewer", () => {
  const src = read("src/app/drilling-reports/drilling-reports-page-view.tsx");
  assert.match(src, /const canViewFinance = Boolean\(user\?\.role && (canAccess\(user\.role, "finance:view"\)|canAccessWithCosts\(user\.role, "finance:view", user\.costsVisible\))\);/);
});
check("drilling page billing summary hides rates without finance:view", () => {
  const view = read("src/app/drilling-reports/drilling-reports-page-view.tsx");
  assert.ok(view.includes("buildProjectBillingSummary(selectedProject, canViewFinance)"));
});
check("projects list hides the contract rate row without finance:view", () => {
  const src = read("src/app/projects/page.tsx");
  const mainForm = src.includes('...(canViewFinance ? [["Contract rate", formatProjectContractRateDisplay(selectedProject)]] : [])') && /const canViewFinance = Boolean\(viewerRole && canAccess\(viewerRole, "finance:view"\)\);/.test(src);
  const redesignForm = src.includes('...(moneyVisible ? [["Contract rate", formatProjectContractRateDisplay(selectedProject)]] : [])') && /const moneyVisible = pageMoneyVisible\(role, costsVisible === true\);/.test(src);
  assert.ok(mainForm || redesignForm, "contract rate row is not behind a finance:view decision");
});

async function main() {
  // Behavioural check of the billing summary (a client util with no browser APIs at import time).
  try {
    const { buildProjectBillingSummary } = await import("../src/app/drilling-reports/drilling-reports-page-utils");
    const project = {
      contractRatePerM: 85,
      billingRateItems: [{ itemCode: "M", label: "Drilling", unit: "meter", unitRate: 100, drillingStageLabel: null, depthBandStartM: null, depthBandEndM: null, sortOrder: 0, isActive: true }]
    } as unknown as Parameters<typeof buildProjectBillingSummary>[0];
    const hidden = (buildProjectBillingSummary as (p: typeof project, show?: boolean) => { label: string; value: string })(project, false);
    assert.doesNotMatch(hidden.value, /\$|100|85/, `rate shown: ${hidden.value}`);
    assert.equal(hidden.value, "1 line configured");
    const shown = buildProjectBillingSummary(project);
    assert.match(shown.value, /100/);
  } catch (error) {
    failures.push(`billing summary without finance:view: ${(error as Error).message.split("\n")[0]}`);
  }
  if (failures.length) {
    console.error(`Money pages/UI sweep: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  console.log("Money pages/UI sweep passed: rig and project pages decide money on the server; drilling form, billing summary and project list hide rates without finance:view; helper strips money keys.");
}

main();
