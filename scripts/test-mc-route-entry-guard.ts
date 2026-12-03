// Sentinel phase-2 F1: the arch:guard route-entry rule (scripts/lib/route-entry-guard.ts) is clean on the
// repo and catches each kind of violation. No database.
import assert from "node:assert/strict";

import { checkRepoRouteEntries, findRouteEntryViolations, readRouteGuardAllowlist } from "./lib/route-entry-guard";

const GUARDED = 'import { withCompanyRequest } from "@/lib/db/company-context";\nasync function handleGET(r: Request) { const auth = await requireApiPermission(r, "x"); }\nexport const GET = withCompanyRequest(handleGET);\n';
const check = (files: Record<string, string>, allow: Record<string, string> = {}) =>
  findRouteEntryViolations(Object.entries(files).map(([file, text]) => ({ file, text })), allow);
const one = (files: Record<string, string>, pattern: RegExp, allow: Record<string, string> = {}) => {
  const v = check(files, allow);
  assert.equal(v.length, 1, v.join("\n"));
  assert.match(v[0], pattern);
};

// Repo: clean, and the allowlist is exactly the public routes.
const PUBLIC_ROUTES = [
  "src/app/api/auth/2fa/route.ts", "src/app/api/auth/login/route.ts", "src/app/api/auth/logout/route.ts",
  "src/app/api/auth/password-reset/confirm/route.ts", "src/app/api/auth/password-reset/request/route.ts",
  "src/app/api/auth/signup/route.ts", "src/app/api/auth/verify-email/link/route.ts", "src/app/api/auth/verify-email/password/route.ts",
  "src/app/api/auth/verify-email/resend/route.ts", "src/app/api/auth/verify-email/route.ts", "src/app/api/health/db-host/route.ts"
];
assert.deepEqual(checkRepoRouteEntries(), [], "every route and DB page is wrapped and guarded");
assert.deepEqual(Object.keys(readRouteGuardAllowlist()).sort(), PUBLIC_ROUTES);

// Good shapes.
assert.deepEqual(check({ "src/app/api/a/route.ts": GUARDED }), []);
assert.deepEqual(check({
  "src/app/api/a/route.ts": 'export { GET } from "./handler";',
  "src/app/api/a/handler.ts": GUARDED
}), []);
assert.deepEqual(check({ "src/app/api/b/route.ts": 'export { GET, POST } from "@/app/api/a/route";', "src/app/api/a/route.ts": GUARDED.replace("export const GET", "export const POST = withCompanyRequest(handleGET);\nexport const GET") }), []);
assert.deepEqual(check({ "src/app/api/pub/route.ts": GUARDED.replace(/requireApiPermission\(r, "x"\)/, "1") }, { "src/app/api/pub/route.ts": "public endpoint, no database" }), []);

// Violations.
one({ "src/app/api/a/route.ts": "export async function GET(r: Request) { await requireApiPermission(r, 'x'); }" }, /export GET as withCompanyRequest/);
one({ "src/app/api/a/route.ts": GUARDED.replace("withCompanyRequest(handleGET)", "withPayVisibility(handleGET)") }, /GET is not wrapped/);
one({ "src/app/api/a/route.ts": GUARDED.replace(/requireApiPermission\(r, "x"\)/, "prisma.client.findMany()") }, /no company guard call/);
one({ "src/app/api/a/route.ts": GUARDED.replace("const auth = await requireApiPermission(r, \"x\");", "// requireApiPermission(r) in a comment does not count") }, /no company guard call/);
assert.equal(check({ "src/app/api/a/route.ts": 'export { GET } from "./handler";', "src/app/api/a/handler.ts": "export async function GET() {}" }).some((m) => /handler\.ts: export GET as withCompanyRequest/.test(m)), true);
assert.equal(check({ "src/app/api/a/route.ts": 'export { GET } from "./handler";', "src/app/api/a/handler.ts": "export const GET = withCompanyRequest(h);" }).some((m) => /no company guard call in the handler module/.test(m)), true);
one({ "src/app/api/a/route.ts": 'export { GET } from "./missing";' }, /cannot resolve/);
one({ "src/app/api/a/route.ts": GUARDED }, /calls a guard now/, { "src/app/api/a/route.ts": "public endpoint, no database" });
one({}, /does not exist \(stale entry\)/, { "src/app/api/gone/route.ts": "public endpoint, no database" });
one({ "src/app/api/p/route.ts": GUARDED.replace(/requireApiPermission\(r, "x"\)/, "1") }, /needs a reason/, { "src/app/api/p/route.ts": "x" });

// Pages.
const PAGE = 'import { prisma } from "@/lib/prisma";\nimport { requirePagePermission } from "@/lib/auth/page-session";\nasync function Page() { await requirePagePermission("clients:view"); }\nexport default withCompanyRequest(Page);\n';
assert.deepEqual(check({ "src/app/x/[id]/page.tsx": PAGE }), []);
one({ "src/app/x/[id]/page.tsx": PAGE.replace("export default withCompanyRequest(Page);", "export default Page;") }, /export default withCompanyRequest/);
one({ "src/app/x/[id]/page.tsx": PAGE.replace('await requirePagePermission("clients:view");', "") }, /must call requirePagePermission/);
// A session check alone is not enough: the page must also check the role's permission (Sentinel P2 F5).
one({ "src/app/x/[id]/page.tsx": PAGE.replace('requirePagePermission("clients:view")', "requirePageSession()").replace("{ requirePagePermission }", "{ requirePageSession }") }, /must call requirePagePermission/);
one({ "src/app/x/[id]/page.tsx": PAGE.replace('requirePagePermission("clients:view")', "requirePagePermission(perm)") }, /must call requirePagePermission/);
one({ "src/app/x/widget.tsx": 'import { prisma } from "@/lib/prisma";\nexport function W() {}' }, /outside a route or a wrapped page/);
assert.deepEqual(check({ "src/app/x/plain/page.tsx": "export default function P() { return null; }" }), [], "pages without DB access are not touched");

console.log(`route entry guard passed: repo clean (${PUBLIC_ROUTES.length} public routes allowlisted); unwrapped, unguarded, stale-allowlist and page violations are caught`);
