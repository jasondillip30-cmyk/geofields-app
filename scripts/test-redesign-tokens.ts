// Redesign A slice 1, theme tokens (specs/redesign-A-slice1-brief.md section 1). No database.
//  - Outfit is the only UI font and it comes from next/font/google (no new dependency); Manrope / Space Grotesk are gone;
//  - the action colour (tailwind brand-700 and --gf-action) is Gevro black #000000, not the old blue;
//  - system blue is used for links and focus rings only;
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
assert.equal(brand["700"], "#000000", "action colour is Gevro black");
assert.equal(brand["800"], "#000000");
assert.equal(theme.colors?.link, "#0071e3", "system blue exists only as the link colour");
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
assert.match(css, /--gf-action:\s*#000000/);
assert.match(css, /color-scheme:\s*light/);
assert.doesNotMatch(css, /prefers-color-scheme:\s*dark/, "no dark mode");
assert.doesNotMatch(css, /#1e63f5|#184ee0|#347eff/i, "the old brand blue is gone");
assert.equal(css.match(/0071e3/gi)?.length, 1, "system blue appears once, as the link token");
assert.match(css, /--gf-link:\s*#0071e3/);
assert.match(css, /\.gf-btn-primary\s*\{[^}]*bg-black/s, "primary button is the black pill");
assert.match(css, /button:focus-visible,\s*a:focus-visible\s*\{[^}]*ring-link/s, "focus ring is system blue");

// Dark mode is out of scope: app screens (not the demo globe) carry no dark: variants.
const files = execFileSync("git", ["ls-files", "src/app", "src/components"], { encoding: "utf8" }).split("\n").filter((f) => /\.tsx$/.test(f) && !f.includes("cobe-globe"));
const dark = files.filter((f) => /\bdark:/.test(read(f)));
assert.deepEqual(dark, [], `no dark: classes (${dark.join(", ")})`);

const button = read("src/components/ui/button.tsx");
assert.match(button, /default: "bg-black text-white/, "filled black pill");
assert.match(button, /rounded-full/);

console.log("redesign tokens: ok");
