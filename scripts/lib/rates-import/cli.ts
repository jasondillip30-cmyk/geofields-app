// Wave 2 billing M2: rates import command line parsing (pure; no database).
import { normalizeCompanyCode } from "../../../src/lib/company-code";

export const USAGE = [
  "Usage:",
  "  npm run db:import:rates -- extract --company=<code> --input=<file.xlsx> [--input=...] --out=<dir outside the repo>",
  "  npm run db:import:rates -- import  --company=<code> --sheet=<review.csv>                        (dry run: prints the plan, writes nothing)",
  "  npm run db:import:rates -- import  --company=<code> --sheet=<review.csv> --execute --actor=<admin email> --sign-off=<12 hex from the dry run>"
].join("\n");

export type RateArgs =
  | { command: "extract"; company: string; inputs: string[]; out: string }
  | { command: "import"; company: string; sheet: string; execute: boolean; actor: string | null; signOff: string | null };

export function parseRateArgs(argv: readonly string[]): RateArgs {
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
  if (["company", "input", "out", "sheet", "actor", "sign-off"].some((k) => flags.has(k))) throw new Error("An option is missing its =value.");
  if (opts.has("execute")) throw new Error("--execute takes no value.");
  const company = normalizeCompanyCode(one("company") ?? "");
  if (!company) throw new Error("--company=<code> is required and must be a valid company code.");
  if (command === "extract") {
    const inputs = opts.get("input") ?? [];
    const out = one("out");
    if (inputs.length === 0 || inputs.length > 10) throw new Error("extract needs 1 to 10 --input=<file.xlsx>.");
    if (!out) throw new Error("extract needs --out=<dir>.");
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
