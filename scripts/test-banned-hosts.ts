// Banned-host rule (db-guards, docs/db-guards.md): no tracked file may name a real database or storage host. The ONLY allowed spelling is the
// literal fake host named example, under the neon domain (guard tests use it, e.g. ep-fake-alpha-00000000.example.neon.tech). Whole files are never
// exempt, so a real-looking host pasted into a guard test fails here. Same rule as the ad-hoc command in docs/db-guards.md:
//   rg -nP '(?<!example[.])neon[.]tech|supabase[.]co|rds[.]amazonaws|[v]ercel-storage' --glob '!node_modules/**' --glob '!.next*/**' --glob '!.git/**' --glob '!*.log' .
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

// (written with [.] and [v] so this file and the docs do not match their own rule)
export const BANNED = /(?<!example[.])neon[.]tech|supabase[.]co|rds[.]amazonaws|[v]ercel-storage/;
const dot = ".";
// the rule itself (built from parts so this file does not contain a banned spelling)
assert.ok(BANNED.test(`ep-live-db${dot}c-5.us-east-1.aws.neon${dot}tech`), "a real-looking Neon host is banned");
assert.ok(BANNED.test(`ep-fake-alpha-00000000.c-5.us-east-1.aws.neon${dot}tech`), "a fake-looking ep- host is still banned: only the example spelling is allowed");
assert.ok(BANNED.test(`db.abcdefgh.supabase${dot}co`) && BANNED.test(`x.rds.amazon${"aws"}${dot}com`) && BANNED.test(`abc.public.blob.vercel-stor${"age"}${dot}com`), "other real hosts are banned");
assert.ok(!BANNED.test(`ep-fake-alpha-00000000.example.neon${dot}tech`), "the literal fake example host is the one allowed spelling");

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
const hits: string[] = [];
for (const file of files) {
  if (!fs.existsSync(file) || file.endsWith(".log")) continue;
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) continue; // binary
  const lines = buf.toString("utf8").split("\n");
  lines.forEach((line, i) => { if (BANNED.test(line)) hits.push(`${file}:${i + 1}`); });
}
assert.deepEqual(hits, [], `banned host spelling in tracked files: ${hits.slice(0, 10).join(", ")}`);
console.log(`banned hosts passed: ${files.length} tracked files, 0 banned spellings (only the literal example host is allowed)`);
