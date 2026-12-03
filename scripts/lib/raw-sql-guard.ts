// Sentinel F4 / spec 6.4: hand-written SQL in src/ must be company-filtered.
// - `$queryRawUnsafe` / `$executeRawUnsafe` are not allowed in src/.
// - Every tagged `$queryRaw` / `$executeRaw` template must mention "companyId", unless the line above
//   says `// tenant-safe: <reason>`. (RLS in phase 6 stays the real control; this catches omissions.)
import fs from "node:fs";
import path from "node:path";

const TAGGED = /\$(queryRaw|executeRaw)\s*(?:<[^`]*?>)?\s*`/g;
const UNSAFE = /\$(queryRawUnsafe|executeRawUnsafe)\b/;
const EXEMPT_DIRS = ["src/lib/db/"]; // the scoped client itself

export function findRawSqlViolations(files: Array<{ file: string; text: string }>) {
  const out: string[] = [];
  for (const { file, text } of files) {
    if (EXEMPT_DIRS.some((dir) => file.startsWith(dir))) continue;
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (UNSAFE.test(line) && !/^\s*(\/\/|\*)/.test(line)) out.push(`${file}:${i + 1}: unsafe raw SQL is not allowed in src/`);
    });
    for (const match of text.matchAll(TAGGED)) {
      const start = (match.index ?? 0) + match[0].length;
      const end = text.indexOf("`", start);
      const template = text.slice(start, end < 0 ? undefined : end);
      const lineNo = text.slice(0, match.index).split("\n").length;
      const above = lines[lineNo - 2] ?? "";
      if (!template.includes('"companyId"') && !/\/\/\s*tenant-safe:\s*\S/.test(above)) {
        out.push(`${file}:${lineNo}: raw SQL without a "companyId" filter (or a "// tenant-safe: <reason>" comment above)`);
      }
    }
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
