import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { StatusBar } from "../src/components/ui/stat-strip";

(globalThis as { React?: typeof React }).React = React;

async function main() {
  const page = readFileSync("src/app/rigs/page.tsx", "utf8");
  assert.match(page, /import \{ StatusBar \} from "@\/components\/ui\/stat-strip"/);
  assert.doesNotMatch(page, /Rig focus|<select\b|\bMetricCard\b/);
  assert.match(page, /rigStatusSegments\(rigs\)/, "segment counts use the list before status filtering");
  assert.match(page, /rigStatusTitle\(rigs.length, isScoped\)/);
  assert.doesNotMatch(page, /interactive=\{!isSingleProjectScope\}/, "the status bar stays interactive while a project is locked");
  assert.match(page, /filterRigsByStatus\(/, "project-locked lists use the same status filter");
  assert.doesNotMatch(page, /if \(isSingleProjectScope\) \{\s*return rigs;/, "project-locked lists are no longer unfiltered");
  assert.match(page, /setStatusFilter\(\(current\) => nextStatusFilter\(current, key\)\)/);
  assert.match(page, /searchParams.get\("status"\)/);
  assert.match(page, /statusFilter === "NEEDS_ATTENTION"[\s\S]*?onClick=\{\(\) => setStatusFilter\("ALL"\)\}[\s\S]*?Showing rigs that need attention \(\{visibleRigs.length\}\)\. Show all rigs/);
  assert.match(page, /title="Rig Registry"/);
  assert.match(page, /Create rig/);

  const { rigStatusSegments, nextStatusFilter, rigStatusTitle, filterRigsByStatus } = await import("../src/app/rigs/rig-status-bar");
  const rigs = [
    { name: "Test Rig A", status: "ACTIVE" },
    { name: "Test Rig B", status: "ACTIVE" },
    { name: "Test Rig C", status: "ACTIVE" },
    { name: "Test Rig D", status: "IDLE" },
    { name: "Test Rig E", status: "MAINTENANCE" },
    { name: "Test Rig F", status: "BREAKDOWN" },
  ];
  const segments = rigStatusSegments(rigs);
  assert.deepEqual(segments, [
    { key: "ACTIVE", label: "Active", count: 3, tone: "good" },
    { key: "IDLE", label: "Idle", count: 1, tone: "idle" },
    { key: "MAINTENANCE", label: "Maintenance", count: 1, tone: "warn" },
    { key: "BREAKDOWN", label: "Breakdown", count: 1, tone: "danger" },
  ]);
  assert.deepEqual(rigStatusSegments([]).map(({ count }) => count), [0, 0, 0, 0]);
  assert.equal(rigStatusTitle(0, false), "0 rigs");
  assert.equal(rigStatusTitle(1, false), "1 rig");
  assert.equal(rigStatusTitle(1, true), "1 rig in scope");
  assert.equal(rigStatusTitle(6, true), "6 rigs in scope");

  const activeKey = nextStatusFilter("ALL", "ACTIVE");
  assert.equal(activeKey, "ACTIVE");
  assert.equal(nextStatusFilter(activeKey, "ACTIVE"), "ALL");
  assert.equal(nextStatusFilter(activeKey, "BREAKDOWN"), "BREAKDOWN");
  assert.equal(nextStatusFilter("NEEDS_ATTENTION", "IDLE"), "IDLE");
  const filteredRigs = rigs.filter(({ status }) => status === activeKey);
  assert.equal(filteredRigs.length, 3);
  assert.deepEqual(rigStatusSegments(rigs), segments);

  const locked = [
    { status: "ACTIVE", condition: "Good", conditionScore: 80 },
    { status: "IDLE", condition: "Good", conditionScore: 80 },
    { status: "MAINTENANCE", condition: "Fair", conditionScore: 60 },
  ];
  assert.equal(filterRigsByStatus(locked, "ALL").length, 3, "ALL keeps every project-locked rig");
  assert.deepEqual(filterRigsByStatus(locked, "ACTIVE").map((rig) => rig.status), ["ACTIVE"], "?status=ACTIVE filters a project-locked list");
  assert.equal(filterRigsByStatus(locked, "BREAKDOWN").length, 0);

  const markup = renderToStaticMarkup(React.createElement(StatusBar, { title: "6 rigs", segments, activeKey, interactive: true }));
  assert.match(markup, /data-status-key="ACTIVE"[^>]*aria-pressed="true"/);
  for (const legend of ["Active 3", "Idle 1", "Maintenance 1", "Breakdown 1"]) {
    assert.ok(markup.includes(legend));
  }
  const scoped = renderToStaticMarkup(React.createElement(StatusBar, { title: "1 rig in scope", segments }));
  assert.doesNotMatch(scoped, /<button|aria-pressed/);

  console.log("Rigs StatusBar checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
