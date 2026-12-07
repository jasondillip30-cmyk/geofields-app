// GEV-6 F-OS3 retention. Node 24, memory-only fixtures, synthetic HTTP.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DB_NAME, OWNER_KEY, openOwnerVault, openStore, sealOfflineData, maintainStore, noteServerTime, serverTimeSeen } from "../public/offline-seal.mjs";

// Model the v1 adapter's request ordering, transaction abort, and structured cloning.
const stores = new Map();
let quotaFull = false;
globalThis.indexedDB = {
  open(name, version) {
    assert.equal(version, 1);
    const request = {};
    queueMicrotask(() => {
      const db = {
        close() {},
        createObjectStore(store) { assert.equal(store, "data"); stores.set(name, new Map()); },
        transaction(store, mode) {
          assert.equal(store, "data");
          const data = stores.get(name);
          const writes = [];
          const tx = { abort() { this.aborted = true; this.onabort?.(); } };
          const snapshot = new Map(data);
          const result = (value) => {
            const req = { result: structuredClone(value) };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          };
          tx.objectStore = () => ({
            get: (key) => result(snapshot.get(key)),
            getAllKeys: () => result([...snapshot.keys()]),
            getAll: () => result([...snapshot.values()]),
            delete: (k) => writes.push(() => data.delete(k)),
            put: (v, k) => writes.push(() => data.set(k, structuredClone(v))),
            add: (v, k) => {
              assert.ok(!snapshot.has(k));
              writes.push(() => data.set(k, structuredClone(v)));
            }
          });
          queueMicrotask(() => queueMicrotask(() => {
            if (tx.aborted) return;
            if (quotaFull && writes.length) {
              tx.error = new DOMException("quota", "QuotaExceededError");
              tx.abort();
              return;
            }
            if (writes.length) assert.equal(mode, "readwrite");
            writes.forEach((write) => write());
            tx.oncomplete();
          }));
          return tx;
        }
      };
      request.result = db;
      if (!stores.has(name)) request.onupgradeneeded();
      request.onsuccess();
    });
    return request;
  }
};
const hints = new Map();
globalThis.localStorage = {
  getItem: (k) => hints.get(k) ?? null,
  setItem: (k, v) => { assert.equal(k, OWNER_KEY); hints.set(k, v); },
  removeItem: (k) => hints.delete(k)
};
let actor = "A", online = true, posts = [], sessionChecks = 0, postHook = null;
let serverNow = () => Date.now();
const kit = { projects: [{ id: "p", name: "Field project", extraItems: [], billingVersion: "example-version", rigs: [{ id: "r", name: "Rig" }] }] };
globalThis.fetch = async (url, init) => {
  if (!online) throw new TypeError("offline");
  if (url === "/api/auth/session") { sessionChecks++; return Response.json({ user: actor && { id: actor } }, { headers: { Date: new Date(serverNow()).toUTCString() } }); }
  if (url === "/api/offline-drilling") return Response.json({ ownerId: actor, ...kit });
  assert.ok(["/api/drilling-reports", "/api/safety-incidents"].includes(url));
  const payload = JSON.parse(init.body);
  posts.push({ url, payload, actor });
  const custom = postHook?.(payload);
  if (custom) return custom;
  return Response.json({ reportId: "sent-" + posts.length });
};
await openStore();
const rows = stores.get(DB_NAME);

const html = readFileSync(new URL("../public/offline-drilling.html", import.meta.url), "utf8");
class Element {
  value = ""; textContent = ""; dataset = {}; children = []; handlers = new Map();
  addEventListener(event, callback) {
    const handlers = this.handlers.get(event) ?? [];
    handlers.push(callback);
    this.handlers.set(event, handlers);
  }
  async emit(type) { for (const fn of this.handlers.get(type) ?? []) await fn({ type, target: this, preventDefault() {} }); }
  replaceChildren(...items) { this.children = items; this.textContent = ""; this.value = items[0]?.value ?? ""; }
  append(...items) { this.children.push(...items); }
  setAttribute() {}
  focus() {}
  scrollIntoView() {}
  reset() { for (const el of this.controls?.values() ?? []) el.value = el.children[0]?.value ?? ""; }
  querySelectorAll() { return []; }
  querySelector(selector) { this.parts ??= new Map(); if (!this.parts.has(selector)) this.parts.set(selector, new Element()); return this.parts.get(selector); }
}
function makeDom() {
  const els = new Map();
  for (const [, tag, id] of html.matchAll(/<([a-z]+)\b[^>]*?\bid="([^"]+)"[^>]*>/g)) {
    const el = new Element();
    el.hidden = new RegExp('<' + tag + '\\b[^>]*\\bid="' + id + '"[^>]*\\bhidden\\b').test(html);
    els.set(id, el);
  }
  for (const match of html.matchAll(/<form\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)) {
    const form = els.get(match[1]);
    form.controls = new Map([...match[2].matchAll(/name="([^"]+)"/g)].map(([, name]) => [name, new Element()]));
    form.elements = { namedItem: (name) => form.controls.get(name) };
  }
  const document = Object.assign(new Element(), {
    querySelector: (s) => els.get(s.slice(1)), getElementById: (id) => els.get(id),
    createElement: () => new Element()
  });
  return { els, document };
}
let persistCalls = 0;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
  get onLine() { return online; }, serviceWorker: { register: async () => ({}) },
  storage: { persist: async () => { persistCalls++; return false; } }
}});
globalThis.caches = { match: async () => true };
globalThis.FormData = class { constructor(form) { this.form = form; } *[Symbol.iterator]() {
  for (const [name, element] of this.form.controls) yield [name, element.value];
} };
globalThis.Option = class extends Element { constructor(text, value) { super(); this.textContent = text; this.value = value; } };
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function until(check, description) {
  for (let i = 0; i < 400; i++) { if (check()) return; await tick(); }
  assert.fail(description);
}
let els, page = 0;
const el = (id) => els.get(id);
const field = (name) => el("report").elements.namedItem(name);
async function launch() {
  const dom = makeDom();
  els = dom.els;
  globalThis.document = dom.document;
  globalThis.window = new Element();
  const setIntervalOriginal = globalThis.setInterval;
  try {
    globalThis.setInterval = () => {}; // The wall clock isn't part of this test.
    await import("../public/offline-drilling.js?test=" + ++page);
  } finally { globalThis.setInterval = setIntervalOriginal; }
  await until(() => el("readiness").textContent.length && !el("readiness").textContent.includes("Checking"), "field page opened");
  await tick();
}
async function prepare() {
  await el("prepare").emit("click");
  await until(() => !el("prepare").disabled && hints.get(OWNER_KEY) === actor && !el("capture").hidden, "verified setup saved");
  await tick();
}
const queueText = () => [el("queue-summary").textContent, el("queue").textContent, ...el("queue").children.flatMap((e) => e.children.map((i) => i.textContent))].join(" ");
const workKeys = (type) => [...rows.keys()].filter((k) => k.startsWith(type + ":"));
const reportKeys = (o) => workKeys("report").filter((k) => k.startsWith("report:" + o + ":"));
const safetyKeys = (o) => workKeys("safety-pending").filter((k) => k.startsWith("safety-pending:" + o + ":"));
async function recordPlod(hole) {
  await el("open-report").emit("click");
  field("holeNumber").value = hole;
  field("toMeter").value = "4";
  await el("report").emit("submit");
  await tick();
}
async function recordIncident(text) {
  const form = el("offline-safety-form");
  for (const [name, value] of Object.entries({ description: text, location: "Pit", occurredAt: "2026-12-06T06:00", immediateResponse: "" })) form.elements.namedItem(name).value = value;
  await form.emit("submit");
  await tick();
}
const genericOnly = (secret) => {
  assert.equal(el("capture").hidden, true, "no capture after sign-out/lock");
  assert.match(queueText(), /unsent work|unsent reports are saved on this phone/i, "generic notice");
  assert.doesNotMatch(queueText(), new RegExp(secret + "|No saved reports|waiting to send"));
  assert.equal(el("queue").children.length, 0);
};


// GEV-6 F-OS3 (Frankie rule, Sentinel agreed, Dec 7 12:36 AM CST). Failing-first spec for Codex.
// Never delete unsent plods silently: keep them until they sync or the owner signs out. At 30 days from the last
// SERVER-confirmed time (session response Date header), show a visible "sync now" warning. Discard only by an explicit
// owner action with confirmation, from the owner's verified online session.
const DAY = 86400000;
const realNow = Date.now;
const sealedReport = async (vault, id, hole, storedAt) => {
  const key = "report:A:" + id;
  rows.set(key, await vault.encrypt(key, { id, status: "waiting", ownerId: "A", companyId: null, savedAt: new Date(storedAt).toISOString(),
    projectName: "Field project", payload: { offlineOwnerId: "A", projectId: "p", rigId: "r", date: "2026-11-01", shift: "DAY", holeNumber: hole, toMeter: 3 } }, storedAt));
  return key;
};
const warning = () => el("stale-warning");
let confirmAnswer = false, confirmCalls = 0;
globalThis.confirm = () => { confirmCalls++; return confirmAnswer; };

await launch();
await prepare();
online = true;
const vaultA = await openOwnerVault("A");

// 1. A plod older than 30 days (server time) is kept, still sealed, and a visible "sync now" warning shows.
postHook = () => Response.json({ message: "server busy" }, { status: 503 });   // it can't sync yet
const oldKey = await sealedReport(vaultA, "old", "stale-hole", Date.now() - 31 * DAY);
await launch();
assert.ok(rows.has(oldKey), "F-OS3: unsent plod older than 30 days is never deleted silently");
assert.ok(rows.get(oldKey).ciphertext, "kept rows stay sealed under the owner's key");
assert.ok(warning(), "#stale-warning exists in offline-drilling.html");
assert.equal(warning().hidden, false, "F-OS3: visible warning for the owner");
assert.match(warning().textContent, /sync now/i);
online = false;
await launch();
assert.ok(rows.has(oldKey), "offline start never deletes unsent work on age");

// 2. Phone clock jumps 31 days ahead (server time is real): a plod saved minutes ago is kept, no warning.
online = true;
rows.delete(oldKey);
const freshKey = await sealedReport(vaultA, "fresh", "fresh-hole", Date.now() - 5 * 60000);
await launch();                          // learn the server anchor
Date.now = () => realNow() + 31 * DAY;
try {
  online = false;
  await launch();
  assert.ok(rows.has(freshKey), "F-OS3: phone clock jump does not delete");
  assert.equal(warning().hidden, true, "F-OS3: age uses the server anchor, not the phone clock");
} finally { Date.now = realNow; }

// 3. Server time 31 days later: warning, still kept.
online = true;
serverNow = () => realNow() + 31 * DAY;
await launch();
assert.ok(rows.has(freshKey));
assert.equal(warning().hidden, false, "F-OS3: 30 days from the server-confirmed time shows the warning");

// 4. Discard needs an explicit owner action + confirmation, from the verified online session only.
assert.ok(el("discard-stale"), "#discard-stale exists");
confirmAnswer = false;
await el("discard-stale").emit("click");
assert.ok(confirmCalls >= 1, "discard asks for confirmation");
assert.ok(rows.has(freshKey), "declined confirmation keeps the plod");
online = false;
confirmAnswer = true;
await el("discard-stale").emit("click");
await tick();
assert.ok(rows.has(freshKey), "F-OS3 (4): no discard without a verified online session");
online = true;
await launch();
confirmAnswer = true;
await el("discard-stale").emit("click");
await until(() => !rows.has(freshKey), "owner discards after confirming in a verified session");
serverNow = () => realNow();
postHook = null;

// 5. Another user never sees, lists or discards A's kept rows.
const keptKey = await sealedReport(vaultA, "kept", "kept-hole", Date.now() - 40 * DAY);
await sealOfflineData();                 // A signs out: kept rows stay sealed
assert.ok(rows.has(keptKey), "sign-out keeps unsent plods sealed");
actor = "B";
await launch();
await prepare();
assert.doesNotMatch(queueText() + " " + (warning()?.textContent ?? ""), /kept-hole|40 days/i, "B sees nothing of A's kept rows");
assert.equal(warning().hidden, true, "no stale warning for B about A's rows");
confirmAnswer = true;
await el("discard-stale").emit("click");
await tick();
assert.ok(rows.has(keptKey), "B can never discard A's rows");
actor = "A";

// 6. Sentinel (1): an old PLAINTEXT row whose owner key is available is re-sealed and kept, never deleted.
await launch();
await prepare();
const plainA = "report:A:plain";
rows.set(plainA, { id: "plain", status: "waiting", ownerId: "A", companyId: null, savedAt: new Date(Date.now() - 31 * DAY).toISOString(),
  storedAt: Date.now() - 31 * DAY, projectName: "Field project", payload: { offlineOwnerId: "A", projectId: "p", holeNumber: "plain-hole", shift: "DAY" } });
await launch();
assert.ok(rows.has(plainA), "old plaintext row with an available key is kept");
assert.ok(rows.get(plainA).ciphertext, "and re-sealed under the owner's key");

// 7. Sentinel (1): a plaintext row with NO key may expire after 30 days, but only with a visible notice.
const legacyKey = "report:absent:legacy";
rows.set(legacyKey, { id: "legacy", status: "waiting", ownerId: "absent", savedAt: new Date(Date.now() - 31 * DAY).toISOString(),
  storedAt: Date.now() - 31 * DAY, payload: { offlineOwnerId: "absent", holeNumber: "legacy" } });
await launch();
if (!rows.has(legacyKey)) {
  assert.ok(el("expiry-notice"), "#expiry-notice exists in offline-drilling.html");
  assert.equal(el("expiry-notice").hidden, false, "an expiry of unrecoverable plaintext work is visible, not console-only");
  assert.match(el("expiry-notice").textContent, /removed/i);
  assert.doesNotMatch(el("expiry-notice").textContent, /legacy|absent/, "notice names no owner or content");
}

// 7b. Codex R1: first launch after an update (no server anchor yet) with the phone clock 31 days ahead must not expire a fresh keyless plaintext row.
const freshLegacy = "report:absent2:fresh";
rows.set(freshLegacy, { id: "fresh-legacy", status: "waiting", ownerId: "absent2", savedAt: new Date().toISOString(),
  storedAt: Date.now(), payload: { offlineOwnerId: "absent2", holeNumber: "fresh-legacy" } });
rows.delete("anchor");
online = false;
Date.now = () => realNow() + 31 * DAY;
try { await launch(); } finally { Date.now = realNow; online = true; }
assert.ok(rows.has(freshLegacy), "Codex R1: no anchor + phone clock ahead never expires a fresh keyless row");
rows.delete(freshLegacy);

// 8. Sentinel (4, P4): hint missing but setup:* present -> start() seals (setup wiped), unsent work kept.
const pendingBefore = workKeys("report").filter((k) => rows.get(k).status !== "sent").length;
assert.ok(rows.has("setup:A"));
hints.clear();
await launch();
assert.ok(!workKeys("setup").length, "P4: setup:* is sealed away when the owner hint is missing");
assert.equal(workKeys("report").filter((k) => rows.get(k).status !== "sent").length, pendingBefore, "unsent work kept");

// 9. Regressions Sentinel says already hold: caps refuse with a visible message and never evict.
actor = "A";
await launch();
await prepare();
online = false;
quotaFull = true;
const countBefore = rows.size;
const pendingKeysBefore = [...rows.keys()].filter((k) => /^(report|draft|safety-pending):/.test(k) && rows.get(k).status !== "sent");
await recordPlod("cap-hole");
quotaFull = false;
assert.match(el("save-status").textContent, /storage is full/i, "cap: visible message");
assert.ok(rows.size >= countBefore, "cap: nothing evicted");
assert.ok(pendingKeysBefore.every((k) => rows.has(k)), "cap: no unsent row evicted");
assert.ok(rows.has(keptKey) || posts.some((p) => p.payload.holeNumber === "kept-hole"), "the 40-day row was kept until it synced");


// 10. D-107: an expired session WITH signal locks until the owner signs in online (current behaviour, regression).
actor = "A";
online = true;
await launch();
await prepare();
online = false;
await recordPlod("d107-hole");
const d107Pending = reportKeys("A").filter((k) => rows.get(k).status !== "sent").length;
online = true;
actor = null;                               // the server says: no session (expired)
await launch();
assert.equal(el("capture").hidden, true, "D-107: expired session with signal locks capture");
assert.ok(!workKeys("setup").length, "D-107: setup sealed away");
assert.equal(reportKeys("A").filter((k) => rows.get(k).status !== "sent").length, d107Pending, "D-107: unsent work kept sealed");
assert.doesNotMatch(queueText(), /d107-hole|from another user/i, "D-107: generic notice only");
await recordPlod("d107-intruder");
assert.equal(reportKeys("A").filter((k) => rows.get(k).status !== "sent").length, d107Pending, "D-107: no capture until sign-in");
actor = "A";
await launch();
await prepare();
await until(() => reportKeys("A").every((k) => rows.get(k).status !== "waiting"), "D-107: after signing in online the work sends");

// 11. Scout minor: Lock is not hidden inside the collapsed Field setup.
const setupBlock = html.slice(html.indexOf('<details id="setup-options"'), html.indexOf("</details>", html.indexOf('<details id="setup-options"')));
assert.ok(!setupBlock.includes('id="lock"'), "Lock button sits outside the collapsible Field setup");
assert.ok(html.includes('id="lock"'));

// Sentinel H1: a seal forgets the in-memory server time so it cannot write the wiped anchor back.
noteServerTime(Date.now());
assert.ok(serverTimeSeen() !== null);
await sealOfflineData();
assert.equal(serverTimeSeen(), null, "H1: seal clears the in-memory server time");

// Sentinel H3: Discard re-checks the owner session AFTER confirm()
const discardCases = [
  { name: "session ends", actorAfterConfirm: null, onlineAfterConfirm: true, kept: true },
  { name: "B signs in", actorAfterConfirm: "B", onlineAfterConfirm: true, kept: true },
  { name: "network drops", actorAfterConfirm: "A", onlineAfterConfirm: false, kept: true },
  { name: "session unchanged", actorAfterConfirm: "A", onlineAfterConfirm: true, kept: false }
];
const { confirm: originalConfirm } = globalThis;
const originalActor = actor, originalOnline = online, originalConfirmAnswer = confirmAnswer;
const originalServerNow = serverNow, originalPostHook = postHook;
for (const [index, { name, actorAfterConfirm, onlineAfterConfirm, kept }] of discardCases.entries()) {
  const label = "H3 (" + name + ")";
  const id = "h3-" + index;
  let key;
  try {
    actor = "A";
    online = true;
    const storedAt = realNow();
    serverNow = () => storedAt + 31 * DAY;
    postHook = () => Response.json({ message: "sync unavailable" }, { status: 500 });
    await launch();
    await prepare();
    key = await sealedReport(await openOwnerVault("A"), id, id, storedAt);
    await launch();
    await until(() => !el("sync").disabled, label + ": initial sync finished");
    assert.equal(el("discard-stale").hidden, false, label + ": Discard offered to the verified owner");

    let checksAtConfirm;
    confirmAnswer = true;
    globalThis.confirm = () => {
      checksAtConfirm = sessionChecks;
      actor = actorAfterConfirm;
      online = onlineAfterConfirm;
      return originalConfirm();
    };
    await el("discard-stale").emit("click");
    assert.notEqual(checksAtConfirm, undefined, label + ": confirmation was shown");
    if (onlineAfterConfirm) {
      assert.ok(sessionChecks > checksAtConfirm, label + ": session checked after confirmation");
    }
    assert.equal(rows.has(key), kept, label + (kept ? ": stale report kept" : ": stale report discarded"));
  } finally {
    actor = originalActor;
    online = originalOnline;
    confirmAnswer = originalConfirmAnswer;
    globalThis.confirm = originalConfirm;
    serverNow = originalServerNow;
    postHook = originalPostHook;
    if (key) rows.delete(key);
  }
}

// H1 gap: keyless-row key lookup during a seal re-records server time; next drawQueue writes the wiped anchor back.
const h1Failures = [];
for (const [variant, advance] of [["same server time", 0], ["advanced server time", 60_000]]) {
  const label = `H1 gap (${variant})`;
  actor = `h1-${advance}`;
  online = true;
  const learnedTime = Math.floor(realNow() / 1000) * 1000;
  serverNow = () => learnedTime;
  rows.delete("anchor");
  await launch();
  await prepare();
  assert.equal(serverTimeSeen(), learnedTime, `${label}: server time learned before Lock`);
  assert.equal(rows.get("anchor")?.serverTime, learnedTime, `${label}: anchor persisted before Lock`);

  // Insert the plaintext report after preparation so the Lock seal handles it.
  const key = `report:${actor}:legacy`;
  rows.set(key, { id: "legacy", status: "waiting", ownerId: actor, savedAt: new Date(learnedTime).toISOString(),
    storedAt: learnedTime, payload: { offlineOwnerId: actor, holeNumber: "legacy" } });
  assert.ok(stores.get(DB_NAME + "-keys").delete(actor), `${label}: removed the report owner's local key`);
  serverNow = () => learnedTime + advance;
  const checksBeforeLock = sessionChecks;
  await el("lock").emit("click");

  // Collect each assertion so both Date header variants run even if the seal regresses.
  for (const [actual, expected, message] of [
    [sessionChecks - checksBeforeLock, 1, "keyless-row lookup called the session endpoint during Lock"],
    [Boolean(rows.get(key)?.ciphertext), true, "Lock sealed the formerly keyless plaintext report"],
    [serverTimeSeen(), null, "in-memory server time is null after Lock and drawQueue"],
    [rows.has("anchor"), false, "persisted anchor is absent after Lock and drawQueue"]
  ]) {
    try { assert.equal(actual, expected, `${label}: ${message}`); }
    catch (error) { h1Failures.push(error); }
  }
  rows.delete(key);
}

// D-107 Discard: a 401 at the post-confirm session re-check keeps the row AND seals and locks.
const d107DiscardFailures = [];
const discardFetch = globalThis.fetch;
const discardHooks = { actor, online, serverNow, postHook, confirm: globalThis.confirm };
for (const [outcome, kept, locked] of [[401, true, true], [200, false, false], ["unreachable", true, false]]) {
  const label = `D-107 Discard (${outcome === 200 ? "session unchanged" : outcome})`;
  const id = `d107-discard-${outcome}`;
  let key;
  try {
    actor = "A";
    online = true;
    const storedAt = realNow();
    serverNow = () => storedAt + 31 * DAY;
    postHook = () => Response.json({ message: "sync unavailable" }, { status: 500 });
    let confirmed = false, firstSessionResult;
    // The vault captures fetch when opened, so install the mock before launch.
    globalThis.fetch = async (url, init) => {
      if (!confirmed || url !== "/api/auth/session") return discardFetch(url, init);
      if (outcome === "unreachable") {
        firstSessionResult ??= "unreachable";
        throw new TypeError("session endpoint unreachable");
      }
      // A second 401 in the queue refresh could independently lock the vault.
      const response = outcome === 401 && firstSessionResult === undefined
        ? Response.json({ user: null }, { status: 401 })
        : await discardFetch(url, init);
      firstSessionResult ??= response.status;
      return response;
    };
    await launch();
    await prepare();
    key = await sealedReport(await openOwnerVault("A"), id, id, storedAt);
    await launch();
    await until(() => !el("sync").disabled, `${label}: initial sync finished`);
    assert.equal(el("discard-stale").hidden, false, `${label}: Discard offered to Owner A`);

    globalThis.confirm = () => {
      confirmed = true;
      return true;
    };
    await el("discard-stale").emit("click");

    const report = rows.get(key);
    const checks = [
      [firstSessionResult, outcome, "first session check after confirmation received the simulated outcome"],
      [rows.has(key), kept, kept ? "stale report kept" : "stale report discarded"],
      [workKeys("setup").length === 0, locked, locked ? "setup:* wiped" : "field setup retained"],
      [hints.get(OWNER_KEY), locked ? undefined : "A", locked ? "active owner hint cleared" : "Owner A remains active"],
      [el("capture").hidden, locked, locked ? "capture hidden on lock screen" : "capture remains available"],
      [el("lock").hidden, locked, locked ? "Lock control hidden after vault closes" : "Lock control remains available"]
    ];
    if (kept) checks.push(
      [report?.status, "waiting", "retained report still unsent"],
      [report?.ciphertext?.byteLength > 0, true, "retained report still ciphertext"]
    );
    if (locked) checks.push(
      [/unsent reports are saved on this phone/i.test(queueText()), true, "generic locked queue notice shown"],
      [el("queue").children.length, 0, "locked queue hides report details"]
    );
    // Report every outcome even when the expected lock is missing.
    for (const [actual, expected, message] of checks) {
      try { assert.equal(actual, expected, `${label}: ${message}`); }
      catch (error) { d107DiscardFailures.push(error); }
    }
  } finally {
    ({ actor, online, serverNow, postHook } = discardHooks);
    globalThis.confirm = discardHooks.confirm;
    globalThis.fetch = discardFetch;
    if (key) rows.delete(key);
  }
}
if (d107DiscardFailures.length) {
  throw new AggregateError([...h1Failures, ...d107DiscardFailures], "Offline retention regression assertions failed");
}
if (h1Failures.length) throw new AggregateError(h1Failures, "H1 gap regression assertions failed");

console.log("Offline retention (F-OS3) passed: no silent delete, server-anchored 30-day warning, confirmed owner-only discard, B isolation, legacy expiry, re-seal, P4, caps, D-107, Lock placement, H3 post-confirm session re-check.");
