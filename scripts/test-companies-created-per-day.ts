// companies-created-per-day prints escaped names so C0/C1/bidi cannot hijack the operator terminal (F-CC2). No database.
import assert from "node:assert/strict";

import { escapeCliText, parseCreatedPerDayArgs } from "./lib/companies-created-per-day";

assert.deepEqual(parseCreatedPerDayArgs([]), { days: 1 });
assert.deepEqual(parseCreatedPerDayArgs(["--days", "7"]), { days: 7 });

const hostile = "Delta \u001b[2J\u001b[31mRED\u001b[0m \u202eLtd\u0007";
const escaped = escapeCliText(hostile);
assert.doesNotMatch(escaped, /\u001b/, "ESC must not appear raw in CLI output");
assert.doesNotMatch(escaped, /\u202e/, "bidi override must not appear raw in CLI output");
assert.doesNotMatch(escaped, /\u0007/, "BEL must not appear raw in CLI output");
assert.match(escaped, /Delta/);
assert.match(escaped, /RED/);
assert.match(escaped, /Ltd/);
assert.equal(escapeCliText("Acme Drilling"), "Acme Drilling");

console.log("companies-created-per-day CLI escape passed: control and bidi characters are escaped, plain names unchanged");
