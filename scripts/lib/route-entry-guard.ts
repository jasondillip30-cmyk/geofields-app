// Sentinel phase-2 F1: every request runs in its own company context and passes a company guard.
// arch:guard rules for src/app:
// 1. Every exported HTTP handler of a route.ts is `export const M = withCompanyRequest(...)` (a fresh
//    AsyncLocalStorage.run context per request, ended with the handler), or a re-export of a handler from a
//    module that follows these rules itself. `export async function GET` is refused.
// 2. Every route (or the handler module it re-exports) calls a company guard, unless it is on
//    scripts/route-guard-allowlist.json with a reason (public routes). Stale allowlist entries fail.
// 3. A page/layout that imports the Prisma client or the page session is `export default withCompanyRequest(...)`
//    and calls requirePagePermission(permission) (DB-checked session + the role's permission, Sentinel P2 F5). Other src/app files outside src/app/api may not import
//    the Prisma client (DB access goes through a route or a wrapped page).
import fs from "node:fs";
import path from "node:path";

export const ROUTE_GUARDS = [
  "requireApiPermission", "requireAnyApiPermission", "requireActiveApiSession",
  "getActiveSessionFromRequest", "safetyActor", "requireStockUsageDecider", "requireAccountApiSession", "resolveActiveSessionToken", "requireSignedInAccount", "requirePlatformAdmin"
] as const;
const METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";
const GUARD_CALL = new RegExp(`\\b(${ROUTE_GUARDS.join("|")})\\s*\\(`);
const PAGE_FILE = /\/(page|layout|template|default)\.tsx?$/;
const DB_IMPORT = /from\s+["']@\/lib\/(prisma|db\/unscoped|db\/scoped-prisma)["']/;
const PAGE_SESSION_IMPORT = /from\s+["']@\/lib\/auth\/page-session["']/;

type SourceFile = { file: string; text: string };

function stripComments(text: string) {
  // Block comments, and line comments not inside a URL ("http://...").
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function resolveSpecifier(from: string, spec: string, files: Map<string, string>): string | null {
  const base = spec.startsWith("@/") ? path.posix.join("src", spec.slice(2)) : spec.startsWith(".") ? path.posix.join(path.posix.dirname(from), spec) : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) if (files.has(candidate)) return candidate;
  return null;
}

export function findRouteEntryViolations(sources: SourceFile[], allowlist: Record<string, string>) {
  const files = new Map(sources.map((s) => [s.file, stripComments(s.text)]));
  const out: string[] = [];
  const handlerModules = new Set<string>();

  const checkHandlers = (file: string, text: string) => {
    let ownHandlers = 0;
    for (const m of text.matchAll(new RegExp(`^export\\s+(?:async\\s+)?function\\s+(${METHODS})\\b`, "gm"))) {
      out.push(`${file}: export ${m[1]} as withCompanyRequest(handler) (export const ${m[1]} = withCompanyRequest(...))`);
    }
    for (const m of text.matchAll(new RegExp(`^export\\s+(?:const|let|var)\\s+(${METHODS})\\b\\s*(?::[^=]*)?=\\s*([^\\n]*)`, "gm"))) {
      ownHandlers += 1;
      if (!/^withCompanyRequest\s*\(/.test(m[2].trim())) out.push(`${file}: ${m[1]} is not wrapped in withCompanyRequest(...)`);
    }
    for (const m of text.matchAll(/^export\s*\{([^}]*)\}\s*(?:from\s*["']([^"']+)["'])?\s*;?/gm)) {
      const names = m[1].split(",").map((n) => n.trim().split(/\s+as\s+/).pop()!).filter((n) => new RegExp(`^(${METHODS})$`).test(n));
      if (names.length === 0) continue;
      if (!m[2]) { out.push(`${file}: re-exported handler ${names.join(", ")} must be declared as export const ... = withCompanyRequest(...)`); continue; }
      const target = resolveSpecifier(file, m[2], files);
      if (!target) { out.push(`${file}: cannot resolve handler module ${m[2]}`); continue; }
      handlerModules.add(target);
    }
    return ownHandlers;
  };

  const routes = [...files.keys()].filter((f) => f.startsWith("src/app/") && /\/route\.ts$/.test(f));
  const guarded = new Set<string>();
  for (const file of routes) {
    const text = files.get(file)!;
    const own = checkHandlers(file, text);
    if (own > 0) {
      if (GUARD_CALL.test(text)) guarded.add(file);
      else if (!allowlist[file]) out.push(`${file}: no company guard call (${ROUTE_GUARDS.join(", ")}); add one or list the route in scripts/route-guard-allowlist.json with a reason`);
    }
  }
  for (const file of handlerModules) {
    if (routes.includes(file)) continue; // checked as a route
    const text = files.get(file)!;
    if (checkHandlers(file, text) === 0) out.push(`${file}: handler module exports no withCompanyRequest handler`);
    if (GUARD_CALL.test(text)) guarded.add(file);
    else if (!allowlist[file]) out.push(`${file}: no company guard call in the handler module`);
  }
  for (const [file, reason] of Object.entries(allowlist)) {
    if (!files.has(file)) out.push(`allowlist: ${file} does not exist (stale entry)`);
    else if (guarded.has(file)) out.push(`allowlist: ${file} calls a guard now; remove it from the allowlist`);
    if (!reason || reason.trim().length < 10) out.push(`allowlist: ${file} needs a reason`);
  }

  for (const [file, text] of files) {
    if (!file.startsWith("src/app/") || /\/route\.ts$/.test(file) || handlerModules.has(file)) continue;
    const usesDb = DB_IMPORT.test(text) || PAGE_SESSION_IMPORT.test(text);
    if (!usesDb) continue;
    if (PAGE_FILE.test(file)) {
      if (!/^export\s+default\s+withCompanyRequest\s*\(/m.test(text)) out.push(`${file}: a page that reads the database must be export default withCompanyRequest(Page)`);
      if (!/\brequirePagePermission\s*\(\s*["'][a-z-]+:[a-z-]+["']\s*\)/.test(text)) out.push(`${file}: a page that reads the database must call requirePagePermission("<permission>") (session check plus the role's permission)`);
    } else if (!file.startsWith("src/app/api/") && DB_IMPORT.test(text)) {
      out.push(`${file}: imports the Prisma client outside a route or a wrapped page`);
    }
  }
  return out;
}

function walk(root: string, dir: string, out: SourceFile[]) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) walk(root, rel, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push({ file: rel, text: fs.readFileSync(path.join(root, rel), "utf8") });
  }
}

export function readRouteGuardAllowlist(root = process.cwd()): Record<string, string> {
  return (JSON.parse(fs.readFileSync(path.join(root, "scripts/route-guard-allowlist.json"), "utf8")) as { routes: Record<string, string> }).routes;
}

export function checkRepoRouteEntries(root = process.cwd()) {
  const sources: SourceFile[] = [];
  walk(root, "src/app", sources);
  return findRouteEntryViolations(sources, readRouteGuardAllowlist(root));
}
