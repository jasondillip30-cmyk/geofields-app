// Sentinel N1 should-fix 2: the cookie-only page-role lookup (src/lib/auth/page-role.ts, resolvePageSessionRole) must not exist on the
// launch line, so no later change wires it instead of the DB-checked requirePagePermission session. No database needed.
// PAGE_ROLE_REF (default HEAD) picks the tree to check; run it on 16327b5 to see it fail.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const ref = process.env.PAGE_ROLE_REF || "HEAD";
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });
const files = git("ls-tree", "-r", "--name-only", ref).split("\n").filter(Boolean);
assert.ok(!files.includes("src/lib/auth/page-role.ts"), `${ref}: src/lib/auth/page-role.ts must be deleted`);
let hits = "";
try { hits = git("grep", "-l", "-E", "page-role|resolvePageSessionRole", ref, "--", "src"); } catch { hits = ""; }
assert.equal(hits.trim(), "", `${ref}: nothing in src may import page-role / resolvePageSessionRole:\n${hits}`);
const pagesUsingSession = git("grep", "-l", "requirePagePermission", ref, "--", "src/app/projects/[projectId]/page.tsx", "src/app/rigs/[rigId]/page.tsx");
assert.equal(pagesUsingSession.trim().split("\n").length, 2, "project and rig pages use the DB-checked requirePagePermission session");
console.log(`page-role removed (${ref}): no cookie-only page role lookup; project and rig pages use requirePagePermission`);
