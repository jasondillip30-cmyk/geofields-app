// Redesign A slice 1, theme tokens (specs/redesign-A-slice1-brief.md section 1). No database.
//  - Outfit is the only UI font and it comes from next/font/google (no new dependency); Manrope / Space Grotesk are gone;
//  - REWORK (Jason, 5 Dec 2026: the approved mockups ARE the spec): the action colour (tailwind brand-700 and --gf-action) is the mockup
//    accent, Apple blue #0071E3 (round1/src/clear.css --accent), with --accent-soft #E8F1FC for light buttons and the active nav item;
//  - no dark mode: color-scheme stays light and nothing opts in with prefers-color-scheme: dark or a dark: class on app screens.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

import config from "../tailwind.config";

const read = (path: string) => readFileSync(path, "utf8");

const layout = read("src/app/layout.tsx");
assert.match(layout, /import \{ Outfit \} from "next\/font\/google"/, "Outfit from next/font/google");
assert.doesNotMatch(layout, /Manrope|Space_Grotesk/, "old fonts removed from the layout");
assert.match(layout, /variable: "--font-outfit"/);

const theme = config.theme?.extend as { colors?: Record<string, unknown>; fontFamily?: Record<string, string[]> };
const brand = theme.colors?.brand as Record<string, string>;
assert.equal(brand["700"], "#0071e3", "action colour is the mockup accent blue");
assert.equal(brand["600"], "#0071e3");
assert.equal(brand["50"], "#e8f1fc", "accent-soft from the mockup");
assert.equal(theme.colors?.link, "#0071e3", "links are the same blue");
for (const family of ["sans", "display"]) {
  assert.ok(theme.fontFamily?.[family]?.[0] === "var(--font-outfit)", `${family} font is Outfit`);
  assert.ok(!theme.fontFamily?.[family]?.join(" ").match(/manrope|grotesk/i));
}
const clear = theme.colors?.clear as Record<string, string>;
assert.deepEqual(
  { page: clear.page, card: clear.card, text: clear.text, muted: clear.muted, hairline: clear.hairline, good: clear.good, warn: clear.warn, bad: clear.bad },
  { page: "#f5f5f7", card: "#ffffff", text: "#1d1d1f", muted: "#6e6e73", hairline: "#d2d2d7", good: "#34c759", warn: "#ff9f0a", bad: "#ff3b30" }
);

const css = read("src/app/globals.css");
assert.match(css, /--gf-action:\s*#0071e3/);
assert.match(css, /--gf-action-soft:\s*#e8f1fc/);
assert.match(css, /color-scheme:\s*light/);
assert.doesNotMatch(css, /prefers-color-scheme:\s*dark/, "no dark mode");
assert.doesNotMatch(css, /#1e63f5|#184ee0|#347eff/i, "the old brand blue is gone");
assert.match(css, /--gf-link:\s*#0071e3/);
assert.match(css, /\.gf-btn-primary\s*\{[^}]*bg-brand-700/s, "primary button is the blue pill");
assert.doesNotMatch(css, /\.gf-btn-primary\s*\{[^}]*bg-black/s);
assert.match(css, /button:focus-visible,\s*a:focus-visible\s*\{[^}]*ring-link/s, "focus ring is system blue");

// Dark mode is out of scope: app screens (not the demo globe) carry no dark: variants.
const files = execFileSync("git", ["ls-files", "src/app", "src/components"], { encoding: "utf8" }).split("\n").filter((f) => /\.tsx$/.test(f) && !f.includes("cobe-globe"));
const dark = files.filter((f) => /\bdark:/.test(read(f)));
assert.deepEqual(dark, [], `no dark: classes (${dark.join(", ")})`);

const button = read("src/components/ui/button.tsx");
assert.match(button, /default: "bg-brand-700 text-white/, "filled blue pill (mockup .btn)");
assert.match(button, /rounded-full/);

// Style guide: 44px tap targets on a phone (the drawn size stays; an invisible 44px box takes the touch).
{
  const css = read("src/app/globals.css");
  assert.match(css, /\.cl-seg > button::after,[\s\S]*?\.cl-round::after,[\s\S]*?\.cl-btn::after[\s\S]*?width: max\(100%, 44px\);\s*height: max\(100%, 44px\);/);
  assert.match(read("src/components/layout/phone-tab-bar.tsx"), /min-h-11/);
  assert.match(read("src/app/drilling-reports/drilling-report-entry-form-card.tsx"), /h-11 w-16/);
}

console.log("redesign tokens: ok");
