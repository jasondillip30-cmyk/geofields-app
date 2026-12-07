// C-18: offline queue owner scope, shared-phone seal, SW shell-only. DB-free.
// Run: node scripts/test-offline-owner-scope.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
assert.ok(existsSync(new URL("../public/offline-seal.mjs", import.meta.url)), "public/offline-seal.mjs must exist");
const seal = await import("../public/offline-seal.mjs");
const { OWNER_KEY, keysToWipe, sealEntries, tagRow, rowOwner, rowMatchesSession, checkSession, syncQueue } = seal;
assert.equal(OWNER_KEY, "gf.offline-drilling.owner");

// --- wipe rule: business data goes, unsent owner work stays sealed ---
const waitingA = { id: "a1", status: "waiting", ownerId: "A", payload: { offlineOwnerId: "A" } };
const entries = [
  ["setup:A", { ownerId: "A", projects: [{ id: "p", billingVersion: "x" }] }],
  ["setup:B", { ownerId: "B", projects: [] }],
  ["report:A:a1", waitingA],
  ["report:A:a2", { id: "a2", status: "review", payload: { offlineOwnerId: "A" } }],
  ["report:A:a3", { id: "a3", status: "sent", payload: { holeNumber: "H1" } }],
  ["draft:A", { id: "d", fields: {} }],
  ["safety-pending:A:k1", { submissionKey: "k1", offlineOwnerId: "A" }],
  ["report:B:b1", { id: "b1", status: "waiting", payload: { offlineOwnerId: "B" } }],
  ["cache:rates", { unitRate: 120 }],
];
assert.deepEqual([...keysToWipe(entries)].sort(), ["cache:rates", "report:A:a3", "setup:A", "setup:B"]);

const memory = new Map(entries);
const result = await sealEntries({ list: async () => [...memory.entries()], remove: async (keys) => { for (const k of keys) memory.delete(k); } });
assert.equal(result.wiped, 4);
assert.equal(result.kept, 5);
assert.ok(![...memory.keys()].some((k) => k.startsWith("setup:")), "setup (rates/lists) wiped for every owner");
assert.ok(memory.has("report:A:a1") && memory.has("draft:A") && memory.has("safety-pending:A:k1"), "unsent work is sealed, never lost");

// --- tagging and ownership ---
const tagged = tagRow({ id: "n1", status: "waiting", payload: { offlineOwnerId: "A" } }, { userId: "A", companyId: "co1" });
assert.equal(tagged.ownerId, "A");
assert.equal(tagged.companyId, "co1");
assert.throws(() => tagRow({ id: "n2", payload: { offlineOwnerId: "A" } }, { userId: "B", companyId: null }), /owner/i);
assert.equal(rowOwner({ id: "x", payload: { offlineOwnerId: "A" } }), "A", "legacy rows fall back to the payload owner");
assert.equal(rowOwner({ id: "x", ownerId: "A", payload: { offlineOwnerId: "B" } }), null, "conflicting owner tags are not trusted");

assert.equal(rowMatchesSession(tagged, "A", { id: "A", companyId: "co1" }), true);
assert.equal(rowMatchesSession(tagged, "A", { id: "B", companyId: "co1" }), false);
assert.equal(rowMatchesSession(tagged, "A", { id: "A", companyId: "co2" }), false, "company must match when tagged");
assert.equal(rowMatchesSession(tagged, "A", null), false);
assert.equal(rowMatchesSession(tagged, "B", { id: "B" }), false, "row owner must equal the page owner");
assert.equal(rowMatchesSession({ id: "l", payload: { offlineOwnerId: "A" } }, "A", { id: "A" }), true, "legacy untagged row, same user");

// --- fake network ---
function network({ sessions, post = () => ({ status: 201, body: { reportId: "r" } }) }) {
  const calls = [];
  let s = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push(method + " " + url);
    if (url === "/api/auth/session") {
      const next = sessions[Math.min(s++, sessions.length - 1)];
      if (next === "offline") throw new TypeError("Failed to fetch");
      if (next === null) return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
      return new Response(JSON.stringify({ user: next }), { status: 200 });
    }
    const { status, body } = post(url, init);
    return new Response(JSON.stringify(body ?? {}), { status });
  };
  return { calls, fetchImpl };
}
const rowsA = [
  tagRow({ id: "11111111-1111-4111-8111-111111111111", status: "waiting", savedAt: "1", payload: { offlineOwnerId: "A" } }, { userId: "A", companyId: null }),
  tagRow({ id: "22222222-2222-4222-8222-222222222222", status: "waiting", savedAt: "2", payload: { offlineOwnerId: "A" } }, { userId: "A", companyId: null }),
];
function hooks() {
  const seen = { sent: [], review: [], mismatch: [] };
  return { seen, onSent: async (row) => { seen.sent.push(row.id); }, onReview: async (row) => { seen.review.push(row.id); }, onMismatch: async (user) => { seen.mismatch.push(user?.id ?? null); } };
}

// A-then-B shared phone: A queued two plods; B signs in on the same phone mid-sync.
{
  const net = network({ sessions: [{ id: "A" }, { id: "B" }] });
  const h = hooks();
  const out = await syncQueue({ owner: "A", rows: rowsA, fetch: net.fetchImpl, ...h });
  assert.equal(out.stopped, "mismatch");
  assert.equal(out.sent, 1);
  assert.deepEqual(h.seen.sent, [rowsA[0].id]);
  assert.deepEqual(h.seen.mismatch, ["B"]);
  assert.equal(net.calls.filter((c) => c.startsWith("POST")).length, 1, "A's second plod is never POSTed under B");
  assert.deepEqual(net.calls, ["GET /api/auth/session", "POST /api/drilling-reports", "GET /api/auth/session"]);
}
// B already signed in when A's page wakes up (visibilitychange / online): zero POSTs.
{
  const net = network({ sessions: [{ id: "B" }] });
  const h = hooks();
  const out = await syncQueue({ owner: "A", rows: rowsA, fetch: net.fetchImpl, ...h });
  assert.equal(out.stopped, "mismatch");
  assert.equal(out.sent, 0);
  assert.equal(net.calls.filter((c) => c.startsWith("POST")).length, 0);
}
// Session re-checked before EVERY POST; the Idempotency-Key and owner go with each row.
{
  const posts = [];
  const net = network({ sessions: [{ id: "A" }], post: (url, init) => { posts.push(init); return { status: 201, body: { reportId: "r" } }; } });
  const h = hooks();
  const out = await syncQueue({ owner: "A", rows: rowsA, fetch: net.fetchImpl, ...h });
  assert.equal(out.stopped, null);
  assert.equal(out.sent, 2);
  assert.deepEqual(net.calls, ["GET /api/auth/session", "POST /api/drilling-reports", "GET /api/auth/session", "POST /api/drilling-reports"]);
  assert.equal(new Headers(posts[0].headers).get("Idempotency-Key"), rowsA[0].id);
  assert.equal(JSON.parse(posts[1].body).offlineOwnerId, "A");
}
// Signed out / offline / 403: stop, keep the queue (no review, no mismatch wipe).
for (const [sessions, post, stopped] of [
  [[null], undefined, "signed-out"],
  [["offline"], undefined, "unreachable"],
  [[{ id: "A" }], () => ({ status: 403, body: { message: "Sign in as the account that saved this report." } }), "signed-out"],
  [[{ id: "A" }], () => ({ status: 401, body: {} }), "signed-out"],
]) {
  const net = network({ sessions, post });
  const h = hooks();
  const out = await syncQueue({ owner: "A", rows: rowsA, fetch: net.fetchImpl, ...h });
  assert.equal(out.stopped, stopped);
  assert.equal(out.sent, 0);
  assert.deepEqual(h.seen, { sent: [], review: [], mismatch: [] });
}
// A row whose owner tag disagrees with the page owner is never sent, even if the session matches the page.
{
  const net = network({ sessions: [{ id: "A" }] });
  const h = hooks();
  const foreign = { ...rowsA[0], ownerId: "B", payload: { offlineOwnerId: "B" } };
  const out = await syncQueue({ owner: "A", rows: [foreign], fetch: net.fetchImpl, ...h });
  assert.equal(net.calls.filter((c) => c.startsWith("POST")).length, 0);
  assert.notEqual(out.stopped, null);
}
// GEV-6 F-OS6: a validation error moves that row to review and the pass continues (session check per row kept).
{
  let n = 0;
  const net = network({ sessions: [{ id: "A" }], post: () => (n++ === 0 ? { status: 400, body: { message: "bad" } } : { status: 201, body: { reportId: "r" } }) });
  const h = hooks();
  const out = await syncQueue({ owner: "A", rows: rowsA, fetch: net.fetchImpl, ...h });
  assert.equal(out.stopped, "review");
  assert.equal(out.sent, 1);
  assert.deepEqual(h.seen.review, [rowsA[0].id]);
  assert.deepEqual(h.seen.sent, [rowsA[1].id]);
  assert.deepEqual(net.calls.map((c) => c.split(" ")[0]), ["GET", "POST", "GET", "POST"]);
}
assert.deepEqual(await checkSession(network({ sessions: [{ id: "A", companyId: "c" }] }).fetchImpl), { state: "user", user: { id: "A", companyId: "c" } });
assert.deepEqual(await checkSession(network({ sessions: [null] }).fetchImpl), { state: "signed-out" });
assert.deepEqual(await checkSession(network({ sessions: ["offline"] }).fetchImpl), { state: "unreachable" });

// --- service worker: app shell only ---
const sw = read("public/offline-drilling-sw.js");
const shell = JSON.parse(sw.match(/const SHELL = (\[[\s\S]*?\]);/)[1].replace(/,\s*\]/, "]"));
assert.ok(shell.includes("/offline-seal.mjs"), "new module is part of the offline shell");
for (const path of shell) assert.match(path, /^\/[a-z0-9-]+\.(html|css|js|mjs|webmanifest|svg)$/, "shell entry " + path);
assert.doesNotMatch(sw, /\/api\/|token|Authorization|cookie/i, "SW never touches API responses or credentials");
assert.match(sw, /event\.request\.method !== "GET"/);
assert.match(sw, /url\.origin !== self\.location\.origin/);
assert.match(sw, /!SHELL\.includes\(url\.pathname\)/);
assert.doesNotMatch(sw, /gf-offline-drilling-v6"/, "cache version bumped so old shells are dropped");
assert.ok(read("src/middleware.ts").includes('"/offline-seal.mjs"'), "seal module is a public asset");

// --- wiring ---
const page = read("public/offline-drilling.js");
assert.match(page, /from "\.\/offline-seal\.mjs"/);
assert.doesNotMatch(page, /fetch\("\/api\/drilling-reports"/, "sync POSTs only through syncQueue");
assert.match(page, /syncQueue\(/);
assert.match(page, /tagRow\(/);
const lock = page.slice(page.indexOf('byId("lock").addEventListener'), page.indexOf('byId("cancel-edit")'));
assert.match(lock, /sealOfflineData\(/, "Lock wipes business data");
const startFn = page.slice(page.indexOf("async function start()"));
assert.match(startFn, /sealOfflineData\(/, "session/owner mismatch on open wipes business data");
assert.doesNotMatch(page, /localStorage\.setItem\((?!ownerKey|OWNER_KEY)/, "only the owner id goes to localStorage");
const safety = read("public/offline-safety.mjs");
assert.match(safety, /from "\.\/offline-seal\.mjs"/);
const sendLoop = safety.slice(safety.indexOf('send.addEventListener("click"'));
assert.ok(sendLoop.indexOf("checkSession(") > -1 && sendLoop.indexOf("checkSession(") < sendLoop.indexOf('fetch("/api/safety-incidents"'),
  "incident sends re-check the session before each POST");
const provider = read("src/components/layout/role-provider.tsx");
const logout = provider.slice(provider.indexOf("const logout = useCallback"));
assert.match(logout, /offline-seal\.mjs/, "app logout seals offline data");
assert.match(logout, /sealOfflineData/);
const login = read("src/app/login/page.tsx");
assert.match(login, /offline-seal\.mjs/, "login as a different user seals offline data");
for (const source of [page, safety, read("public/offline-seal.mjs")]) {
  assert.doesNotMatch(source, /password|gf_session|document\.cookie/i, "no credentials in offline storage code");
}
console.log("offline owner scope (C-18): all checks passed");
