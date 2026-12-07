// F5 (Jason, Dec 7 12:20 AM CST): keep the signed-in person working offline after a restart; lock only on
// explicit sign-out or Lock (or a confirmed online session mismatch). Node 24, memory-only fixtures, synthetic HTTP.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DB_NAME, OWNER_KEY, openOwnerVault, openStore, sealOfflineData, maintainStore } from "../public/offline-seal.mjs";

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
let actor = "A", online = true, posts = [], sessionChecks = 0;
const kit = { projects: [{ id: "p", name: "Field project", extraItems: [], billingVersion: "example-version", rigs: [{ id: "r", name: "Rig" }] }] };
globalThis.fetch = async (url, init) => {
  if (!online) throw new TypeError("offline");
  if (url === "/api/auth/session") { sessionChecks++; return Response.json({ user: actor && { id: actor } }); }
  if (url === "/api/offline-drilling") return Response.json({ ownerId: actor, ...kit });
  assert.ok(["/api/drilling-reports", "/api/safety-incidents"].includes(url));
  const payload = JSON.parse(init.body);
  posts.push({ url, payload, actor });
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

// 1. A prepares online, queues a plod and an incident offline, leaves a running shift draft.
await launch();
await prepare();
online = false;
await recordPlod("A-hole-1");
await recordIncident("A incident 1");
assert.equal(reportKeys("A").length, 1);
assert.equal(safetyKeys("A").length, 1);
const vaultA = await (async () => { online = true; const v = await openOwnerVault("A"); online = false; return v; })();
const draftFields = { projectId: "p", rigId: "r", date: "2026-12-06", shift: "NIGHT", holeNumber: "A-hole-2" };
rows.set("draft:A", await vaultA.encrypt("draft:A", { id: "running", revision: 0, fields: draftFields,
  shiftEntries: [{ activity: "drilling", start: Date.now() - 60000, end: null }] }));

// 2. Cold open (app killed, phone restarted) with NO signal: A keeps working.
await launch();
assert.equal(el("capture").hidden, false, "F5: capture available offline for the still-signed-in owner");
assert.match(queueText(), /A-hole-1/, "F5: A sees A's queue offline");
assert.doesNotMatch(queueText(), /No saved reports|Sign in online to view/);
assert.equal(el("open-report").textContent, "Resume running shift", "F5: running shift resumes offline");
assert.equal(el("offline-safety-form").hidden ?? false, false);
await el("open-report").emit("click");
assert.equal(field("holeNumber").value, "A-hole-2", "running-shift draft restored offline");
// A finished, applied timeline (the existing guard blocks submitting a running shift), then a second offline cold open.
rows.set("draft:A", await vaultA.encrypt("draft:A", { id: "finished", revision: 0, fields: draftFields, shiftApplied: true,
  shiftEntries: [{ activity: "drilling", start: Date.now() - 120000, end: Date.now() - 60000 }] }));
await launch();
assert.equal(el("open-report").textContent, "Resume draft");
await el("open-report").emit("click");
assert.equal(field("holeNumber").value, "A-hole-2", "draft restored offline");
field("toMeter").value = "6";
await el("report").emit("submit");
await tick();
assert.equal(reportKeys("A").length, 2, "F5: a plod recorded after an offline cold open is queued");
await recordIncident("A incident 2");
assert.equal(safetyKeys("A").length, 2, "F5: an incident recorded after an offline cold open is queued");
assert.ok(hints.get(OWNER_KEY) === "A" && rows.has("setup:A"), "no seal on an offline cold open");
assert.equal(posts.length, 0);

// 3. Signal returns: each send is preceded by a fresh session check; nothing lost.
online = true;
const checksBefore = sessionChecks;
await el("sync").emit("click");
await until(() => posts.filter((p) => p.url === "/api/drilling-reports").length === 2, "A's two plods sent");
assert.ok(sessionChecks - checksBefore >= 2, "fresh session check per send");
assert.ok(posts.every((p) => p.payload.offlineOwnerId === p.actor), "no row is sent under another session");

// 4. A mismatch on send never sends A's rows.
online = false;
await launch();
await recordPlod("A-hole-3");
assert.equal(reportKeys("A").filter((k) => rows.get(k).status === "waiting").length, 1);
online = true;
actor = "B";
const postsBefore = posts.length;
await el("sync").emit("click");
await tick(); await tick();
assert.equal(posts.length, postsBefore, "B's session never sends A's rows");
assert.doesNotMatch(queueText(), /A-hole/);
assert.equal(el("capture").hidden, true);

// 5. After an explicit sign-out (logout seals), an offline cold open shows only the generic notice and no write into A's queue.
actor = "A";
await launch();
await prepare();
await sealOfflineData();            // what logout runs
online = false;
await launch();
genericOnly("A-hole");
const aReports = reportKeys("A").length, aSafety = safetyKeys("A").length;
await recordPlod("intruder-hole");
await recordIncident("intruder incident");
assert.equal(reportKeys("A").length, aReports, "no write into A's queue after sign-out");
assert.equal(safetyKeys("A").length, aSafety, "no incident into A's queue after sign-out");
assert.equal(workKeys("report").length + workKeys("safety-pending").length, aReports + aSafety, "nothing filed as anyone offline after sign-out");

// 6. Same after an explicit Lock.
online = true;
await launch();
await prepare();
await el("lock").emit("click");
await tick();
online = false;
await launch();
genericOnly("A-hole");
await recordPlod("intruder-hole-2");
assert.equal(reportKeys("A").length, aReports);

// 7. B signs in online on the same phone and never gets A's rows.
online = true;
actor = "B";
const bPostsBefore = posts.length;
await launch();
await prepare();
assert.doesNotMatch(queueText(), /A-hole|A incident/);
assert.match(queueText(), /unsent work from another user/i);
await el("sync").emit("click");
await tick(); await tick();
assert.equal(posts.slice(bPostsBefore).filter((p) => p.payload.offlineOwnerId === "A").length, 0, "B never sends A's rows");
assert.equal(reportKeys("A").length, aReports, "A's rows are kept sealed, not lost");

// 8. Sentinel R1: the plaintext fallback (owner key not available) carries no termsCheck.
rows.set("report:absent:old", { id: "old", status: "waiting", ownerId: "absent", savedAt: new Date().toISOString(),
  payload: { offlineOwnerId: "absent", projectId: "p", holeNumber: "x", offlineBillingVersion: "example-version" } });
await sealOfflineData();
assert.ok(rows.has("report:absent:old"));
assert.equal(rows.get("report:absent:old").ciphertext, undefined);
assert.equal(rows.get("report:absent:old").termsCheck, undefined, "R1: no termsCheck in plaintext fallback");
assert.doesNotMatch(JSON.stringify(rows.get("report:absent:old")), /example-version/);

console.log("Offline cold open (F5) passed: offline restart keeps the signed-in owner working; sign-out/Lock lock out; mismatch never sends; R1.");
