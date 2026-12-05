// Every mutating HTTP handler (POST/PUT/PATCH/DELETE) and server action must go through
// assertCompanyWritable, or a session guard that calls it, or be explicitly allowlisted with a reason.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const METHODS = "POST|PUT|PATCH|DELETE";
const DIRECT_GUARDS = [
  "assertCompanyWritable",
  "refuseUnlessCompanyWritable",
  "requireApiPermission",
  "requireAnyApiPermission",
  "requireActiveApiSession",
  "requireApiPermissionWithCosts",
  "requireStockUsageDecider"
];
const WRAPPERS: Record<string, string> = {
  safetyActor: "src/lib/safety-incident-server.ts"
};

/** Prefix or exact path -> reason. Keep these short and specific. */
const ALLOWLIST: Record<string, string> = {
  "src/app/api/auth/": "Authentication and recovery; not company business data.",
  "src/app/api/account/": "Account 2FA, recovery and company switch; must stay available when a company is read-only.",
  "src/app/api/companies/route.ts": "Creating a company is flag-gated and writes a new company, not a locked company's business data.",
  "src/app/api/invites/accept/route.ts": "Accepting an invite is account-level and not a write in the caller's current locked company.",
  "src/app/api/join/accept/route.ts": "Joining via a link is account-level.",
  "src/app/api/plans/": "Plan, trial and invoice-request routes only change plan fields and InvoiceRequest.",
  "src/app/api/platform/": "Platform operators (PLATFORM_ADMIN_ACCOUNT_IDS); not company-bound business writes."
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function rel(file: string) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function stripComments(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function allowReason(file: string): string | null {
  if (ALLOWLIST[file]) return ALLOWLIST[file];
  for (const [prefix, reason] of Object.entries(ALLOWLIST)) {
    if (prefix.endsWith("/") && file.startsWith(prefix)) return reason;
  }
  return null;
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? path.join(ROOT, "src", spec.slice(2))
    : spec.startsWith(".")
      ? path.join(path.dirname(path.join(ROOT, from)), spec)
      : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return rel(candidate);
  }
  return null;
}

function collectMutatingTargets(): { file: string; methods: string[] }[] {
  const targets: { file: string; methods: string[] }[] = [];
  const apiRoot = path.join(ROOT, "src/app");
  for (const abs of walk(apiRoot)) {
    const file = rel(abs);
    const text = fs.readFileSync(abs, "utf8");
    if (/(^|\n)\s*["']use server["']/.test(text)) {
      targets.push({ file, methods: ["server-action"] });
    }
    if (!/\/route\.ts$/.test(file) && !file.includes("/route.")) continue;
    const methods = [...text.matchAll(new RegExp(`^export const (${METHODS})\\b`, "gm"))].map((m) => m[1]);
    const reExports = [...text.matchAll(/^export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm)];
    if (methods.length) targets.push({ file, methods });
    for (const m of reExports) {
      const names = m[1].split(",").map((n) => n.trim().split(/\s+as\s+/).pop()!).filter((n) => new RegExp(`^(${METHODS})$`).test(n));
      if (!names.length) continue;
      const target = resolveImport(file, m[2]);
      if (target) targets.push({ file: target, methods: names });
    }
  }
  return targets;
}

function fileHasDirectGuard(text: string): boolean {
  return DIRECT_GUARDS.some((name) => new RegExp(`\\b${name}\\s*\\(`).test(text));
}

function fileCallsWrapper(text: string): string[] {
  return Object.keys(WRAPPERS).filter((name) => new RegExp(`\\b${name}\\s*\\(`).test(text));
}

const sources = new Map(
  walk(path.join(ROOT, "src")).map((abs) => [rel(abs), stripComments(fs.readFileSync(abs, "utf8"))])
);

const unguarded: string[] = [];
const allowlisted: string[] = [];
const usedAllow = new Set<string>();
let serverActions = 0;

for (const target of collectMutatingTargets()) {
  const text = sources.get(target.file) ?? stripComments(fs.readFileSync(path.join(ROOT, target.file), "utf8"));
  if (target.methods.includes("server-action")) serverActions += 1;
  const reason = allowReason(target.file);
  if (reason) {
    allowlisted.push(`${target.file} (${target.methods.join(",")}): ${reason}`);
    if (ALLOWLIST[target.file]) usedAllow.add(target.file);
    else {
      for (const key of Object.keys(ALLOWLIST)) if (key.endsWith("/") && target.file.startsWith(key)) usedAllow.add(key);
    }
    continue;
  }
  if (fileHasDirectGuard(text)) continue;
  const wrappers = fileCallsWrapper(text);
  if (wrappers.length) {
    const missing = wrappers.filter((name) => {
      const wrapperText = sources.get(WRAPPERS[name]) ?? "";
      return !/assertCompanyWritable\s*\(/.test(wrapperText);
    });
    if (missing.length === 0) continue;
    unguarded.push(`${target.file} (${target.methods.join(",")}): calls ${missing.join(", ")} but that wrapper does not call assertCompanyWritable`);
    continue;
  }
  unguarded.push(`${target.file} (${target.methods.join(",")}): no assertCompanyWritable (or a session guard that calls it), and not allowlisted`);
}

for (const [key, reason] of Object.entries(ALLOWLIST)) {
  assert.ok(reason.trim(), `allowlist ${key} needs a reason`);
  if (!usedAllow.has(key)) {
    // prefix used if any file matched
    const matched = allowlisted.some((line) => line.startsWith(key) || (key.endsWith("/") && line.startsWith(key)));
    assert.ok(matched, `allowlist entry ${key} is unused — remove it or fix the path`);
  }
}

assert.equal(serverActions, 0, `expected no server actions, found ${serverActions}`);
assert.deepEqual(unguarded, [], `mutating routes must be guarded or allowlisted:\n${unguarded.join("\n")}`);
console.log(
  `plan write guards passed: ${collectMutatingTargets().length} mutating targets, ${allowlisted.length} allowlisted, 0 server actions`
);
