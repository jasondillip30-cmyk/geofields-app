// Sentinel phase-2 F6: a write that changes an existing user's `role`, `isActive` or `passwordHash` must also
// bump `sessionVersion` (through sessionVersionBump() in src/lib/auth/session-version.ts), or the user's old
// tokens would stay valid. Checked on every `.user.update(` / `.user.updateMany(` / `.user.upsert(` in src/,
// prisma/ and non-test scripts: the inline `data: {...}` (for upsert, its `update: {...}`) that names one of
// those fields must also name sessionVersion. A call whose data is not an inline object cannot be checked and fails.
// Creates are fine (a new user starts at version 0). Test files are exempt (they change roles on purpose).
import fs from "node:fs";
import path from "node:path";

const USER_WRITE = /\.user\.(update|updateMany|upsert)\s*\(/g;
const SENSITIVE = /\b(role|isActive|passwordHash)\b/;

function strip(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** Text between the bracket at `open` and its match (strings are not special-cased; good enough for call arguments). */
function balanced(text: string, open: number) {
  const pairs: Record<string, string> = { "(": ")", "{": "}" };
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === ")" || ch === "}") {
      if (stack.pop() !== ch) return null;
      if (stack.length === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

export function findSessionVersionViolations(files: Array<{ file: string; text: string }>) {
  const out: string[] = [];
  for (const { file, text: raw } of files) {
    if (/(^|\/)test-[^/]*\.ts$/.test(file) || file === "src/lib/auth/session-version.ts") continue;
    const text = strip(raw);
    for (const m of text.matchAll(USER_WRITE)) {
      const line = text.slice(0, m.index).split("\n").length;
      const args = balanced(text, m.index! + m[0].length - 1);
      const where = `${file}:${line}`;
      if (args === null) { out.push(`${where}: cannot read the arguments of user.${m[1]}`); continue; }
      const key = m[1] === "upsert" ? "update" : "data";
      const start = new RegExp(`\\b${key}\\s*:\\s*\\{`).exec(args);
      if (!start) { out.push(`${where}: user.${m[1]} needs an inline \`${key}: { ... }\` so the sessionVersion rule can be checked`); continue; }
      const block = balanced(args, start.index + start[0].length - 1) ?? "";
      if (SENSITIVE.test(block) && !/\bsessionVersion/.test(block)) {
        out.push(`${where}: user.${m[1]} changes role/isActive/passwordHash without sessionVersion; spread sessionVersionBump({...}) from @/lib/auth/session-version into the data`);
      }
    }
  }
  return out;
}

function walk(root: string, dir: string, out: Array<{ file: string; text: string }>) {
  if (!fs.existsSync(path.join(root, dir))) return;
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(root, rel, out); }
    else if (/\.(ts|tsx|mjs)$/.test(entry.name)) out.push({ file: rel, text: fs.readFileSync(path.join(root, rel), "utf8") });
  }
}

export function checkRepoSessionVersion(root = process.cwd()) {
  const files: Array<{ file: string; text: string }> = [];
  for (const dir of ["src", "prisma", "scripts"]) walk(root, dir, files);
  return findSessionVersionViolations(files);
}
