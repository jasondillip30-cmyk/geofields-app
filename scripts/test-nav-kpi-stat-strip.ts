import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { StatStripItem } from "../src/components/ui/stat-strip";

// tsx uses the classic JSX runtime for these Next.js components.
(globalThis as { React?: typeof React }).React = React;

function tagsWith(markup: string, attribute: string) {
  return [...markup.matchAll(new RegExp(`<[a-z][^>]*\\s${attribute}(?=[\\s=>])[^>]*>`, "g"))];
}

function attributeValue(tag: string, attribute: string) {
  return tag.match(new RegExp(`\\s${attribute}="([^"]*)"`))?.[1];
}

function classes(tag: string) {
  return (attributeValue(tag, "class") ?? "").split(/\s+/).filter(Boolean);
}

function textContent(markup: string) {
  return markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function markedText(markup: string, attribute: string) {
  return tagsWith(markup, attribute).map(({ 0: tag, index }) => {
    const name = tag.match(/^<([a-z0-9-]+)/)?.[1];
    const start = index + tag.length;
    return textContent(markup.slice(start, markup.indexOf(`</${name}>`, start)));
  });
}

async function main() {
  const { StatStrip, StatusBar } = await import("../src/components/ui/stat-strip");
  const strip = (items: StatStripItem[], props: Partial<React.ComponentProps<typeof StatStrip>> = {}) =>
    renderToStaticMarkup(React.createElement(StatStrip, { ...props, items }));
  const stripRoot = (markup: string, id = "stat-strip") => {
    const root = tagsWith(markup, "data-testid").find(([tag]) => attributeValue(tag, "data-testid") === id);
    assert.ok(root, `strip has the ${id} test ID`);
    return root[0];
  };

  const metres = { label: "Metres drilled", value: "975 m" };
  const href = "/projects?view=active";
  const items = [
    { ...metres, note: "This week", href },
    { label: "Test Rig A alerts", value: "2", note: "Action required", tone: "danger", noteTone: "danger" },
    { label: "Test rig margin", value: "$495", note: "This month", chip: "49.5% margin", tone: "good", hero: true },
  ] satisfies StatStripItem[];
  const grid = strip(items, { ariaLabel: "Test rig metrics" });
  const cells = tagsWith(grid, "data-stat-cell");
  assert.equal(cells.length, items.length);
  assert.deepEqual(markedText(grid, "data-stat-label"), items.map(({ label }) => label));
  assert.deepEqual(markedText(grid, "data-stat-value"), items.map(({ value }) => value));
  for (const [index, item] of items.entries()) {
    const cell = grid.slice(cells[index].index, cells[index + 1]?.index ?? grid.length);
    assert.ok(textContent(cell).includes(item.note), `${item.label} shows its own note`);
  }
  assert.equal(strip([]), "");
  assert.equal(attributeValue(stripRoot(grid), "aria-label"), "Test rig metrics");

  assert.equal(grid.split("49.5% margin").length - 1, 1, "the supplied chip appears once");
  const metresOnly = strip([metres]);
  const emptyChip = strip([{ ...metres, chip: "" }]);
  for (const markup of [metresOnly, emptyChip]) {
    assert.doesNotMatch(markup, /\$|0\.0%|\b(?:gf-strip-[\w-]*chip[\w-]*|data-stat-chip)\b/);
  }
  assert.equal(textContent(emptyChip), textContent(metresOnly));
  assert.doesNotMatch(grid, /\$0\b|\b0\.0%/);

  assert.match(cells[0][0], /^<a\b/);
  assert.equal(attributeValue(cells[0][0], "href"), href);
  assert.equal((grid.match(/<a\b/g) ?? []).length, 1, "only the linked item is an anchor");
  assert.doesNotMatch(metresOnly, /<a\b/);
  assert.match(cells[2][0], /(?:class="[^"]*\bhero\b|\sdata-(?:stat-)?hero(?=[\s=>]))/);

  const list = strip(items, { phone: "list", testId: "operations-strip" });
  const threeColumns = strip(items, { phoneCols: 3 });
  assert.notDeepEqual(classes(stripRoot(list, "operations-strip")), classes(stripRoot(grid)), "phone list has a layout class");
  assert.notDeepEqual(classes(stripRoot(threeColumns)), classes(stripRoot(grid)), "three columns have a layout class");
  assert.notDeepEqual(classes(stripRoot(threeColumns)), classes(stripRoot(list, "operations-strip")));
  for (const markup of [grid, list, threeColumns]) {
    assert.deepEqual(markedText(markup, "data-stat-value"), items.map(({ value }) => value));
    for (const [tag] of tagsWith(markup, "class")) {
      for (const className of classes(tag)) {
        assert.doesNotMatch(className, /^(?:(?:max-[\w-]+|sm):)*!?hidden!?$/, "a strip element stays visible on phones");
      }
    }
  }

  const values = tagsWith(grid, "data-stat-value").map(([tag]) => classes(tag));
  const dangerClasses = values[1].filter((className) => !values[0].includes(className));
  const goodClasses = values[2].filter((className) => !values[0].includes(className));
  assert.ok(dangerClasses.some((className) => /danger|red|d70015/i.test(className)), "danger adds a red value class");
  assert.ok(goodClasses.every((className) => !/color|tone|good|green|text-|#|\b(?:red|blue|amber|emerald|danger)\b/i.test(className)), "good keeps the default value colour");
  const dangerCell = grid.slice(cells[1].index, cells[2].index);
  const dot = /(?:class="[^"]*\bgf-strip-[\w-]*dot\b|\sdata-(?:stat-)?(?:note-)?dot(?=[\s=>]))/;
  assert.match(dangerCell, dot, "the danger note has a dot");
  assert.doesNotMatch(grid.slice(cells[0].index, cells[1].index), dot);
  assert.ok(dangerCell.search(dot) < dangerCell.indexOf("Action required"), "the dot precedes the note");

  const statusProps = {
    title: "6 rigs",
    hint: "Tap a status to filter",
    activeKey: "active",
    onSelect: () => undefined,
    segments: [
      { key: "active", label: "Active", count: 3, tone: "good" },
      { key: "idle", label: "Idle", count: 2, tone: "idle" },
      { key: "check", label: "Needs check", count: 1, tone: "warn" },
      { key: "down", label: "Down", count: 0, tone: "danger" },
    ],
  } satisfies React.ComponentProps<typeof StatusBar>;
  const status = (interactive: boolean) =>
    renderToStaticMarkup(React.createElement(StatusBar, { ...statusProps, interactive }));
  const interactive = status(true);
  const staticStatus = status(false);
  for (const [markup, isInteractive] of [[interactive, true], [staticStatus, false]] as const) {
    assert.match(markup, /data-testid="status-bar"/);
    assert.match(textContent(markup), /6 rigs/);
    assert.match(textContent(markup), /Tap a status to filter/);

    const entries = tagsWith(markup, "data-status-key");
    assert.deepEqual(entries.map(([tag]) => attributeValue(tag, "data-status-key")), statusProps.segments.map(({ key }) => key));
    for (const [index, { label, count, key }] of statusProps.segments.entries()) {
      const { 0: tag, index: start } = entries[index];
      const entry = markup.slice(start, entries[index + 1]?.index ?? markup.length);
      assert.equal(textContent(entry), `${label} ${count}`, `${key} legend shows its label and count`);
      if (isInteractive) {
        assert.match(tag, /^<button\b/);
        assert.equal(attributeValue(tag, "aria-pressed"), String(key === statusProps.activeKey));
      } else {
        assert.match(tag, /^<span\b/);
      }
    }

    const barMarkup = markup.slice(0, entries[0].index);
    const weights = tagsWith(barMarkup, "style").flatMap(([tag]) => {
      const style = attributeValue(tag, "style") ?? "";
      const weight = style.match(/(?:^|;)\s*flex(?:-grow)?:\s*(\d+)(?=\s|;|$)/)?.[1];
      return weight === undefined ? [] : [Number(weight)];
    });
    assert.deepEqual(weights, [3, 2, 1], "bar draws only positive-count segments with growth proportional to count");
  }
  assert.doesNotMatch(staticStatus, /<button\b/);

  const compact = strip(items, { size: "sm" });
  const css = readFileSync("src/app/globals.css", "utf8");
  const stripClasses = new Set<string>();
  for (const markup of [grid, metresOnly, emptyChip, list, threeColumns, compact, interactive, staticStatus]) {
    const root = tagsWith(markup, "data-testid")[0]?.[0] ?? "";
    assert.match(attributeValue(root, "class") ?? "", /^gf-strip/, "the test ID root starts with a gf-strip class");
    for (const [tag] of tagsWith(markup, "class")) {
      for (const className of classes(tag)) {
        if (className.startsWith("gf-strip-")) stripClasses.add(className);
      }
    }
  }
  for (const className of stripClasses) {
    assert.match(css, new RegExp(`\\.${className}(?![\\w-])[^{}]*\\{`), `globals.css defines .${className}`);
  }

  console.log("Nav KPI StatStrip and StatusBar regression checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
