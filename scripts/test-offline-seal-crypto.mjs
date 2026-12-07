// Run with Node 24. The browser fixtures use memory only. All HTTP responses are synthetic.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DB_NAME, OWNER_KEY, MAX_AGE, MAX_BYTES, MAX_ROWS, checkCapacity, maintainStore,
  openOwnerVault, openStore, reportForSync, sealOfflineData, suggestedShiftStart
} from "../public/offline-seal.mjs";

for (const [clock, date, shift] of [
  ["03:00", "2026-11-12", "DAY"], ["02:59", "2026-11-11", "NIGHT"],
  ["14:59", "2026-11-12", "DAY"], ["15:00", "2026-11-12", "NIGHT"], ["22:00", "2026-11-12", "NIGHT"]
]) assert.deepEqual(suggestedShiftStart(new Date("2026-11-12T" + clock + "Z")), { date, shift });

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
let actor = "A", online = true, posts = [], forceReview = false, switchAfterIncident = false;
const kit = { projects: [{ id: "p", name: "Field project", extraItems: [], billingVersion: "example-version", rigs: [{ id: "r", name: "Rig" }] }] };
globalThis.fetch = async (url, init) => {
  if (!online) throw new TypeError("offline");
  if (url === "/api/auth/session") return Response.json({ user: actor && { id: actor } });
  if (url === "/api/offline-drilling") return Response.json({ ownerId: actor, ...kit });
  assert.ok(["/api/drilling-reports", "/api/safety-incidents"].includes(url));
  const payload = JSON.parse(init.body);
  assert.equal(payload.offlineOwnerId, actor);
  posts.push({ url, payload });
  if (url.endsWith("safety-incidents") && switchAfterIncident) actor = "B";
  return forceReview ? Response.json({ message: "Review depths" }, { status: 422 }) : Response.json({ reportId: "sent" });
};
const db = await openStore();
const rows = stores.get(DB_NAME);
assert.equal(await openOwnerVault("B"), null);
assert.equal(stores.has(DB_NAME + "-keys"), false);
const a = await openOwnerVault("A");
const keyA = stores.get(DB_NAME + "-keys").get("A");
assert.deepEqual([keyA.algorithm.name, keyA.extractable], ["AES-GCM", false]);
await assert.rejects(crypto.subtle.exportKey("raw", keyA));
const forbidden = { amount: 123, unitRate: 456, billingVersion: "example-version", token: "test", cookie: "test" };
const payload = { date: "2026-11-12", shift: null, projectId: "p", holeNumber: "A-private", offlineOwnerId: "A",
  offlineBillingVersion: kit.projects[0].billingVersion, manualQuantities: { METERS: 12 } };
const sample = { id: "plod", status: "waiting", ownerId: "A", payload: { ...payload, ...forbidden }, ...forbidden };
for (const [key, input, visibleKeys, clearKeys] of [
  ["report:A:plod", sample, ["iv", "ciphertext", "status", "storedAt"], ["id", "ownerId", "payload", "status", "termsCheck"]],
  ["report:A:review", { ...sample, status: "review" }, ["iv", "ciphertext", "status", "storedAt"], ["id", "ownerId", "payload", "status", "termsCheck"]],
  ["draft:A", { id: "d", revision: 1, fields: { ...forbidden, comments: "note" }, shiftEntries: [{ activity: "delay", start: 1, end: 2, ...forbidden }], ...forbidden },
    ["iv", "ciphertext", "id", "revision", "storedAt"], ["id", "revision", "fields", "shiftEntries"]],
  ["safety-pending:A:k", { submissionKey: "k", offlineOwnerId: "A", description: "near miss", ...forbidden },
    ["iv", "ciphertext", "storedAt"], ["submissionKey", "offlineOwnerId", "description"]]
]) {
  const sealed = await a.encrypt(key, input);
  assert.deepEqual(Object.keys(sealed).sort(), visibleKeys.sort());
  assert.equal(sealed.iv.byteLength, 12);
  assert.ok(sealed.ciphertext.byteLength > 16);
  assert.notDeepEqual((await a.encrypt(key, input)).iv, sealed.iv);
  const secured = new Map([[key, sealed]]);
  const plain = (await a.read(secured)).rows.get(key);
  assert.deepEqual(Object.keys(plain).sort(), clearKeys.sort());
  assert.doesNotMatch(JSON.stringify(plain), /amount|rate|billingVersion|example-version|token|cookie/i);
  if (key.startsWith("report:")) {
    assert.equal(JSON.stringify((await reportForSync(plain, kit)).payload), JSON.stringify(payload), "exact original wire payload, including null shift");
    assert.equal((await reportForSync(plain, { projects: [{ id: "p", billingVersion: "changed" }] })).payload.offlineBillingVersion, undefined);
  }
  actor = "B";
  assert.equal((await a.read(secured)).rows, undefined);
  const b = await openOwnerVault("B");
  assert.equal((await b.read(secured)).rows.size, 0);
  await assert.rejects(b.encrypt(key, input), /owner/);
  await assert.rejects(b.read([[key.replace(":A", ":B"), sealed]]));
  actor = "A";
  const damaged = structuredClone(sealed);
  new Uint8Array(damaged.ciphertext)[0] ^= 1;
  await assert.rejects(a.read([[key, damaged]]));
}
const tiny = { status: "waiting", storedAt: Date.now(), iv: new Uint8Array(12), ciphertext: new ArrayBuffer(32) };
const full = new Map(Array.from({ length: MAX_ROWS }, (_, i) => ["report:A:" + i, tiny]));
assert.doesNotThrow(() => checkCapacity(full, "report:A:0", tiny));
assert.throws(() => checkCapacity(full, "report:A:new", tiny), { name: "QuotaExceededError" });
assert.throws(() => checkCapacity([], "draft:A", { ...tiny, ciphertext: new ArrayBuffer(MAX_BYTES) }), { name: "QuotaExceededError" });
const now = Date.now();
rows.set("draft:A", { ...tiny, storedAt: now - MAX_AGE + 1 });
rows.set("safety-pending:A:old", { ...tiny, storedAt: now - MAX_AGE });
let logs = [];
const info = console.info;
try {
  console.info = (...args) => logs.push(args.join(" "));
  // GEV-6 D-108: sealed unsent work is never deleted on age (was: silent 30-day delete).
  assert.deepEqual(await maintainStore(db, false, now), { wiped: 0, kept: 2 });
} finally { console.info = info; }
assert.deepEqual(logs, []);
assert.ok(rows.has("draft:A"));
assert.ok(rows.has("safety-pending:A:old"), "a sealed 30-day-old incident is kept");
rows.clear();
hints.set(OWNER_KEY, "A");
assert.deepEqual(await sealOfflineData({ indexedDB: { open() { throw Error(); } } }), { error: true, wiped: 0, kept: 0 });
assert.equal(hints.size, 0);
const stalled = sealOfflineData({ indexedDB: { open: () => ({}) } });
assert.deepEqual(await stalled, { error: true, wiped: 0, kept: 0 }, "blocked IDB open releases logout");
actor = "legacy";
rows.set("setup:legacy", { ...kit, ownerId: actor });
rows.set("report:legacy:plod", { ...sample, ownerId: actor, savedAt: new Date().toISOString(),
  payload: { ...sample.payload, offlineOwnerId: actor } });
assert.deepEqual(await sealOfflineData(), { kept: 1, wiped: 1 });
assert.ok(rows.get("report:legacy:plod").ciphertext, "first logout migrates the verified legacy owner");
const legacyVault = await openOwnerVault(actor);
const migrated = (await legacyVault.read(rows)).rows.get("report:legacy:plod");
assert.equal((await reportForSync(migrated, kit)).payload.shift, null);
assert.doesNotMatch(JSON.stringify(migrated), /billingVersion|example-version|unitRate|cookie|token/i);
rows.clear();
const orphan = "report:absent:plod";
rows.set(orphan, { ...sample, ownerId: "absent", payload: { ...sample.payload, offlineOwnerId: "absent" } });
assert.equal((await sealOfflineData()).error, true, "incomplete legacy encryption is reported");
assert.ok(rows.has(orphan), "preserve pre-upgrade work when its owner is absent");
assert.ok(!stores.get(DB_NAME + "-keys").has("absent"), "no user key before the first verified session");
assert.equal((await legacyVault.read(rows)).rows.size, 0);
actor = "absent";
await sealOfflineData();
assert.ok(rows.get(orphan).ciphertext);
rows.clear();
actor = "A";

// Drive the shipping form and its event handlers with just the HTML controls they use.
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
await launch();
await prepare();
assert.equal(persistCalls, 1);
assert.equal(el("storage-warning").hidden, false);
await prepare();
assert.equal(persistCalls, 1);
await el("open-report").emit("click");
assert.ok(["DAY", "NIGHT"].includes(field("shift").value));
online = false;
for (const [name, value] of Object.entries({ holeNumber: "A-private-hole", toMeter: "3", comments: "first draft", shift: "NIGHT" })) field(name).value = value;
await el("report").emit("input");
await until(() => rows.get("draft:A")?.revision === 1, "debounced draft without shift timer");
for (const [source, event] of [[document, "visibilitychange"], [window, "pagehide"]]) {
  const revision = rows.get("draft:A").revision;
  document.hidden = true;
  field("comments").value = event;
  await el("report").emit("input");
  await source.emit(event);
  await until(() => rows.get("draft:A").revision > revision, event + " saved draft");
}
document.hidden = false;
online = true;
await launch();
await el("open-report").emit("click");
assert.equal(field("comments").value, "pagehide");
assert.equal(field("shift").value, "NIGHT");
online = false;
field("shift").value = "";
await el("report").emit("submit");
assert.equal(workKeys("report").length, 0);
field("shift").value = "DAY";
quotaFull = true;
await el("report").emit("submit");
assert.match(el("save-status").textContent, /storage is full/i);
assert.ok(rows.has("draft:A"));
quotaFull = false;
await el("report").emit("submit");
assert.equal(rows.has("draft:A"), false);
assert.equal(workKeys("report").length, 1);
assert.doesNotMatch(queueText(), /No saved reports/);
assert.equal(el("report").hidden, true);
const incident = el("offline-safety-form");
for (const [name, value] of Object.entries({ description: "A-private incident", location: "Hill", occurredAt: "2026-12-06T06:00", immediateResponse: "" })) incident.elements.namedItem(name).value = value;
await incident.emit("submit");
assert.equal(workKeys("safety-pending").length, 1);
await el("prepare").emit("click");
await until(() => /offline/.test(el("message").textContent), "accurate offline setup message");

// External logout without tapping Lock, then B tries the already open offline page.
await sealOfflineData();
actor = "B";
await el("open-report").emit("click");
await el("report").emit("submit");
assert.equal(el("report").hidden, true);
assert.equal(workKeys("report").length, 1);
await launch();
assert.equal(el("capture").hidden, true);
assert.match(queueText(), /unsent work from another user|unsent reports are saved on this phone/i);
online = true;
await prepare();
assert.equal(posts.length, 0);
assert.match(queueText(), /unsent work from another user/i);
assert.doesNotMatch(queueText(), /A-private|waiting to send|need review|No saved reports/);
assert.ok(!el("queue").children.length);
assert.equal(el("offline-safety-send").hidden, true);
await el("lock").emit("click");
assert.ok(!rows.has("setup:B"));
assert.match(queueText(), /unsent work from another user|unsent reports are saved on this phone/i);

// Cleared hint, cold start, and explicit Lock all preserve the generic queue.
hints.clear();
await launch();
assert.doesNotMatch(queueText(), /No saved reports|A-private/);
assert.match(queueText(), /unsent work|unsent reports are saved on this phone/i);
actor = "A";
forceReview = true;
await prepare();
await until(() => rows.get(workKeys("report")[0]).status === "review", "A's report reached review");
assert.equal(posts[0].payload.offlineBillingVersion, "example-version");
assert.equal(posts[0].payload.shift, "DAY");
assert.match(queueText(), /A-private-hole/);
actor = "B";
await el("offline-safety-send").emit("click");
assert.equal(workKeys("safety-pending").length, 1);
assert.equal(posts.length, 1);
assert.equal(el("capture").hidden, true);
// A verified B can record B's own plod while A's review and incident remain opaque.
await prepare();
await el("open-report").emit("click");
online = false;
field("holeNumber").value = "B-hole";
field("toMeter").value = "2";
await el("report").emit("submit");
const bReport = workKeys("report").find((k) => k.startsWith("report:B:"));
assert.ok(bReport);
online = true;
forceReview = false;
await el("sync").emit("click");
await until(() => rows.get(bReport)?.status === "sent", "B sends only B's own plod");
assert.equal(posts.at(-1).payload.offlineOwnerId, "B");
assert.equal(posts.at(-1).payload.holeNumber, "B-hole");
assert.match(queueText(), /unsent work from another user/i);
assert.doesNotMatch(queueText(), /A-private/);

// prepare() and a cold start can each encounter the wrong owner's hint.
actor = "A";
await prepare();
assert.ok(!rows.has("setup:B"));
assert.ok(!rows.has(bReport), "a switch wipes B's sent confirmation");
assert.ok(rows.has("setup:A"));
const edit = el("queue").children.flatMap((entry) => entry.children).find((child) => child.textContent === "Correct report");
await edit.emit("click");
assert.equal(field("holeNumber").value, "A-private-hole");
field("toMeter").value = "5";
online = false;
await el("report").emit("submit");
const correctedKey = workKeys("report")[0];
assert.equal(rows.get(correctedKey).status, "waiting");
online = true;
const corrected = (await a.read([[correctedKey, rows.get(correctedKey)]])).rows.get(correctedKey);
assert.equal(corrected.ownerId, "A");
assert.equal(corrected.companyId, null);
assert.equal(corrected.payload.toMeter, 5);
const secondIncident = { submissionKey: "second", offlineOwnerId: "A", description: "second" };
rows.set("safety-pending:A:second", await a.encrypt("safety-pending:A:second", secondIncident));
const countBefore = posts.length;
switchAfterIncident = true;
await el("offline-safety-send").emit("click");
assert.equal(posts.length, countBefore + 1);
assert.equal(workKeys("safety-pending").length, 1, "A-then-B stops before the second incident");
rows.set("setup:A", { ...kit, ownerId: "A", savedAt: new Date().toISOString() });
hints.set(OWNER_KEY, "A");
await launch();
assert.equal(el("capture").hidden, true);
assert.ok(!rows.has("setup:A"));
assert.equal(hints.size, 0);
assert.match(queueText(), /unsent work from another user|unsent reports are saved on this phone/i);
assert.doesNotMatch(queueText(), /No saved reports|A-private/);

console.log("Offline seal passed: AES-GCM, owner isolation, legacy wire payload, retention, shift defaults, persistence, autosave, quota, and locked queue.");
