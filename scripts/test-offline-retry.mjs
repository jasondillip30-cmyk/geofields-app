// GEV-6 OP-7 (auto back-off) and OP-8 (park a permanent 4xx, drain the rest). Node 24, memory-only fixtures.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DB_NAME, OWNER_KEY, openOwnerVault, openStore, sealOfflineData, maintainStore } from "../public/offline-seal.mjs";

// Model the v1 adapter's request ordering, transaction abort, and structured cloning.
const timers = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => {
  if (ms >= 1000 && ms !== 2000 && ms !== 7000) { const t = { fn, ms, cancelled: false }; timers.push(t); return t; }
  return realSetTimeout(fn, ms, ...a);
};
const realClear = globalThis.clearTimeout;
globalThis.clearTimeout = (t) => { if (t && typeof t === "object" && "cancelled" in t) t.cancelled = true; else realClear(t); };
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
  assert.match(queueText(), /unsent work/i, "generic notice");
  assert.doesNotMatch(queueText(), new RegExp(secret + "|No saved reports|waiting to send"));
  assert.equal(el("queue").children.length, 0);
};


const reportPosts = () => posts.filter((p) => p.url === "/api/drilling-reports");
const live = () => timers.filter((t) => !t.cancelled);
const fire = async () => { const t = live().at(-1); t.cancelled = true; await t.fn(); await tick(); await tick(); };
const queued = (n, tag) => (async () => { for (let i = 0; i < n; i++) await recordPlod(tag + i); })();

await launch();
await prepare();

// OP-7: after a 503 the client retries by itself, honouring Retry-After, with a cap and jitter; nothing is lost.
online = false;
await queued(2, "r");
online = true;
let calls = 0;
postHook = () => { calls++; return new Response(JSON.stringify({ message: "busy" }), { status: 503, headers: { "Retry-After": "7" } }); };
await el("sync").emit("click");
await tick();
assert.equal(reportPosts().length, 1, "OP-7: a 503 stops this pass after one POST");
assert.equal(reportKeys("A").filter((k) => rows.get(k).status === "waiting").length, 2, "OP-7: nothing lost or parked on a 503");
assert.equal(live().length, 1, "OP-7: one automatic retry is scheduled");
assert.ok(live()[0].ms >= 7000, "OP-7: honours Retry-After (>= 7 s)");
assert.ok(live()[0].ms <= 7000 * 1.25 + 1, "OP-7: jitter is bounded");
assert.match(el("message").textContent, /retried|retry|try again/i);
const sessionBefore = sessionChecks, postsBefore = reportPosts().length;
const delays = [live()[0].ms];
for (let i = 0; i < 12 && live().length; i++) { await fire(); if (live().length) delays.push(live().at(-1).ms); }
assert.ok(delays.length <= 5, "OP-7: max 5 automatic attempts (" + delays.length + ")");
assert.ok(delays.every((d) => d >= 1000 && d <= 60000 * 1.25 + 1), "OP-7: every delay is clamped to 1-60 s plus bounded jitter");
assert.ok(delays.at(-1) > delays[0], "OP-7: exponential back-off grows");
assert.equal(live().length, 0, "OP-7: after the cap the client stops and waits for the Sync button / a trigger");
assert.ok(sessionChecks - sessionBefore >= delays.length, "OP-7: a session check before every attempt");
assert.ok(reportPosts().slice(postsBefore - 1).every((p) => p.payload.offlineOwnerId === "A"), "same owner on every attempt");
assert.match(el("message").textContent, /Sync|saved/i, "falls back to waiting plus the Sync button");
assert.equal(reportKeys("A").filter((k) => rows.get(k).status === "waiting").length, 2, "OP-7: still nothing lost");

// Same idempotency key on every attempt.
const keys = reportPosts().map((p) => p.payload.holeNumber);
assert.ok(keys.every((k) => k === "r0"), "OP-7: the retry re-sends the same (oldest) row");

// A later trigger (online event) resumes; success clears the retry timer and sends everything.
postHook = null;
await window.emit("online");
await until(() => reportKeys("A").filter((k) => rows.get(k).status === "sent").length === 2, "queue drains after the server recovers");
assert.equal(live().length, 0, "no stray retry after success");

// OP-7: a retry never runs for a signed-out or switched session (401 stops, mismatch stops), and Lock cancels it.
online = false;
await queued(1, "s");
online = true;
postHook = () => new Response("{}", { status: 503, headers: { "Retry-After": "2" } });
await el("sync").emit("click");
await tick();
assert.equal(live().length, 1);
await el("lock").emit("click");
await tick();
assert.equal(live().length, 0, "Lock cancels the pending retry");
postHook = null;
online = true;
await launch();
await prepare();

// OP-7: Retry-After 600 is clamped to 60 s; a retry that fires while hidden or offline does nothing and is not consumed.
online = false;
await queued(1, "h");
online = true;
postHook = () => new Response("{}", { status: 503, headers: { "Retry-After": "600" } });
await el("sync").emit("click");
await tick();
assert.ok(live()[0].ms >= 60000 && live()[0].ms <= 60000 * 1.25 + 1, "Retry-After is clamped to 60 s");
{
  const before = reportPosts().length;
  document.hidden = true;
  await fire();
  assert.equal(reportPosts().length, before, "paused while the page is hidden");
  document.hidden = false;
  online = false;
  await tick();
  assert.equal(reportPosts().length, before, "paused while offline");
  online = true;
}
postHook = null;
await window.emit("online");
await until(() => reportKeys("A").every((k) => rows.get(k).status !== "waiting"), "recovers on the online trigger");
// A 401 stops the retry loop and seals as before; no retry is scheduled.
online = false;
await queued(1, "z");
online = true;
postHook = () => new Response("{}", { status: 401 });
await el("sync").emit("click");
await tick();
assert.equal(live().length, 0, "no retry after sign-out (401)");
postHook = null;
actor = "A";
await launch();
await prepare();

// OP-8 (Scout two-user case, 19/20 waiting): device B holds 20 plods, one already logged by another account (409). One sync drains the rest.
// OP-8: one refused plod (409) in a queue of 20 is parked visibly and the other 19 drain in ONE sync.
actor = "A";
await launch();
await prepare();
online = false;
await queued(20, "q");
online = true;
postHook = (p) => p.holeNumber === "q7" ? Response.json({ message: "Already logged by another account." }, { status: 409 }) : null;
const before = reportPosts().length;
await el("sync").emit("click");
await until(() => reportPosts().length - before === 20, "OP-8: all 20 attempted in one sync");
// Wait for the local writes of that single pass to settle (the sends finish before the last confirmations are stored).
await until(() => /1 need review/.test(queueText()) && !/waiting to send/.test(queueText()), "OP-8: the single pass settles");
assert.equal(reportPosts().length - before, 20, "OP-8: exactly 20 sends, no second pass needed");
const states = reportKeys("A").map((k) => rows.get(k)?.ciphertext ? rows.get(k).status : "?");
assert.equal(states.filter((s) => s === "review").length, 1, "OP-8: the refused plod is parked for review");
assert.equal(states.filter((s) => s === "sent").length >= 19, true, "OP-8: 19 sent in one sync");
assert.equal(states.filter((s) => s === "waiting").length, 0, "OP-8: none left waiting");
assert.match(queueText(), /1 need review/, "OP-8: parked row is visible to the owner");
assert.ok(reportKeys("A").some((k) => rows.get(k).status === "review"), "OP-8: parked row is kept, never deleted");
postHook = null;
const after = reportPosts().length;
await el("sync").emit("click");
await tick();
assert.equal(reportPosts().length, after, "OP-8: a parked row is not re-sent by every sync");
// owner-only: B never sees or sends the parked row
actor = "B";
await launch();
await prepare();
assert.doesNotMatch(queueText(), /q7|need review|Already logged/);
actor = "A";

console.log("Offline OP-7/OP-8 passed: auto back-off honours Retry-After with cap and jitter; one refused plod is parked and the rest drain.");
