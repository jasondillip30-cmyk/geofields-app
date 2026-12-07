import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DataTable } from "../src/components/ui/table";
import { canAccess } from "../src/lib/auth/permissions";
import { pageMoneyVisible } from "../src/lib/cost-visibility-pages";

(globalThis as { React?: typeof React }).React = React;

async function main() {
  const page = readFileSync("src/app/rigs/page.tsx", "utf8");
  const moneyZeroFallback = /^[^\n]*(?:revenue|expenses?|profitability)[^\n]*\|\|\s*0\b[^\n]*$/gim;
  assert.deepEqual(page.match(moneyZeroFallback) ?? [], [], "rig money must not fall back to zero");
  assert.match(page, /pageMoneyVisible\(role, costsVisible === true\)/);
  assert.match(page, /\.\.\.rigProfileMoneyRows\(/);
  assert.match(page, /parseRigProfitPayload\(profitOk, profitPayload\)/);
  assert.match(page, /moneyVisible \? fetch\(`\/api\/profit\/summary/);
  assert.match(page, /const expense = moneyVisible \? expensesByRig\.get\(/);
  assert.match(page, /const revenue = moneyVisible \? revenueByRig\.get\(/);

  const { parseRigProfitPayload, rigProfileMoneyRows } = await import("../src/app/rigs/rig-money");
  const visiblePayload = { profitByRig: [{ id: "rig-a", name: "Rig A", revenue: 250124, expenses: 34000 }] };
  for (const [ok, payload] of [[false, null], [false, visiblePayload], [true, null], [true, {}]] as const) {
    const { revenueByRig, expensesByRig } = parseRigProfitPayload(ok, payload);
    assert.equal(revenueByRig.size, 0);
    assert.equal(expensesByRig.size, 0);
  }

  const { revenueByRig, expensesByRig } = parseRigProfitPayload(true, {
    profitByRig: [
      ...visiblePayload.profitByRig,
      { id: "rig-b", name: "Rig B", revenue: "hidden", expenses: 0 },
      { id: "rig-c", name: "Rig C", revenue: 0 },
      { id: "rig-d", name: "Rig D", revenue: Infinity, expenses: "0" },
      { id: "rig-e", name: "Rig E", revenue: null, expenses: NaN },
    ],
  });
  assert.deepEqual([...revenueByRig.keys()], ["rig-a", "rig-c"]);
  assert.deepEqual([...expensesByRig.keys()], ["rig-a", "rig-b"]);
  assert.equal(revenueByRig.get("rig-c")?.revenue, 0);
  assert.equal(expensesByRig.get("rig-b")?.amount, 0);

  const revenue = revenueByRig.get("rig-a")?.revenue;
  const expenses = expensesByRig.get("rig-a")?.amount;
  const renderRows = (rows: ReturnType<typeof rigProfileMoneyRows>) => renderToStaticMarkup(React.createElement(DataTable, {
    columns: ["Detail", "Value"],
    rows: [["Metres drilled", "0"], ...rows],
  }));
  for (const role of ["FIELD", "STAFF", "MECHANIC"] as const) {
    const rows = rigProfileMoneyRows({ moneyVisible: pageMoneyVisible(role, true), canEverSeeMoney: canAccess(role, "finance:view"), revenue, expenses });
    assert.deepEqual(rows, []);
    assert.doesNotMatch(renderRows(rows), /Revenue|Expenses|Profitability|Hidden|\$/);
  }

  const hiddenRows = [["Revenue", "Hidden"], ["Expenses", "Hidden"], ["Profitability", "Hidden"]];
  for (const role of ["ADMIN", "MANAGER", "OFFICE"] as const) {
    const rows = rigProfileMoneyRows({ moneyVisible: pageMoneyVisible(role, false), canEverSeeMoney: canAccess(role, "finance:view"), revenue, expenses });
    assert.deepEqual(rows, hiddenRows);
    assert.doesNotMatch(rows.flat().join(" "), /\$/);
    assert.equal([...renderRows(rows).matchAll(/>Hidden<\/td>/g)].length, 3);
  }

  const visible = { moneyVisible: true, canEverSeeMoney: true };
  const rows = rigProfileMoneyRows({ ...visible, revenue, expenses });
  assert.deepEqual(rows, [["Revenue", "$250,124"], ["Expenses", "$34,000"], ["Profitability", "$216,124"]]);
  assert.doesNotMatch(renderRows(rows), /Hidden/);
  assert.deepEqual(rigProfileMoneyRows({ ...visible, revenue: 0, expenses: 0 }).map(([, amount]) => amount), ["$0", "$0", "$0"]);
  assert.deepEqual(rigProfileMoneyRows({ ...visible, revenue: 100, expenses: 500 }).map(([, amount]) => amount), ["$100", "$500", "-$400"]);
  assert.deepEqual(rigProfileMoneyRows({ ...visible, revenue, expenses: undefined }).map(([, amount]) => amount), ["$250,124", "Hidden", "Hidden"]);
  assert.deepEqual(rigProfileMoneyRows({ ...visible, revenue: "hidden", expenses: undefined }), hiddenRows);

  console.log("Rigs hidden money checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
