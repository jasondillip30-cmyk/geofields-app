"use strict";

import { mountShiftLog } from "./offline-drilling-shift-ui.mjs";
import { mountOfflineSafety } from "./offline-safety.mjs";

const ownerKey = "gf.offline-drilling.owner";
const reportForm = document.querySelector("#report");
const control = (name) => reportForm.elements.namedItem(name);
const byId = (id) => document.getElementById(id);
let setup = null;
let busy = false;
let correcting = null;
let shellReady = false;
let savedRows = [];
let draftId = null;
let draftRevision = 0;
let draftWrites = Promise.resolve();
let draftClosing = false;
let shiftEntries = [];
let shiftApplied = false;
const shiftContext = ["projectId", "rigId", "date", "shift", "holeNumber"];

const storage = new Promise((resolve, reject) => {
  try {
    const open = indexedDB.open("gf-offline-drilling", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("data");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  } catch (error) {
    reject(error);
  }
});

async function data(mode, action) {
  const db = await storage;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("data", mode);
    const request = action(tx.objectStore("data"));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const load = (key) => data("readonly", (store) => store.get(key));
const save = (key, value) => data("readwrite", (store) => store.put(value, key));
const queueKey = (owner, id) => "report:" + owner + ":" + id;
const draftKey = (owner) => "draft:" + owner;
const ownedBy = () => localStorage.getItem(ownerKey);
const message = (text) => { byId("message").textContent = text; };
// Scout F-RA9 / F-RA10 / F-RA11: the same plain words the server uses (src/lib/plod-guards.ts; test-mc-redesign-plod-offline pins them equal).
const EMPTY_PLOD_WORDS = "Nothing to submit yet. Enter the metres drilled or the hours for this shift.";
const ALREADY_LOGGED_WORDS = "Already logged for this shift. Open it to edit.";
function emptyPlodWords(payload) {
  const metres = Math.max(0, Number(payload.toMeter) - Number(payload.fromMeter)) || 0;
  const hours = [payload.workHours, payload.standbyHours, payload.delayHours].map((value) => Number(value) || 0);
  return metres > 0 || hours.some((value) => value > 0) ? null : EMPTY_PLOD_WORDS;
}
const draftConflict = "This draft changed in another tab. Reopen it to get the latest saved version.";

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
    let conflict = false;
    try {
      await data("readwrite", (store) => {
        const previous = store.get(draftKey(owner));
        previous.onsuccess = () => {
          const draft = previous.result;
          if ((draft ? draft.id !== id || (draft.revision ?? 0) !== draftRevision : draftRevision !== 0)) {
            conflict = true;
            store.transaction.abort();
            return;
          }
          store.put({ id, revision, fields, moreFieldsOpen, shiftEntries: entries, shiftApplied: applied }, draftKey(owner));
        };
        return previous;
      });
    } catch {
      throw new Error(conflict ? draftConflict : "Could not save on this phone. Keep the form open and try again.");
    }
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
  database: data,
  linkedContext: () => {
    const selected = !reportForm.hidden && project();
    if (!selected) return null;
    const rig = selected.rigs.find((entry) => entry.id === control("rigId").value);
    return { projectId: selected.id, rigId: rig?.id, shift: control("shift").value, label: [selected.name, rig?.name].filter(Boolean).join(" / ") };
  }
});

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Dar_es_Salaam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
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
  void safetyUi.render();
}

async function entries(owner) {
  if (!owner) return [];
  const prefix = queueKey(owner, "");
  const rows = await data("readonly", (store) => store.getAll(IDBKeyRange.bound(prefix, prefix + "\uffff")));
  return rows.sort((a, b) => a.savedAt.localeCompare(b.savedAt));
}

async function drawQueue() {
  const owner = ownedBy();
  const [rows, draft] = await Promise.all([entries(owner), owner ? load(draftKey(owner)) : null]);
  if (owner !== ownedBy()) return;
  savedRows = rows;
  drawRecentHoles();
  const list = byId("queue");
  list.replaceChildren();
  byId("open-report").textContent = draft?.shiftEntries?.at(-1)?.end === null ? "Resume running shift" : draft ? "Resume draft" : "Start report";
  const waiting = rows.filter((row) => row.status === "waiting").length;
  const review = rows.filter((row) => row.status === "review").length;
  const sent = rows.filter((row) => row.status === "sent").length;
  byId("queue-summary").textContent = [
    waiting && waiting + " waiting to send", review && review + " need review", sent && sent + " sent"
  ].filter(Boolean).join(" / ");
  byId("sync").hidden = waiting === 0;
  byId("sync").disabled = busy || navigator.onLine === false || waiting === 0;
  if (!rows.length) {
    list.textContent = "No saved reports for this account.";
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
    status.textContent = row.status === "sent" ? "Sent to Gevro"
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
        ["Assistants", row.payload.assistantCount], ["Rig moves", row.payload.rigMoves], ["Pack / move / set-up hours", row.payload.setupHours ?? 0], ["Standby hours", row.payload.standbyHours],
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

function editReport(row) {
  if (!reportForm.hidden) {
    message("Save the open form before correcting another report.");
    return;
  }
  correcting = row;
  setFormOpen(true);
  byId("save-draft").hidden = true;
  control("projectId").value = row.payload.projectId;
  drawProjectFields();
  control("shift").value = "";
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
  draftId = null;
  draftRevision = 0;
  shiftEntries = [];
  shiftApplied = false;
  shiftUi.reset();
  reportForm.reset();
  control("date").value = today();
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
    const live = await liveSetup();
    if (!live) {
      if (live === false) { localStorage.removeItem(ownerKey); setup = null; drawSetup(); }
      throw new Error(live === false ? "This account cannot submit drilling reports." : "Sign in online before preparing field setup.");
    }
    const wasOwner = ownedBy();
    setup = { ...live, savedAt: new Date().toISOString() };
    await save("setup:" + live.ownerId, setup);
    localStorage.setItem(ownerKey, live.ownerId);
    drawSetup();
    if (wasOwner !== live.ownerId) resetForm();
    message(shellReady ? "Field setup refreshed." : "Project data saved, but the offline screen is not ready yet.");
  } catch (error) {
    message(error.message || "Could not prepare offline drilling.");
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
  const rows = (await entries(owner)).filter((row) => row.status === "waiting");
  if (busy || !rows.length || owner !== ownedBy()) return;
  busy = true;
  byId("sync").disabled = true;
  byId("prepare").disabled = true;
  byId("lock").disabled = true;
  try {
    for (const row of rows) {
      if (owner !== ownedBy()) break;
      const response = await fetch("/api/drilling-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": row.id },
        body: JSON.stringify(row.payload),
        signal: AbortSignal.timeout(15000)
      });
      const result = await response.json().catch(() => null);
      if (response.ok && typeof result?.reportId === "string") {
        // Keep a confirmation, not the submitted report's private notes or crew details.
        await save(queueKey(owner, row.id), { id: row.id, savedAt: row.savedAt, projectName: row.projectName,
          status: "sent", syncedAt: new Date().toISOString(), replayed: result.replayed === true, payload: {
            date: row.payload.date, shift: row.payload.shift, holeNumber: row.payload.holeNumber, projectId: row.payload.projectId, toMeter: row.payload.toMeter
          } });
        message(result.replayed ? "Gevro already received this report. No duplicate was created." : "Report submitted for approval.");
      } else if ([400, 404, 409, 422].includes(response.status)) {
        // Scout F-RA11: the report stays whole in the queue as "review" (never retried by sync(), never dropped) with the server's words
        // (empty plod, already logged for this shift, ...). A 400 or 409 is about this one report, so the next waiting report still goes out.
        await save(queueKey(owner, row.id), { ...row, status: "review",
          error: result?.message || (response.status === 409 ? ALREADY_LOGGED_WORDS : "Review this report online.") });
        message("A saved report needs review. No data was discarded.");
        if (response.status === 400 || response.status === 409) continue;
        break;
      } else if (response.status === 401 || response.status === 403) {
        message("Sign in online with the same account to send your saved reports.");
        break;
      } else {
        throw new Error("Sync could not be confirmed. Your reports are still saved. Try again when connected.");
      }
    }
  } catch {
    message("Sync could not be confirmed. Your reports are still saved. Try again when connected.");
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
  const payload = {
    date: fields.date, shift: fields.shift, projectId: selected.id, rigId: fields.rigId, holeNumber: fields.holeNumber.trim(),
    areaLocation: fields.areaLocation.trim() || "Project site", fromMeter: Number(fields.fromMeter), toMeter: Number(fields.toMeter),
    workHours: Number(fields.workHours), rigMoves: Number(fields.rigMoves), standbyHours: Number(fields.standbyHours), setupHours: Number(fields.setupHours || 0),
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
  const emptyWords = emptyPlodWords(payload);
  if (emptyWords) {
    byId("save-status").textContent = emptyWords;
    return;
  }
  const button = reportForm.querySelector("[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  draftClosing = true;
  try {
    await draftWrites;
    const id = correcting?.id || draftId || crypto.randomUUID();
    const row = { id, payload, projectName: selected.name,
      rigName: selected.rigs.find((rig) => rig.id === payload.rigId)?.name,
      status: "waiting", savedAt: new Date().toISOString() };
    let conflict = false;
    await data("readwrite", (store) => {
      if (correcting) return store.put(row, queueKey(owner, id));
      const previous = store.get(draftKey(owner));
      previous.onsuccess = () => {
        const draft = previous.result;
        if (draft ? draft.id !== id || (draft.revision ?? 0) !== draftRevision : draftRevision !== 0) {
          conflict = true;
          store.transaction.abort();
          return;
        }
        store.add(row, queueKey(owner, id));
        if (draft) store.delete(draftKey(owner));
      };
      return previous;
    }).catch((error) => {
      throw conflict ? new Error(draftConflict) : error;
    });
    resetForm();
    byId("save-status").textContent = "Saved on this phone. Check the queue below for sync status.";
    message("Saved on this phone. Waiting to sync.");
    await drawQueue();
    await sync();
  } catch (error) {
    byId("save-status").textContent = error?.message === draftConflict ? draftConflict : "Could not save on this phone. Keep the form open and try again.";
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
    const draft = await load(draftKey(owner));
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
        if (field) field.value = value;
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
    byId("save-status").textContent = error.message;
  } finally {
    draftClosing = false;
    button.disabled = false;
    submit.disabled = false;
    drawShiftLog();
  }
});

byId("prepare").addEventListener("click", () => void prepare());
byId("sync").addEventListener("click", () => void sync());
byId("lock").addEventListener("click", () => {
  if (busy || safetyUi.busy() || shiftUi.writing() || draftClosing || !reportForm.hidden) {
    if (!reportForm.hidden) byId("save-status").textContent = "Save the open draft before locking offline drilling.";
    return;
  }
  localStorage.removeItem(ownerKey);
  setup = null;
  resetForm();
  drawSetup();
  void drawQueue();
  message("Offline reports locked. Sign in online with the same account and prepare field setup to reopen them.");
});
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
reportForm.addEventListener("input", (event) => {
  if (shiftContext.includes(event.target.name)) drawShiftLog();
});
reportForm.addEventListener("change", () => {
  drawShiftLog();
  safetyUi.drawContext();
  if (shiftEntries.length && !correcting && !draftClosing && !shiftUi.writing()) {
    void saveReportDraft(shiftEntries, shiftApplied).catch((error) => {
      byId("save-status").textContent = error.message;
    });
  }
});
window.addEventListener("online", () => void sync());
document.addEventListener("visibilitychange", () => { if (!document.hidden) void sync(); });
window.addEventListener("storage", (event) => {
  if (event.key === ownerKey || event.key === null) location.reload();
});

async function start() {
  try {
    const owner = ownedBy();
    setup = owner ? await load("setup:" + owner) : null;
    if (navigator.onLine !== false) {
      try {
        const session = await fetch("/api/auth/session", { cache: "no-store", signal: AbortSignal.timeout(5000) });
        const user = session.ok ? (await session.json()).user : null;
        if (user?.id && owner && user.id !== owner) { localStorage.removeItem(ownerKey); setup = null; }
      } catch { /* A connection without internet should still allow an existing kit to open. */ }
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
    control("date").value = today();
    drawSetup();
    await drawQueue();
    await sync();
  } catch {
    byId("readiness").textContent = "Offline storage is unavailable on this browser. Use the normal online drilling form.";
  }
}

void start();
