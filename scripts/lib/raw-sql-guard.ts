// Sentinel F4 / spec 6.4, phase 2: hand-written SQL in src/ goes through rawScoped / executeScoped
// (src/lib/db/raw-scoped.ts), which inserts the company filter itself. Outside src/lib/db/:
// - no `$queryRaw` / `$executeRaw` / `$queryRawUnsafe` / `$executeRawUnsafe` at all;
// - no `Prisma.raw(` (unescaped SQL text could carry or drop a tenant filter).
// This replaces the phase-1 heuristic ("template mentions companyId"). RLS in phase 6 stays the real control.
import fs from "node:fs";
import path from "node:path";

const RAW_CALL = /\$(queryRaw|executeRaw|queryRawUnsafe|executeRawUnsafe)\b/;
const PRISMA_RAW = /\bPrisma\.raw\s*\(/;
const EXEMPT_DIRS = ["src/lib/db/"]; // the scoped client and rawScoped themselves

export function findRawSqlViolations(files: Array<{ file: string; text: string }>) {
  const out: string[] = [];
  for (const { file, text } of files) {
    if (EXEMPT_DIRS.some((dir) => file.startsWith(dir))) continue;
    text.split("\n").forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      const call = RAW_CALL.exec(line);
      if (call) out.push(`${file}:${i + 1}: $${call[1]} is not allowed in src/; use rawScoped / executeScoped from @/lib/db/raw-scoped`);
      if (PRISMA_RAW.test(line)) out.push(`${file}:${i + 1}: Prisma.raw is not allowed in src/ (unescaped SQL)`);
    });
  }
  return out;
}

function walk(root: string, dir: string, out: Array<{ file: string; text: string }>) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) walk(root, rel, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push({ file: rel, text: fs.readFileSync(path.join(root, rel), "utf8") });
  }
}

export function checkRepoRawSql(root = process.cwd()) {
  const files: Array<{ file: string; text: string }> = [];
  walk(root, "src", files);
  return findRawSqlViolations(files);
}
