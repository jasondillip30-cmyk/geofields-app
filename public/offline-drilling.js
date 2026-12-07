"use strict";

import { mountShiftLog } from "./offline-drilling-shift-ui.mjs";
import { mountOfflineSafety } from "./offline-safety.mjs";

import { OWNER_KEY, sealOfflineData, syncQueue, tagRow, openStore, withEntries,
  keyOwner, getValue, isPending, retryDelayMs, ANCHOR_KEY, MAX_AGE, serverAge, serverTimeSeen, openSessionVault, openOwnerVaultOffline, maintainStore, checkCapacity, storageMessage, suggestedShiftStart, reportForSync } from "./offline-seal.mjs";

const ownerKey = OWNER_KEY;
const reportForm = document.querySelector("#report");
const control = (name) => reportForm.elements.namedItem(name);
const byId = (id) => document.getElementById(id);
let setup = null;
let busy = false;
let correcting = null;
let correctionVersion = null;
let shellReady = false;
let savedRows = [];
let draftId = null;
let draftRevision = 0;
let draftWrites = Promise.resolve();
let draftClosing = false;
let shiftEntries = [];
let shiftApplied = false;
const shiftContext = ["projectId", "rigId", "date", "shift", "holeNumber"];

const storage = openStore();
const load = async (key) => getValue(await storage, key);
const queueKey = (owner, id) => "report:" + owner + ":" + id;
const draftKey = (owner) => "draft:" + owner;
let vault = null;
let autosaveTimer;
let dirty = false;
let queueDraw = 0;
let nextExpiryCheck = 0;
async function expireWork() {
  if (Date.now() >= nextExpiryCheck) {
    const result = await maintainStore(await storage);
    nextExpiryCheck = Date.now() + 60000;
    // Only unprotected pre-update plaintext with no key on this phone can expire; never silently (Sentinel D-108 (1)).
    if (result?.expired) {
      byId("expiry-notice").textContent = result.expired + " unsent report(s) saved before an app update could not be protected on this phone and were removed after 30 days.";
      byId("expiry-notice").hidden = false;
    }
  }
}
// Persist the latest server time seen in a session check (server-time anchor, never the phone clock).
let savedAnchor = null;
async function saveAnchor() {
  const serverTime = serverTimeSeen();
  if (!Number.isFinite(serverTime) || serverTime === savedAnchor) return;
  await withEntries(await storage, "readwrite", (rows, store) => {
    // Monotonic: an older tab never moves the stored server time backwards (Codex R6).
    const stored = rows.get(ANCHOR_KEY)?.serverTime;
    if (!(stored >= serverTime)) store.put({ serverTime }, ANCHOR_KEY);
  });
  savedAnchor = serverTime;
}
async function loadAnchor() {
  const anchor = (await load(ANCHOR_KEY))?.serverTime;
  return Number.isFinite(anchor) ? anchor : null;
}
// The owner's own waiting/review plods at least 30 days old by the server anchor (from the sealed envelopes' storedAt).
function staleKeys(work, anchor) {
  if (anchor === null || work.access === "locked") return [];
  return [...work.rows].filter(([key, row]) => key.startsWith("report:") && ["waiting", "review"].includes(row.status) &&
    (serverAge(work.versions?.get(key), anchor) ?? 0) >= MAX_AGE).map(([key]) => key);
}
async function drawRetention(work) {
  const stale = staleKeys(work, await loadAnchor());
  byId("stale-warning").hidden = stale.length === 0;
  byId("stale-warning").textContent = stale.length ? stale.length + " unsent report(s) on this phone look older than 30 days. Connect and tap Sync now to send them; a report marked for review must be opened and corrected first." : "";
  // Discard is offered only to the owner in a verified online session; never when locked, offline or to another user.
  byId("discard-stale").hidden = stale.length === 0 || work.access !== "online" || navigator.onLine === false;
}
const ownerHint = () => localStorage.getItem(ownerKey);
const ownedBy = () => vault && ownerHint() === vault.user.id ? vault.user.id : null;
const message = (text) => { byId("message").textContent = text; };
const draftConflict = "This draft changed in another tab. Reopen it to get the latest saved version.";
const accountChanged = "Another account is signed in on this phone. Saved reports stay sealed to the account that made them and will send when that account signs back in.";
const signIn = "Sign in online with the same account to send your saved reports.";
const syncFailed = "Sync could not be confirmed. Your reports are still saved. Try again when connected.";
const syncBusy = "The server is busy. Your reports are saved here and will be retried automatically. You can also tap Sync.";
const syncGaveUp = "Your reports are still saved on this phone. Tap Sync to try again.";
const heldMessage = "Unsent work from another user is held on this phone.";
// Locked or unverified: we cannot tell whose work it is, so never say "another user" (Scout F-OS4).
const lockedMessage = "Unsent reports are saved on this phone. Connect and sign in to see and send them.";
const storageFullSync = "Offline storage is full, so this phone could not record the send result. Your reports are safe. Free space on the phone, then tap Sync again.";

let retryTimer = null, retryAttempts = 0;
function cancelRetry() {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
}
// After a busy or failed send, try again by ourselves: Retry-After clamped to 1-60 s with jitter, at most 5 times.
// The retry is only sync(): same row ids (idempotency keys), a fresh session check before every row, and it stops on
// sign-out or mismatch. It pauses while the page is hidden or offline; the online / visible triggers resume it.
function scheduleRetry(retryAfter) {
  cancelRetry();
  const delay = retryDelayMs(retryAttempts, retryAfter);
  if (delay === null) { message(syncGaveUp); return false; }
  retryAttempts++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (document.hidden || navigator.onLine === false || !ownedBy()) return;
    void sync();
  }, delay);
  retryTimer?.unref?.();
  return true;
}

function clearAccess() {
  cancelRetry();
  retryAttempts = 0;
  queueDraw++;
  vault = null;
  setup = null;
  savedRows = [];
  byId("queue").replaceChildren();
  byId("queue-summary").textContent = "";
  byId("sync").hidden = true;
  byId("save-status").textContent = "";
  resetForm();
  drawSetup();
}

async function lockForSession(session) {
  clearAccess();
  const result = await sealOfflineData();
  await drawQueue();
  message(session.state === "user" ? accountChanged : signIn);
  return result;
}

async function requireWrite(owner) {
  const active = vault;
  if (!owner || ownedBy() !== owner) throw new Error(signIn);
  const { session, allowed } = await active.authorize(await storage);
  if (active !== vault || owner !== ownedBy()) throw new Error(signIn);
  if (!allowed) {
    if (session.state !== "unreachable") await lockForSession(session);
    throw new Error(signIn);
  }
  return active;
}

async function writeWork(key, row, { draft, add = false, current = null, storedAt, confirmedVault } = {}) {
  const owner = keyOwner(key);
  const active = confirmedVault ?? await requireWrite(owner);
  if (vault !== active || owner !== ownedBy()) throw new Error(signIn);
  const sealed = await active.encrypt(key, row, storedAt);
  const db = await storage;
  await withEntries(db, "readwrite", (rows, store) => {
    const kit = rows.get("setup:" + owner);
    if (active !== vault || owner !== ownedBy() || kit?.ownerId !== owner ||
        (kit.companyId ?? null) !== (setup.companyId ?? null)) throw new Error(signIn);
    if (current && !current(rows.get(key))) throw new Error("The saved report changed. Reopen it before editing.");
    const previous = rows.get(draftKey(owner));
    if (draft && (previous ? previous.id !== draft.id || (previous.revision ?? 0) !== draft.revision : draft.revision !== 0)) {
      throw new Error(draftConflict);
    }
    const removeDraft = draft && key !== draftKey(owner);
    checkCapacity(rows, key, sealed, removeDraft ? draftKey(owner) : null);
    if (add) store.add(sealed, key);
    else store.put(sealed, key);
    if (removeDraft) store.delete(draftKey(owner));
  });
}

// A locked device can report the presence of pending work from its envelopes.
async function readWork(prefix = "") {
  const active = vault;
  const owner = ownedBy();
  await expireWork();
  const all = await withEntries(await storage, "readonly", (rows) => [...rows]);
  const pending = all.filter(([key, value]) => isPending(key, value));
  const opaque = { rows: new Map(), access: "locked", held: pending.length > 0, hasPending: pending.length > 0 };
  if (!owner || owner !== ownedBy() || active !== vault) return opaque;
  const own = all.filter(([key]) => keyOwner(key) === owner &&
    (prefix ? key.startsWith(prefix) : key.startsWith("draft:") || key.startsWith("report:")));
  const result = await active.read(own, await storage);
  if (active !== vault || owner !== ownedBy()) return opaque;
  if (!result.rows) {
    if (result.session.state !== "unreachable") await lockForSession(result.session);
    return opaque;
  }
  return { rows: result.rows, versions: new Map(own), access: result.session.state === "user" ? "online" : "offline", hasPending: pending.length > 0,
    held: pending.some(([key]) => keyOwner(key) !== owner) };
}

function sameVersion(current, original) {
  return current?.iv && original?.iv && current.iv.every((byte, i) => byte === original.iv[i]);
}

function reportFields() {
  const fields = Object.fromEntries(new FormData(reportForm));
  for (const name of shiftContext) fields[name] = control(name).value;
  return fields;
}

function saveReportDraft(entries, applied, fields = reportFields()) {
  const owner = ownedBy();
  const id = draftId || (draftId = crypto.randomUUID());
  const moreFieldsOpen = byId("more-fields").open;
  const write = draftWrites.then(async () => {
    if (!owner || owner !== ownedBy() || owner !== setup?.ownerId || draftId !== id) {
      throw new Error("The field draft is no longer open. Reopen it before editing.");
    }
    const revision = draftRevision + 1;
    try {
      await writeWork(draftKey(owner), { id, revision, fields, moreFieldsOpen, shiftEntries: entries, shiftApplied: applied },
        { draft: { id, revision: draftRevision } });
    } catch (error) { throw new Error(storageMessage(error)); }
    if (id !== draftId || owner !== ownedBy()) throw new Error(signIn);
    draftRevision = revision;
  });
  draftWrites = write.catch(() => {});
  return write;
}

function drawShiftLog() {
  for (const name of shiftContext) control(name).disabled = shiftEntries.length > 0;
  byId("recent-hole").disabled = shiftEntries.length > 0;
  shiftUi.render();
}

const shiftUi = mountShiftLog({
  read: () => shiftEntries,
  correction: () => Boolean(correcting),
  ready: () => shellReady && !correcting && !draftClosing && shiftContext.every((name) => control(name).value.trim()),
  commit: async (next) => {
    // Save the timestamp transition before showing it as active on the phone.
    await saveReportDraft(next, false);
    shiftEntries = next;
    shiftApplied = false;
    drawShiftLog();
  },
  apply: async (totals) => {
    const hours = { workHours: String(totals.drilling), delayHours: String(totals.delay), standbyHours: String(totals.standby) };
    if (totals.delay > 0) byId("more-fields").open = true;
    await saveReportDraft(shiftEntries, true, { ...reportFields(), ...hours });
    for (const [name, value] of Object.entries(hours)) control(name).value = value;
    shiftApplied = true;
  }
});

const safetyUi = mountOfflineSafety({
  owner: ownedBy,
  ready: () => shellReady && Boolean(setup && setup.ownerId === ownedBy()),
  list: async (prefix, forSend) => {
    const work = await readWork(prefix);
    if (work.access === "locked" || (forSend && work.access !== "online")) return null;
    return [...work.rows.values()];
  },
  company: () => vault?.user.companyId ?? null,
  lockForSession,
  save: (key, row) => writeWork(key, row, { add: true }),
  remove: async (key) => withEntries(await storage, "readwrite", (_, store) => {
    if (ownedBy() === keyOwner(key)) store.delete(key);
  }),
  linkedContext: () => {
    const selected = !reportForm.hidden && project();
    if (!selected) return null;
    const rig = selected.rigs.find((entry) => entry.id === control("rigId").value);
    return { projectId: selected.id, rigId: rig?.id, shift: control("shift").value, label: [selected.name, rig?.name].filter(Boolean).join(" / ") };
  }
});

function defaultShift() {
  const start = suggestedShiftStart();
  control("date").value = start.date;
  control("shift").value = start.shift;
}

function project() {
  return setup?.projects.find((item) => item.id === control("projectId").value);
}

function drawProjectFields() {
  const current = project();
  control("rigId").replaceChildren(...(current?.rigs ?? []).map((rig) => new Option(rig.name, rig.id)));
  drawRecentHoles();
  const billing = byId("billing");
  billing.replaceChildren();
  for (const item of current?.extraItems ?? []) {
    const label = document.createElement("label");
    label.textContent = item.label + " (" + item.unit + ")";
    const input = document.createElement("input");
    input.type = "number";
    input.name = "extra:" + item.itemCode;
    input.inputMode = "decimal";
    input.min = "0";
    input.step = "any";
    label.append(input);
    billing.append(label);
  }
}

function drawRecentHoles() {
  const current = project();
  const holes = new Map((current?.recentHoles ?? []).map(({ holeNumber, depth }) => [holeNumber, depth]));
  if (current) {
    for (const row of [...savedRows].reverse()) {
      const payload = row.payload;
      if (row.status === "review" || (row.status === "sent" && (!row.syncedAt || row.syncedAt <= setup.savedAt)) ||
          payload.projectId !== current.id || !Number.isFinite(payload.toMeter)) continue;
      holes.set(payload.holeNumber, Math.max(holes.get(payload.holeNumber) ?? 0, payload.toMeter));
    }
  }
  const picker = byId("recent-hole");
  picker.replaceChildren(new Option("Choose a hole or type one above", ""));
  for (const [hole, depth] of holes) {
    const option = new Option(hole + " (continue at " + depth + " m)", hole);
    option.dataset.depth = String(depth);
    picker.append(option);
  }
  byId("recent-hole-field").hidden = holes.size === 0;
}

function drawSetup() {
  const ready = shellReady && Boolean(setup?.projects.length);
  const previous = control("projectId").value;
  control("projectId").replaceChildren(...(setup?.projects ?? []).map((item) => new Option(item.name, item.id)));
  if (setup?.projects.some((item) => item.id === previous)) control("projectId").value = previous;
  drawProjectFields();
  byId("lock").hidden = !setup;
  byId("capture").hidden = !ready;
  byId("setup-options").open = !ready;
  byId("readiness").textContent = !shellReady ? "Offline screen is not ready. Connect to the internet and try again."
    : !setup ? "Not ready yet. Sign in online, then prepare field setup."
    : !setup.projects.length ? "No active projects with an active assigned rig were downloaded."
    : "Ready for offline use. Field setup saved " + new Date(setup.savedAt).toLocaleString() + ".";
  byId("storage-warning").hidden = !setup || setup.persistent !== false;
  void safetyUi.render();
}

async function drawQueue() {
  const draw = ++queueDraw;
  const owner = ownedBy();
  await saveAnchor().catch(() => {});
  let work;
  try { work = await readWork(); }
  catch {
    if (draw !== queueDraw) return;
    savedRows = [];
    drawRecentHoles();
    byId("queue").replaceChildren();
    byId("sync").hidden = true;
    byId("queue-summary").textContent = "Could not read the saved queue. Sign in online with the same account and retry.";
    byId("stale-warning").hidden = true;
    byId("discard-stale").hidden = true;
    return;
  }
  if (draw !== queueDraw) return;
  await drawRetention(work);
  if (draw !== queueDraw) return;
  const rows = [...work.rows].filter(([key]) => key.startsWith("report:")).map(([, row]) => row);
  rows.sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  const draft = work.rows.get(draftKey(owner));
  savedRows = rows;
  drawRecentHoles();
  const list = byId("queue");
  list.replaceChildren();
  byId("open-report").textContent = draft?.shiftEntries?.at(-1)?.end === null ? "Resume running shift" : draft ? "Resume draft" : "Start report";
  const waiting = rows.filter((row) => row.status === "waiting").length;
  const review = rows.filter((row) => row.status === "review").length;
  const sent = rows.filter((row) => row.status === "sent").length;
  byId("queue-summary").textContent = [
    waiting && waiting + " waiting to send", review && review + " need review", sent && sent + " sent", work.access === "locked" ? work.hasPending && lockedMessage : work.held && heldMessage
  ].filter(Boolean).join(" / ");
  byId("sync").hidden = waiting === 0;
  byId("sync").disabled = busy || navigator.onLine === false || waiting === 0;
  if (!rows.length) {
    if (!work.hasPending) list.textContent = "No saved reports for this account.";
    return;
  }
  const rank = { review: 0, waiting: 1, sent: 2 };
  for (const row of [...rows].sort((a, b) => rank[a.status] - rank[b.status] || b.savedAt.localeCompare(a.savedAt))) {
    const item = document.createElement("div");
    item.className = "entry";
    const heading = document.createElement("strong");
    heading.textContent = row.projectName + " / " + row.payload.holeNumber + " / " + row.payload.date;
    const status = document.createElement("p");
    status.className = "entry-status";
    status.dataset.status = row.status;
    status.textContent = row.status === "sent" ? "Sent to GeoFields"
      : row.status === "review" ? "Needs review" : "Saved on this phone";
    const detail = document.createElement("p");
    detail.textContent = row.status === "sent" ? "Submitted for approval. Check the online report for its current status."
      : row.status === "review" ? row.error : "Waiting for a connection to send.";
    item.append(status, heading, detail);
    if (row.status === "review") {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "View saved report";
      details.append(summary);
      for (const [label, value] of [
        ["Rig", row.rigName], ["Shift", row.payload.shift === "DAY" ? "Day" : row.payload.shift === "NIGHT" ? "Night" : "Not recorded"], ["From depth", row.payload.fromMeter], ["To depth", row.payload.toMeter],
        ["Work hours", row.payload.workHours], ["Area", row.payload.areaLocation], ["Lead operator", row.payload.leadOperatorName],
        ["Assistants", row.payload.assistantCount], ["Rig moves", row.payload.rigMoves], ["Standby hours", row.payload.standbyHours],
        ["Delay hours", row.payload.delayHours], ["Delay reason", row.payload.delayReasonCategory], ["Delay note", row.payload.delayReasonNote],
        ["Depth override", row.payload.holeContinuityOverrideReason], ["Comments", row.payload.comments],
        ...Object.entries(row.payload.manualQuantities ?? {})
      ]) {
        if (value === "" || value == null) continue;
        const line = document.createElement("p");
        line.textContent = label + ": " + value;
        details.append(line);
      }
      item.append(details);
    }
    if (row.status === "review" && setup?.projects.some((p) => p.id === row.payload.projectId)) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.disabled = busy;
      edit.textContent = "Correct report";
      edit.addEventListener("click", () => editReport(row));
      item.append(edit);
    }
    list.append(item);
  }
}

// D-108: explicit, confirmed discard of the owner's own unsent plods over 30 days old (server anchor).
// Only from the owner's verified online session: vault.authorize must confirm the same user live, and readWork
// decrypts through vault.read, which runs assertOwner on every row. Nothing is offered when locked or offline.
byId("discard-stale").addEventListener("click", async () => {
  const owner = ownedBy();
  const active = vault;
  if (!owner || !active || busy || navigator.onLine === false) return;
  const button = byId("discard-stale");
  button.disabled = true;
  let sessionUnreachable = false;
  try {
    const { session, allowed } = await active.authorize();
    if (!allowed || session.state !== "user" || session.user?.id !== owner || active !== vault || ownedBy() !== owner) return;
    const work = await readWork("report:");
    if (work.access !== "online" || active !== vault || ownedBy() !== owner) return;
    const stale = staleKeys(work, await loadAnchor()).filter((key) => keyOwner(key) === owner);
    if (!stale.length) return;
    if (!confirm("Discard " + stale.length + " unsent report(s) that look older than 30 days from this phone? If this phone's clock was wrong when they were saved, they may be newer. They have not been sent to GeoFields. This cannot be undone.")) return;
    // The dialog can stay open while the session ends: check the same owner again before deleting (Codex R5).
    const again = await active.authorize();
    if (active !== vault || ownedBy() !== owner) return;
    if (!again.allowed || again.session.state !== "user" || again.session.user?.id !== owner) {
      sessionUnreachable = again.session.state === "unreachable";
      if (sessionUnreachable) {
        message(signIn);
      } else {
        await lockForSession(again.session);
      }
      return;
    }
    const removed = await withEntries(await storage, "readwrite", (rows, store) => {
      if (active !== vault || ownedBy() !== owner) throw new Error(signIn);
      let count = 0;
      for (const key of stale) if (keyOwner(key) === owner && sameVersion(rows.get(key), work.versions.get(key))) { store.delete(key); count++; }
      return count;
    });
    message(removed === stale.length ? removed + " old unsent report(s) were discarded from this phone."
      : removed + " of " + stale.length + " unsent report(s) were discarded; the others changed in another tab and were kept.");
  } catch { message(syncFailed); }
  finally {
    button.disabled = false;
    // Preserve the owner's current queue during a failed re-check, unless access changed.
    if (!sessionUnreachable || active !== vault || ownedBy() !== owner) await drawQueue();
  }
});

byId("lock").addEventListener("click", async () => {
  if (busy || safetyUi.busy() || shiftUi.writing() || draftClosing || !reportForm.hidden) {
    if (!reportForm.hidden) byId("save-status").textContent = "Save the open draft before locking offline drilling.";
    return;
  }
  clearAccess();
  const result = await sealOfflineData();
  await drawQueue();
  if (result.error) { message("Offline access locked. Cleanup is incomplete. Sign in online with the account that saved the work and retry."); return; }
  message("Offline reports locked. Field setup was removed from this phone. Unsent reports stay sealed to your account and send when you sign in again.");
});

async function editReport(row) {
  const owner = ownedBy();
  if (!owner) return;
  const key = queueKey(owner, row.id);
  const work = await readWork(key);
  row = work.rows.get(key);
  if (row?.status !== "review" || ownedBy() !== owner) return;
  if (!reportForm.hidden) {
    message("Save the open form before correcting another report.");
    return;
  }
  correcting = row;
  correctionVersion = work.versions.get(key);
  setFormOpen(true);
  byId("save-draft").hidden = true;
  control("projectId").value = row.payload.projectId;
  drawProjectFields();
  defaultShift();
  for (const [name, value] of Object.entries(row.payload)) {
    const field = control(name);
    if (field && (typeof value === "string" || typeof value === "number")) field.value = value;
  }
  for (const [code, quantity] of Object.entries(row.payload.manualQuantities ?? {})) {
    const field = control("extra:" + code);
    if (field) field.value = quantity;
  }
  byId("more-fields").open = true;
  byId("cancel-edit").hidden = false;
  byId("capture").scrollIntoView();
  control("holeNumber").focus({ preventScroll: true });
}

function setFormOpen(open) {
  reportForm.hidden = !open;
  byId("open-report").hidden = open;
  byId("open-report").setAttribute("aria-expanded", String(open));
  drawShiftLog();
  safetyUi.drawContext();
}

function resetForm() {
  correcting = null;
  correctionVersion = null;
  clearTimeout(autosaveTimer);
  dirty = false;
  draftId = null;
  draftRevision = 0;
  shiftEntries = [];
  shiftApplied = false;
  shiftUi.reset();
  reportForm.reset();
  defaultShift();
  drawProjectFields();
  byId("cancel-edit").hidden = true;
  byId("save-draft").hidden = false;
  byId("more-fields").open = false;
  setFormOpen(false);
}

async function liveSetup() {
  const response = await fetch("/api/offline-drilling", { cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (response.status === 401) return null;
  if (response.status === 403) return false;
  if (!response.ok) throw new Error("Field setup could not be loaded. Try again when you have signal.");
  return response.json();
}

async function prepare() {
  if (busy) return;
  if (!reportForm.hidden) {
    byId("save-status").textContent = "Save or finish the open form before refreshing field setup.";
    return;
  }
  busy = true;
  byId("prepare").disabled = true;
  byId("lock").disabled = true;
  try {
    if (navigator.onLine === false) throw new Error("You are offline. Connect to prepare field setup.");
    if (ownedBy()) {
      const { session, allowed } = await vault.authorize(await storage);
      if (session.state === "unreachable") throw new Error("Connect to refresh field setup.");
      if (!allowed) {
        const result = await lockForSession(session);
        if (result.error) throw new Error("Could not clear the previous field setup. Retry when storage is available.");
        if (!session.user) throw new Error(signIn);
      }
    }
    const live = await liveSetup().catch(() => { throw new Error("Field setup could not be loaded. Try again when connected."); });
    if (!live) {
      await lockForSession({ state: "signed-out" });
      throw new Error(live === false ? "This account cannot submit drilling reports." : "Sign in online before preparing field setup.");
    }
    const previous = ownerHint();
    if (previous && previous !== live.ownerId) {
      clearAccess();
      if ((await sealOfflineData()).error) throw new Error("Could not clear the previous field setup. Retry when storage is available.");
    }
    const db = await storage;
    const cached = await load("setup:" + live.ownerId);
    const persistent = cached?.persistent ?? await Promise.resolve().then(() => navigator.storage?.persist?.()).catch(() => false) ?? false;
    const { session, vault: active } = await openSessionVault(live.ownerId);
    if (session.state === "unreachable") throw new Error("Connect to refresh field setup.");
    if (!active) { await lockForSession(session); throw new Error(signIn); }
    if (live.companyId != null && live.companyId !== active.user.companyId) {
      await lockForSession({ state: "user" });
      throw new Error("The field setup belongs to a different company.");
    }
    const kit = { ...live, ownerId: active.user.id, companyId: active.user.companyId ?? null, persistent, savedAt: new Date().toISOString() };
    await withEntries(db, "readwrite", (_, store) => { store.put(kit, "setup:" + active.user.id); });
    localStorage.setItem(ownerKey, active.user.id);
    vault = active;
    setup = kit;
    await migrateOwnerWork();
    if (previous !== live.ownerId) resetForm();
    drawSetup();
    message(shellReady ? "Field setup refreshed." : "Project data saved, but the offline screen is not ready yet.");
  } catch (error) {
    message(storageMessage(error));
  } finally {
    byId("prepare").disabled = false;
    byId("lock").disabled = false;
    busy = false;
    await drawQueue();
  }
  await sync();
}

async function sync() {
  if (busy || navigator.onLine === false) return;
  const owner = ownedBy();
  if (!owner) return;
  busy = true;
  byId("sync").disabled = true;
  byId("prepare").disabled = true;
  byId("lock").disabled = true;
  try {
    const work = await readWork("report:");
    if (work.access !== "online" || ownedBy() !== owner) {
      if (ownedBy() === owner) {
        message(syncFailed);
        // A retry that could not reach the session check keeps its bounded back-off going (Codex R7).
        if (retryAttempts > 0) scheduleRetry(null);
      }
      return;
    }
    const waiting = [...work.rows.values()].filter((row) => row.status === "waiting").sort((a, b) => a.savedAt.localeCompare(b.savedAt));
    const rows = await Promise.all(waiting.map((row) => reportForSync(row, setup)));
    const confirmedVault = vault;
    let storageError = null;
    const local = (write) => async (...args) => {
      try { return await write(...args); } catch (error) { if (error?.name === "QuotaExceededError") storageError = error; throw error; }
    };
    const { stopped, sent: sentCount, retryAfterMs } = await syncQueue({
      owner, rows, fetch: (...args) => {
        if (ownedBy() !== owner) throw new Error(signIn);
        return fetch(...args);
      },
      onSent: local(async (row, result) => {
        await writeWork(queueKey(owner, row.id), { id: row.id, ownerId: owner, companyId: row.companyId ?? null,
          savedAt: row.savedAt, projectName: row.projectName, status: "sent", syncedAt: new Date().toISOString(),
          replayed: result.replayed === true, payload: {
            date: row.payload.date, shift: row.payload.shift, holeNumber: row.payload.holeNumber, projectId: row.payload.projectId, toMeter: row.payload.toMeter
          } }, { confirmedVault, current: (previous) => sameVersion(previous, work.versions.get(queueKey(owner, row.id))) });
        message(result.replayed ? "GeoFields already received this report. No duplicate was created." : "Report submitted for approval.");
      }),
      onReview: local((row, error) => writeWork(queueKey(owner, row.id), { ...row, status: "review", error },
        { confirmedVault, current: (previous) => sameVersion(previous, work.versions.get(queueKey(owner, row.id))), storedAt: Date.parse(row.savedAt) })),
      onMismatch: async () => {
        clearAccess();
        await sealOfflineData();
        message(accountChanged);
      }
    });
    if (stopped === null || stopped === "review" || sentCount > 0) retryAttempts = 0;
    if (stopped === null || stopped === "review") cancelRetry();
    if (storageError) message(storageFullSync);
    else if (stopped === "signed-out") await lockForSession({ state: stopped });
    else if (stopped === "busy") { if (scheduleRetry(retryAfterMs)) message(syncBusy); }
    else if (stopped === "unreachable" || stopped === "error") { if (scheduleRetry(null)) message(syncFailed); }
    else if (stopped === "review") message("A saved report needs review. No data was discarded.");
    else if (stopped === "mismatch" && ownedBy()) message("A saved report belongs to a different account.");
  } catch {
    message(syncFailed);
  } finally {
    busy = false;
    byId("prepare").disabled = false;
    byId("lock").disabled = false;
    await drawQueue();
  }
}

function shiftNeedsReview() {
  if (shiftEntries.at(-1)?.end === null || (shiftEntries.length && !shiftApplied)) {
    byId("shift-timeline").open = true;
    byId("save-status").textContent = "Stop the timer, review the timeline, and fill the report hours before sending.";
    byId("shift-log").scrollIntoView();
    return true;
  }
  return false;
}

reportForm.querySelector("[type=submit]").addEventListener("click", (event) => {
  if (shiftNeedsReview()) event.preventDefault();
});

reportForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const selected = project();
  const owner = ownedBy();
  if (!shellReady || !selected || !owner || setup.ownerId !== owner || draftClosing || shiftUi.writing() || shiftNeedsReview()) return;
  const fields = reportFields();
  if (!["DAY", "NIGHT"].includes(fields.shift)) {
    byId("save-status").textContent = "Choose Day or Night before saving the report.";
    return;
  }
  const payload = {
    date: fields.date, shift: fields.shift, projectId: selected.id, rigId: fields.rigId, holeNumber: fields.holeNumber.trim(),
    areaLocation: fields.areaLocation.trim() || "Project site", fromMeter: Number(fields.fromMeter), toMeter: Number(fields.toMeter),
    workHours: Number(fields.workHours), rigMoves: Number(fields.rigMoves), standbyHours: Number(fields.standbyHours),
    delayHours: Number(fields.delayHours), delayReasonCategory: fields.delayReasonCategory,
    delayReasonNote: fields.delayReasonNote, holeContinuityOverrideReason: fields.holeContinuityOverrideReason,
    leadOperatorName: fields.leadOperatorName, assistantCount: Number(fields.assistantCount), comments: fields.comments,
    offlineOwnerId: owner, offlineBillingVersion: selected.billingVersion,
    manualQuantities: Object.fromEntries(selected.extraItems.map(({ itemCode }) => [itemCode, fields["extra:" + itemCode] || ""]))
  };
  if (!payload.holeNumber || payload.toMeter < payload.fromMeter || (payload.delayHours > 0 && !payload.delayReasonCategory)) {
    byId("save-status").textContent = "Check the hole number and depths. Choose a delay reason if you entered delay hours.";
    return;
  }
  const button = reportForm.querySelector("[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  draftClosing = true;
  try {
    await draftWrites;
    const id = correcting?.id || draftId || crypto.randomUUID();
    const row = tagRow({ id, payload, projectName: selected.name,
      rigName: selected.rigs.find((rig) => rig.id === payload.rigId)?.name,
      status: "waiting", savedAt: new Date().toISOString() }, { userId: owner, companyId: setup.companyId ?? null });
    await writeWork(queueKey(owner, id), row, correcting
      ? { current: (previous) => sameVersion(previous, correctionVersion) }
      : { add: true, draft: { id, revision: draftRevision } });
    resetForm();
    byId("save-status").textContent = "Saved on this phone. Check the queue below for sync status.";
    message("Saved on this phone. Waiting to sync.");
    await drawQueue();
    await sync();
  } catch (error) {
    byId("save-status").textContent = storageMessage(error);
  } finally {
    draftClosing = false;
    button.disabled = false;
    drawShiftLog();
  }
});

byId("open-report").addEventListener("click", async () => {
  const owner = ownedBy();
  if (!setup || setup.ownerId !== owner || !reportForm.hidden) return;
  const openButton = byId("open-report");
  openButton.disabled = true;
  try {
    const key = draftKey(owner);
    const stored = await load(key);
    const draft = stored ? (await readWork(key)).rows.get(key) : null;
    if (stored && !draft) {
      byId("save-status").textContent = "Sign in online with the same account to reopen the saved draft.";
      return;
    }
    await requireWrite(owner);
    if (owner !== ownedBy()) return;
    resetForm();
    byId("save-status").textContent = "";
    if (draft && setup.projects.some((item) => item.id === draft.fields.projectId)) {
      draftId = draft.id;
      draftRevision = draft.revision ?? 0;
      control("projectId").value = draft.fields.projectId;
      drawProjectFields();
      for (const [name, value] of Object.entries(draft.fields)) {
        const field = control(name);
        if (field && (name !== "shift" || ["DAY", "NIGHT"].includes(value))) field.value = value;
      }
      byId("more-fields").open = draft.moreFieldsOpen;
      shiftEntries = draft.shiftEntries ?? [];
      shiftApplied = draft.shiftApplied === true;
    } else if (draft) {
      byId("save-status").textContent = "The draft's project is not in this field setup. It is still saved on this phone.";
    }
    setFormOpen(true);
    if (!control("projectId").disabled) control("projectId").focus();
    else byId("shift-log-title").scrollIntoView({ block: "nearest" });
  } catch {
    byId("save-status").textContent = "Could not open the saved draft. Try again.";
  } finally {
    openButton.disabled = false;
  }
});

byId("save-draft").addEventListener("click", async () => {
  const owner = ownedBy();
  const button = byId("save-draft");
  const submit = reportForm.querySelector("[type=submit]");
  if (!setup || setup.ownerId !== owner || correcting || draftClosing || shiftUi.writing()) return;
  button.disabled = true;
  submit.disabled = true;
  draftClosing = true;
  try {
    await saveReportDraft(shiftEntries, shiftApplied);
    resetForm();
    await drawQueue();
    byId("save-status").textContent = "Draft saved on this phone. It has not been sent.";
    byId("open-report").focus();
  } catch (error) {
    byId("save-status").textContent = storageMessage(error);
  } finally {
    draftClosing = false;
    button.disabled = false;
    submit.disabled = false;
    drawShiftLog();
  }
});

byId("prepare").addEventListener("click", () => void prepare());
byId("sync").addEventListener("click", () => void sync());
byId("cancel-edit").addEventListener("click", resetForm);
control("projectId").addEventListener("change", () => {
  drawProjectFields();
  control("holeNumber").value = "";
  control("fromMeter").value = "";
  control("toMeter").value = "";
});
byId("recent-hole").addEventListener("change", (event) => {
  const option = event.target.selectedOptions[0];
  if (!option?.value) return;
  control("holeNumber").value = option.value;
  control("fromMeter").value = option.dataset.depth;
  control("toMeter").value = "";
  drawShiftLog();
});
function flushDraft() {
  clearTimeout(autosaveTimer);
  if (!dirty || correcting || reportForm.hidden || draftClosing || !ownedBy()) return;
  if (shiftUi.writing()) { autosaveTimer = setTimeout(flushDraft, 250); return; }
  dirty = false;
  const owner = ownedBy();
  void saveReportDraft(shiftEntries, shiftApplied).catch((error) => {
    if (owner === ownedBy() && !reportForm.hidden) {
      dirty = true;
      byId("save-status").textContent = storageMessage(error);
    }
  });
}

function scheduleDraft() {
  dirty = true;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(flushDraft, 250);
}

reportForm.addEventListener("input", (event) => {
  if (shiftContext.includes(event.target.name)) drawShiftLog();
  scheduleDraft();
});
reportForm.addEventListener("change", () => {
  drawShiftLog();
  safetyUi.drawContext();
  scheduleDraft();
});
window.addEventListener("online", () => void sync());
window.addEventListener("offline", () => { void drawQueue(); message("You are offline. Saved reports will send when the same account reconnects."); });
window.addEventListener("pagehide", flushDraft);
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) flushDraft(); else void sync(); });
window.addEventListener("storage", (event) => {
  if (event.key === ownerKey || event.key === null) { clearAccess(); location.reload(); }
});

async function migrateOwnerWork() {
  const active = vault;
  const db = await storage;
  const legacy = await withEntries(db, "readonly", (rows) => [...rows].filter(([k, row]) =>
    keyOwner(k) === active.user.id && !k.startsWith("setup:") && !row.ciphertext));
  for (const [k, row] of legacy) {
    const sealed = await active.encrypt(k, row, row.storedAt ?? (Date.parse(row.savedAt) || Date.now()));
    await withEntries(db, "readwrite", (rows, store) => {
      if (active !== vault || ownedBy() !== active.user.id || !rows.has("setup:" + active.user.id)) throw new Error(signIn);
      if (JSON.stringify(rows.get(k)) === JSON.stringify(row)) store.put(sealed, k);
    });
  }
}

async function start() {
  try {
    await expireWork();
    const hint = ownerHint();
    const db = await storage;
    // Sentinel P4: no owner hint (localStorage cleared or never set) but a field setup is on the phone: seal it away.
    // Unsent work stays sealed to its owner; only setup:* and sent confirmations are wiped.
    if (!hint && (await withEntries(db, "readonly", (rows) => [...rows.keys()])).some((key) => typeof key === "string" && key.startsWith("setup:"))) {
      await sealOfflineData();
    }
    const cached = hint && await getValue(db, "setup:" + hint);
    const { session, vault: active } = navigator.onLine === false ? { session: { state: "unreachable" } }
      : await openSessionVault(hint && cached?.ownerId === hint ? hint : null);
    if (hint && ownerHint() === hint && session.state !== "unreachable" && (session.user?.id !== hint ||
        (cached?.companyId != null && cached.companyId !== session.user?.companyId))) {
      await sealOfflineData();
      message(session.user ? accountChanged : signIn);
    } else if (session.state === "unreachable") {
      const local = await openOwnerVaultOffline(hint, db);
      if (local && ownerHint() === hint) {
        vault = local.vault;
        setup = local.setup;
      }
    } else if (active && ownerHint() === hint) {
      vault = active;
      setup = cached;
      await migrateOwnerWork();
    }
    if ("serviceWorker" in navigator) {
      const cached = await caches.match("/offline-drilling.html");
      shellReady = Boolean(cached);
      const registration = navigator.serviceWorker.register("/offline-drilling-sw.js").catch(() => null);
      if (!shellReady && navigator.onLine !== false) {
        shellReady = Boolean(await Promise.race([
          registration.then((result) => result && navigator.serviceWorker.ready),
          new Promise((resolve) => setTimeout(() => resolve(null), 7000))
        ])) && Boolean(await caches.match("/offline-drilling.html"));
      }
    }
    defaultShift();
    drawSetup();
    await drawQueue();
    if (!setup && session.state === "unreachable") message("Connect and sign in online to unlock saved field work.");
    await sync();
  } catch {
    byId("readiness").textContent = "Offline storage is unavailable on this browser. Use the normal online drilling form.";
  }
}

void start();
