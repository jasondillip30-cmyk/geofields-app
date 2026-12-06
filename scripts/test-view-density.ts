// Redesign A slice 1 section 8: the Simple / Detailed rules. No database, no browser (the rules are pure; the wiring is checked from source).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { COST_ROLES, DEFAULT_COST_VISIBILITY } from "../src/lib/cost-visibility";
import {
  canShowDensitySwitch,
  defaultDensityForRole,
  densityMoneyVisible,
  detailedMoneyVisible,
  DENSITY_MIN_WIDTH_PX,
  parseStoredDensity,
  readStoredDensity,
  resolveViewDensity,
  viewDensityStorageKey,
  writeStoredDensity,
  type DensityStorage
} from "../src/lib/view-density";

const memoryStorage = (): DensityStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};

// 1. Role defaults: Admin and Office Detailed; Manager and Field Simple; the unnamed Mechanic and Staff Simple (working rule); unknown Simple.
assert.equal(defaultDensityForRole("ADMIN"), "detailed");
assert.equal(defaultDensityForRole("OFFICE"), "detailed");
for (const role of ["MANAGER", "FIELD", "MECHANIC", "STAFF"]) assert.equal(defaultDensityForRole(role), "simple", role);
for (const role of [null, undefined, "", "OWNER"]) assert.equal(defaultDensityForRole(role), "simple", String(role));

// 2. Phones are always Simple, whatever the role default or a stored value says.
assert.equal(DENSITY_MIN_WIDTH_PX, 1024);
for (const role of COST_ROLES) {
  for (const stored of ["simple", "detailed", null] as const) {
    assert.equal(resolveViewDensity({ role, stored, isWide: false }), "simple", `phone ${role} ${stored}`);
  }
}
// ...and on a laptop: stored choice wins, else the role default.
assert.equal(resolveViewDensity({ role: "ADMIN", stored: null, isWide: true }), "detailed");
assert.equal(resolveViewDensity({ role: "FIELD", stored: null, isWide: true }), "simple");
assert.equal(resolveViewDensity({ role: "ADMIN", stored: "simple", isWide: true }), "simple");
assert.equal(resolveViewDensity({ role: "FIELD", stored: "detailed", isWide: true }), "detailed");
assert.equal(resolveViewDensity({ role: "OFFICE", stored: "detailed", isWide: true }), "detailed");

// 3. The switch is hidden on phones and when nobody is signed in.
assert.equal(canShowDensitySwitch({ isWide: false, hasUser: true }), false);
assert.equal(canShowDensitySwitch({ isWide: true, hasUser: false }), false);
assert.equal(canShowDensitySwitch({ isWide: true, hasUser: true }), true);

// 4. Persistence: one key per user (gevro.view.<userId>); it survives a "reload" (same storage); a second browser (fresh storage) shows the role default.
assert.equal(viewDensityStorageKey("u1"), "gevro.view.u1");
assert.equal(viewDensityStorageKey(null), null);
const browserA = memoryStorage();
assert.equal(readStoredDensity(browserA, "u1"), null, "nothing stored: role default applies");
assert.equal(writeStoredDensity(browserA, "u1", "simple"), true);
assert.equal(browserA.data.get("gevro.view.u1"), "simple");
assert.equal(readStoredDensity(browserA, "u1"), "simple", "survives a reload on the same browser");
assert.equal(readStoredDensity(browserA, "u2"), null, "another user on the same browser is not affected");
const browserB = memoryStorage();
assert.equal(resolveViewDensity({ role: "ADMIN", stored: readStoredDensity(browserB, "u1"), isWide: true }), "detailed", "a second browser shows the role default");
assert.equal(resolveViewDensity({ role: "ADMIN", stored: readStoredDensity(browserA, "u1"), isWide: true }), "simple", "the first browser keeps the override");
writeStoredDensity(browserA, "u1", null);
assert.equal(readStoredDensity(browserA, "u1"), null, "clearing returns to the role default");
assert.equal(writeStoredDensity(browserA, null, "detailed"), false, "no user, nothing saved");
assert.equal(browserA.data.size, 0);

// 5. Garbage or unavailable storage never breaks the page.
for (const bad of ["", "SIMPLE", "compact", "1", "null", "{}"]) assert.equal(parseStoredDensity(bad), null, bad);
const tampered = memoryStorage();
tampered.data.set("gevro.view.u1", "compact");
assert.equal(readStoredDensity(tampered, "u1"), null);
const throwing: DensityStorage = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("denied"); } };
assert.equal(readStoredDensity(throwing, "u1"), null);
assert.equal(writeStoredDensity(throwing, "u1", "simple"), false);
assert.equal(readStoredDensity(null, "u1"), null);

// 6. Detailed never widens money: with costs OFF there is no money in either view; ON gives money only to a role with finance:view (Office/Admin/Manager),
// never to Field, Mechanic or Staff even if their toggle is ON.
for (const role of COST_ROLES) {
  for (const density of ["simple", "detailed"] as const) {
    assert.equal(detailedMoneyVisible(role, density, false), false, `${role} ${density} costs OFF`);
    assert.equal(detailedMoneyVisible(role, density, undefined), false, `${role} ${density} costs unknown`);
  }
  assert.equal(densityMoneyVisible(role, false), false);
}
assert.equal(detailedMoneyVisible("ADMIN", "detailed", true), true);
assert.equal(detailedMoneyVisible("ADMIN", "simple", true), false, "Simple is not the Detailed money layout");
assert.equal(densityMoneyVisible("ADMIN", true), true);
assert.equal(densityMoneyVisible("OFFICE", true), true);
for (const role of ["FIELD", "MECHANIC", "STAFF"] as const) {
  assert.equal(DEFAULT_COST_VISIBILITY[role], false);
  assert.equal(densityMoneyVisible(role, true), false, `${role} with the toggle ON still has no finance:view`);
  assert.equal(detailedMoneyVisible(role, "detailed", true), false);
}
assert.equal(densityMoneyVisible(null, true), false);

// 7. Wiring (source): the switch lives in the header, is laptop-only, and the provider is mounted once in the shell.
const switchSrc = readFileSync("src/components/layout/view-switch.tsx", "utf8");
assert.match(switchSrc, /cl-seg hidden lg:inline-flex/, "switch is the mockup seg and is hidden below lg in CSS too");
assert.match(readFileSync("src/components/layout/topbar.tsx", "utf8"), /<ViewSwitch/);
assert.match(readFileSync("src/components/layout/app-shell.tsx", "utf8"), /<ViewDensityProvider>/);
assert.doesNotMatch(readFileSync("src/components/layout/view-density-provider.tsx", "utf8"), /fetch\(|sessionStorage|cookie/i, "preference is localStorage only");
assert.doesNotMatch(readFileSync("src/lib/view-density.ts", "utf8"), /prisma|@prisma\/client\/runtime/i);

console.log("view density: ok");
