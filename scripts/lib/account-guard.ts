// Accounts guard (spec multi-company.md section 1, 6 and 10 item 3), static, no database.
// - schema: Account must never hold a date of birth, an ID number, an address or bank/card details (column
//   names checked); User (the membership) may have no single-column unique except id (uniqueness is per company
//   or per account, never global on a membership column).
// - boundary: in src/, only src/lib/auth/accounts/* may use the Account*, LoginSession and AccountEvent
//   delegates (`.account.`, `.loginSession.` ...). Everything else goes through that folder's functions.
import fs from "node:fs";
import path from "node:path";

import { parseModels } from "./tenant-schema-guard";

export const ACCOUNT_MODELS = ["Account", "AccountIdentity", "AccountRecoveryCode", "AccountToken", "LoginSession", "AccountEvent"] as const;
const FORBIDDEN_ACCOUNT_COLUMN = /(birth|dob|nationalid|idnumber|passport|address|bank|iban|cardnumber)/i;
export const ACCOUNT_BOUNDARY_DIR = "src/lib/auth/accounts/";
const DELEGATE = /\.(account|accountIdentity|accountRecoveryCode|accountToken|loginSession|accountEvent)\s*\.\s*(find\w*|create\w*|update\w*|upsert|delete\w*|count|aggregate|groupBy)\s*\(/g;

export function checkAccountSchema(schema: string): string[] {
  const failures: string[] = [];
  const models = parseModels(schema);
  for (const model of models.filter((m) => (ACCOUNT_MODELS as readonly string[]).includes(m.name))) {
    for (const line of model.body.split("\n")) {
      const field = line.match(/^\s+(\w+)\s+\w/);
      if (field && !field[1].startsWith("@") && FORBIDDEN_ACCOUNT_COLUMN.test(field[1])) {
        failures.push(`${model.name}.${field[1]}: accounts never store birth dates, ID numbers, addresses or bank/card details`);
      }
    }
  }
  const user = models.find((m) => m.name === "User");
  if (user) {
    for (const line of user.body.split("\n")) {
      const field = line.match(/^\s+(\w+)\s+[^\n]*@unique\b/);
      if (field && field[1] !== "id") failures.push(`User.${field[1]}: no single-column unique on a membership column (use a per-company or per-account compound)`);
      const compound = line.match(/^\s+@@unique\(\[\s*(\w+)\s*\]/);
      if (compound && compound[1] !== "id") failures.push(`User: @@unique([${compound[1]}]) is a single-column unique on a membership column`);
    }
  }
  return failures;
}

function strip(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

export function checkAccountBoundary(files: Array<{ file: string; text: string }>): string[] {
  const out: string[] = [];
  for (const { file, text } of files) {
    if (!file.startsWith("src/") || file.startsWith(ACCOUNT_BOUNDARY_DIR)) continue;
    for (const m of strip(text).matchAll(DELEGATE)) {
      out.push(`${file}:${strip(text).slice(0, m.index).split("\n").length}: ${m[1]}.${m[2]} outside ${ACCOUNT_BOUNDARY_DIR} (use the accounts functions)`);
    }
  }
  return out;
}

function walk(root: string, dir: string, out: Array<{ file: string; text: string }>) {
  if (!fs.existsSync(path.join(root, dir))) return;
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) walk(root, rel, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push({ file: rel, text: fs.readFileSync(path.join(root, rel), "utf8") });
  }
}

export function checkRepoAccounts(root = process.cwd()) {
  const files: Array<{ file: string; text: string }> = [];
  walk(root, "src", files);
  return [...checkAccountSchema(fs.readFileSync(path.join(root, "prisma/schema.prisma"), "utf8")), ...checkAccountBoundary(files)];
}
