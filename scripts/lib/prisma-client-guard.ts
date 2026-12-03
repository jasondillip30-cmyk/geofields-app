// Sentinel F5: `new PrismaClient(` only in allowlisted files (scripts/prisma-client-allowlist.json).
// A stray client would skip the company scope (phase 2) and the transitional checks.
import fs from "node:fs";
import path from "node:path";

export const NEW_PRISMA_CLIENT = /new\s+(?:[A-Za-z_$][\w$]*\.)*PrismaClient\s*(?:<[^>]*>)?\s*\(/;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const SCAN_DIRS = ["src", "scripts", "prisma", "services"];
const SKIP_DIRS = new Set(["node_modules", ".next", ".next-build", "dist", "build", "out", "coverage"]);

export function loadPrismaClientAllowlist(root = process.cwd()): Record<string, string> {
  const raw = JSON.parse(fs.readFileSync(path.join(root, "scripts/prisma-client-allowlist.json"), "utf8"));
  return raw.files as Record<string, string>;
}

/** Blank out comments and string/template literals (keeping newlines) so mentions in text don't count. */
export function stripCommentsAndStrings(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g, (m) => m.replace(/[^\n]/g, " "));
}

export function findPrismaClientViolations(files: Array<{ file: string; text: string }>, allowlist: Record<string, string>) {
  const violations: string[] = [];
  for (const { file, text } of files) {
    if (allowlist[file]) continue;
    stripCommentsAndStrings(text).split("\n").forEach((line, index) => {
      if (NEW_PRISMA_CLIENT.test(line)) violations.push(`${file}:${index + 1}: new PrismaClient( outside the allowlist (scripts/prisma-client-allowlist.json)`);
    });
  }
  for (const [file, reason] of Object.entries(allowlist)) {
    if (!reason || reason.trim().length < 10) violations.push(`${file}: allowlist entry needs a reason`);
  }
  return violations;
}

function walk(root: string, dir: string, out: Array<{ file: string; text: string }>) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walk(root, rel, out); }
    else if (SOURCE_EXT.test(entry.name)) out.push({ file: rel, text: fs.readFileSync(path.join(root, rel), "utf8") });
  }
}

export function checkRepoPrismaClients(root = process.cwd()) {
  const files: Array<{ file: string; text: string }> = [];
  for (const dir of SCAN_DIRS) walk(root, dir, files);
  const allowlist = loadPrismaClientAllowlist(root);
  const violations = findPrismaClientViolations(files, allowlist);
  for (const file of Object.keys(allowlist)) {
    if (!fs.existsSync(path.join(root, file))) violations.push(`${file}: allowlisted but missing (remove the entry)`);
  }
  return violations;
}
