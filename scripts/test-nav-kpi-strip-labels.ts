// F-NK4: laptop StatStrip labels must not be cut with an ellipsis ("Pending approvals" was truncated).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync("src/app/globals.css", "utf8");
const start = css.indexOf(".gf-strip-label");
assert.ok(start >= 0, "gf-strip-label is defined");
const end = css.indexOf(".gf-strip-", start + 1);
const block = css.slice(start, end > start ? end : start + 400);
assert.doesNotMatch(block, /truncate|text-overflow\s*:\s*ellipsis|ellipsis/, "stat-strip labels may wrap; they must not use an ellipsis");
assert.match(css, /\.gf-strip-value[^{]*\{[\s\S]*?whitespace-nowrap/, "values stay on one line");

console.log("StatStrip labels are not truncated with an ellipsis.");
