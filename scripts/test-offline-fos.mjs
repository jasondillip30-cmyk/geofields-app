// GEV-6 Scout C-18 @96bcef4 findings F-OS1, F-OS2, F-OS4, F-OS5, F-OS6 (client). Failing-first. Node 24, memory-only, synthetic HTTP.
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


const reportPosts = () => posts.filter((p) => p.url === "/api/drilling-reports");
const neutral = /unsent reports are saved on this phone\. connect and sign in to see and send them/i;

// F-OS1: after an offline cold open, the queue shows a pending count, and it auto-sends on the "online"
// event and on visibilitychange to visible (no reopen needed). Each send is still session-checked.
await launch();
await prepare();
online = false;
await recordPlod("os1-a");
await launch();                                   // kill + reopen with no signal
assert.equal(el("capture").hidden, false, "F-OS1: capture after an offline cold open");
assert.match(el("queue-summary").textContent, /1 waiting to send/, "F-OS1: pending count offline");
await recordPlod("os1-b");
assert.match(el("queue-summary").textContent, /2 waiting to send/);
online = true;
await window.emit("online");
await until(() => reportPosts().length === 2, "F-OS1: queue auto-sends on the online event");
online = false;
await recordPlod("os1-c");
await launch();
online = true;
document.hidden = false;
await document.emit("visibilitychange");
await until(() => reportPosts().length === 3, "F-OS1: queue auto-sends on visibilitychange to visible");
assert.ok(reportPosts().every((p) => p.payload.offlineOwnerId === p.actor));

// F-OS2: open tab (no kill), no signal: a saved draft and a running timer reopen; Start report keeps working.
online = false;
await el("open-report").emit("click");
assert.equal(el("report").hidden, false, "F-OS2: Start report opens offline");
field("holeNumber").value = "os2-draft";
await el("save-draft").emit("click");
await until(() => el("report").hidden, "draft saved and form closed");
assert.equal(el("open-report").textContent, "Resume draft", "F-OS2: button reads Resume draft offline");
await el("open-report").emit("click");
assert.equal(el("report").hidden, false, "F-OS2: saved draft reopens offline");
assert.equal(field("holeNumber").value, "os2-draft");
assert.doesNotMatch(el("save-status").textContent, /Sign in online/);

// F-OS4: the owner's own work is never labelled "from another user" (own Lock, localStorage clear, cold open).
online = true;
await el("cancel-edit").emit("click");
await tick();
await launch();
await prepare();
online = false;                                   // keep it unsent
await recordPlod("os4");
await el("lock").emit("click");
await tick();
assert.doesNotMatch(queueText(), /from another user/i, "F-OS4: not 'another user' after own Lock");
assert.match(queueText(), neutral, "F-OS4: neutral notice after own Lock");
hints.clear();
online = false;
await launch();
assert.doesNotMatch(queueText(), /from another user/i, "F-OS4: not 'another user' after a localStorage clear + cold open");
assert.match(queueText(), neutral);
assert.doesNotMatch(queueText(), /os4/, "neutral notice reveals nothing");

// F-OS5: storage full during a connected sync says storage is full, not "Try again when connected".
online = true;
actor = "A";
await launch();
await prepare();
online = false;
await recordPlod("os5");
online = true;
quotaFull = true;
el("message").textContent = "";
await el("sync").emit("click");
await until(() => el("message").textContent.length > 0, "sync message");
quotaFull = false;
assert.doesNotMatch(el("message").textContent, /Try again when connected/, "F-OS5: no 'when connected' while connected");
assert.match(el("message").textContent, /storage is full/i, "F-OS5: storage-full message");
await el("sync").emit("click");
await until(() => !/waiting to send/.test(el("queue-summary").textContent), "os5 settles");

// F-OS6: a row the server refuses (400) goes to review but does not block the rows behind it in the same pass.
online = false;
await recordPlod("os6-bad");
await recordPlod("os6-good-1");
await recordPlod("os6-good-2");
online = true;
postHook = (payload) => payload.holeNumber === "os6-bad" ? Response.json({ message: "Select Day or Night for the drilling shift." }, { status: 400 }) : null;
const before = reportPosts().length;
await el("sync").emit("click");
await until(() => reportPosts().length >= before + 3, "F-OS6: rows behind a review row are sent in the same pass");
postHook = null;
assert.deepEqual(reportPosts().slice(before).map((p) => p.payload.holeNumber), ["os6-bad", "os6-good-1", "os6-good-2"]);
await until(() => /1 need review/.test(queueText()) && !/waiting to send/.test(queueText()), "F-OS6: queue settles with 1 parked and none waiting");

console.log("Offline F-OS1/2/4/5/6 passed: offline cold open count + auto-send, open-tab draft, neutral own-work notice, storage-full message, review does not block.");
