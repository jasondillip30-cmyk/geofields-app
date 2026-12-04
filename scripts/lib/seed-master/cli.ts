// Wave 2 master-data seed: command line parsing, the target guard and the off-repo file rules. Pure or file-only; no database.
//   extract --company=<code> --input=<file.xlsx> [--input=<file.xlsx> ...] --out=<dir>
//   import  --company=<code> --sheet=<review.csv> [--execute --actor=<admin email> --sign-off=<12 hex>]   (dry run unless --execute)
// Customer files stay OFF the repo: an input, sheet, output directory or manifest inside the repository is refused, and outputs are created
// with mode 0600 and never overwritten.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { normalizeCompanyCode } from "../../../src/lib/company-code";
import { assertCliNotOnProdDatabase, collectDatabaseTargets, maskHost } from "../../../src/lib/prod-db-guard";
import { MAX_REVIEW_BYTES } from "./review-sheet";

type Env = Record<string, string | undefined>;

export type SeedArgs =
  | { command: "extract"; company: string; inputs: string[]; out: string }
  | { command: "import"; company: string; sheet: string; execute: boolean; actor: string | null; signOff: string | null };

export const USAGE = [
  "Usage:",
  "  npm run db:seed:master -- extract --company=<code> --input=<file.xlsx> [--input=...] --out=<dir outside the repo>",
  "  npm run db:seed:master -- import  --company=<code> --sheet=<review.csv>                        (dry run: prints the plan, writes nothing)",
  "  npm run db:seed:master -- import  --company=<code> --sheet=<review.csv> --execute --actor=<admin email> --sign-off=<12 hex from the dry run>"
].join("\n");

export function parseSeedArgs(argv: readonly string[]): SeedArgs {
  const [command, ...rest] = argv;
  if (command !== "extract" && command !== "import") throw new Error(`Unknown or missing command.\n${USAGE}`);
  const opts = new Map<string, string[]>();
  const flags = new Set<string>();
  for (const arg of rest) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!m) throw new Error(`Unexpected argument ${JSON.stringify(arg.slice(0, 40))}.\n${USAGE}`);
    if (m[2] === undefined) flags.add(m[1]);
    else opts.set(m[1], [...(opts.get(m[1]) ?? []), m[2]]);
  }
  const one = (key: string) => {
    const v = opts.get(key) ?? [];
    if (v.length > 1) throw new Error(`--${key} was given more than once.`);
    return v[0] ?? null;
  };
  const allowed = command === "extract" ? ["company", "input", "out"] : ["company", "sheet", "actor", "sign-off", "execute"];
  for (const k of [...opts.keys(), ...flags]) if (!allowed.includes(k)) throw new Error(`Option --${k} is not valid for ${command}.\n${USAGE}`);
  if (flags.has("company") || flags.has("input") || flags.has("out") || flags.has("sheet") || flags.has("actor") || flags.has("sign-off")) throw new Error("An option is missing its =value.");
  const company = normalizeCompanyCode(one("company") ?? "");
  if (!company) throw new Error("--company=<code> is required and must be a valid company code.");
  if (command === "extract") {
    const inputs = opts.get("input") ?? [];
    const out = one("out");
    if (inputs.length === 0 || inputs.length > 10) throw new Error("extract needs 1 to 10 --input=<file.xlsx>.");
    if (!out) throw new Error("extract needs --out=<dir>.");
    if (flags.has("execute")) throw new Error("--execute belongs to import.");
    return { command, company, inputs, out };
  }
  const sheet = one("sheet");
  if (!sheet) throw new Error("import needs --sheet=<review.csv>.");
  const execute = flags.has("execute");
  const actor = one("actor");
  const signOff = one("sign-off");
  if (execute && (!actor || !signOff)) throw new Error("--execute needs --actor=<admin email> and --sign-off=<12 hex from the dry run>.");
  if (!execute && (actor || signOff)) throw new Error("--actor and --sign-off only apply with --execute (the default is a dry run).");
  if (signOff && !/^[0-9a-f]{12}$/.test(signOff)) throw new Error("--sign-off must be 12 lowercase hex characters.");
  return { command, company, sheet, execute, actor, signOff };
}

export const SEED_ALLOWED_HOSTS_ENV = "GEOFIELDS_SEED_ALLOWED_HOSTS";

/**
 * Production and unidentified remote hosts are refused before any connection. Importing into production needs its own reviewed change.
 * Scout F3: not being on the production list is not enough. Every database host must be local, or be named exactly in
 * GEOFIELDS_SEED_ALLOWED_HOSTS (a comma-separated list for a QA database someone chose on purpose); any other remote host is refused,
 * so a second alias of the production host that the production list missed can't be seeded by accident.
 */
export function assertSeedTarget(env: Env = process.env): void {
  if (env.VERCEL_ENV === "production" || env.NODE_ENV === "production") throw new Error("Seed refused: production environment.");
  assertCliNotOnProdDatabase(env);
  const allowed = new Set((env[SEED_ALLOWED_HOSTS_ENV] ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));
  for (const target of collectDatabaseTargets(env)) {
    if (target.isLocal || allowed.has(target.host)) continue;
    throw new Error(`Seed refused: ${maskHost(target.host)} is not a local host and is not named in ${SEED_ALLOWED_HOSTS_ENV} (local and QA databases only).`);
  }
}

export const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

function realOrParent(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    // Not there yet: resolve the nearest existing parent so a symlinked parent is still caught.
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(realOrParent(parent), path.basename(abs));
  }
}

/** Refuses a path inside the repository (the repository is public; customer files never go in it). */
export function assertOffRepo(p: string, what: string, root: string = REPO_ROOT): string {
  const real = realOrParent(p);
  const realRoot = fs.realpathSync(root);
  const rel = path.relative(realRoot, real);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) throw new Error(`${what} is inside the repository: keep customer files outside it.`);
  return real;
}

export function readSheetFile(file: string): { text: string; sha256: string } {
  const real = assertOffRepo(file, "The review sheet");
  const st = fs.statSync(real);
  if (!st.isFile()) throw new Error("The review sheet is not a file.");
  if (st.size > MAX_REVIEW_BYTES) throw new Error(`The review sheet is larger than ${MAX_REVIEW_BYTES / 1024} KB.`);
  const buf = fs.readFileSync(real);
  return { text: buf.toString("utf8"), sha256: crypto.createHash("sha256").update(buf).digest("hex") };
}

export const fileId = (buf: Buffer) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);

/** Create a new file, mode 0600, refusing to overwrite. */
export function writeNewPrivateFile(file: string, content: string): void {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content);
  } finally {
    fs.closeSync(fd);
  }
}
