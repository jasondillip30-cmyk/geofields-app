export const OWNER_KEY = "gf.offline-drilling.owner";
export const DB_NAME = "gf-offline-drilling";
export const STORE = "data";
export const MAX_ROWS = 1024;
export const MAX_BYTES = 16 * 1024 * 1024;
export const MAX_AGE = 30 * 86400000;
const encoder = new TextEncoder();

export function keyOwner(key) {
  if (typeof key !== "string") return null;
  return /^(?:setup|draft):([^:]+)$/.exec(key)?.[1] ??
    /^(?:report|safety-pending):([^:]+):[^:]+$/.exec(key)?.[1] ?? null;
}

export function isPending(key, row) {
  return keyOwner(key) && (key.startsWith("draft:") || key.startsWith("safety-pending:") ||
    (key.startsWith("report:") && ["waiting", "review"].includes(row?.status)));
}

export function keysToWipe(entries) {
  return entries.filter(([key, row]) => !isPending(key, row)).map(([key]) => key);
}

export async function sealEntries({ list, remove }) {
  const entries = await list();
  const keys = keysToWipe(entries);
  await remove(keys);
  return { wiped: keys.length, kept: entries.length - keys.length };
}

export function rowOwner(row, key) {
  const tags = [row?.ownerId, row?.payload?.offlineOwnerId, keyOwner(key)].filter((v) => v != null);
  return tags[0] && tags.every((v) => v === tags[0]) ? tags[0] : null;
}

export function tagRow(row, { userId, companyId }) {
  if (!userId || (row.payload?.offlineOwnerId !== undefined && row.payload.offlineOwnerId !== userId)) {
    throw new Error("Report owner differs from the signed-in account.");
  }
  return { ...row, ownerId: userId, companyId: companyId ?? null };
}

export function rowMatchesSession(row, owner, user) {
  return Boolean(owner && user?.id === owner && rowOwner(row) === owner &&
    (row.companyId == null || row.companyId === (user.companyId ?? null)));
}

export async function checkSession(fetchImpl = fetch, { recordServerTime = true } = {}) {
  try {
    const response = await fetchImpl("/api/auth/session", {
      cache: "no-store", credentials: "same-origin", signal: globalThis.AbortSignal?.timeout?.(8000)
    });
    if ([401, 403].includes(response.status)) return { state: "signed-out" };
    if (response.status !== 200) return { state: "unreachable" };
    const user = (await response.json())?.user;
    if (user?.id && recordServerTime) noteServerTime(response.headers?.get?.("Date"));
    return user?.id ? { state: "user", user } : { state: "signed-out" };
  } catch { return { state: "unreachable" }; }
}

// Retry-After as seconds or an HTTP date -> milliseconds, or null when absent or unusable.
export function retryAfterMs(value, now = Date.now()) {
  if (value == null || value === "") return null;
  const seconds = /^\d+$/.test(String(value).trim()) ? Number(value) : (Date.parse(value) - now) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : null;
}

// Automatic retry delay: Retry-After (or exponential from 2 s) clamped to 1-60 s, plus up to 25% upward jitter
// (never earlier than the server asked). With a short Retry-After the 5 retries span about 67 s (2/4/8/16/32 s plus
// jitter); five capped waits span 5 to 6¼ min including jitter. Attempts are counted by the caller; null means stop and wait for Sync.
export const MAX_AUTO_RETRIES = 5;
export function retryDelayMs(attempt, retryAfter, random = Math.random) {
  if (attempt >= MAX_AUTO_RETRIES) return null;
  const base = Math.min(60000, Math.max(1000, retryAfter ?? 0, 2000 * 2 ** attempt));
  return Math.round(base * (1 + random() * 0.25));
}

export async function syncQueue({ owner, rows, fetch, onSent, onReview, onMismatch }) {
  let sent = 0, reviewed = 0;
  try {
    for (const row of rows) {
      const session = await checkSession(fetch);
      if (session.state !== "user") return { sent, stopped: session.state };
      if (!rowMatchesSession(row, owner, session.user)) {
        if (session.user.id !== owner) await onMismatch(session.user);
        return { sent, stopped: "mismatch" };
      }
      const response = await fetch("/api/drilling-reports", {
        method: "POST", credentials: "same-origin", signal: globalThis.AbortSignal?.timeout?.(15000),
        headers: { "Content-Type": "application/json", "Idempotency-Key": row.id },
        body: JSON.stringify(row.payload)
      });
      if ([401, 403].includes(response.status)) return { sent, stopped: "signed-out" };
      const result = await response.json().catch(() => null);
      if (response.ok && typeof result?.reportId === "string") {
        await onSent(row, result);
        sent++;
      } else if ([400, 404, 409, 422].includes(response.status)) {
        // One bad row goes to review; the rows behind it still send (each after its own session check).
        await onReview(row, result?.message || "Review this report online.");
        reviewed++;
      } else if ([429, 503].includes(response.status)) {
        // Server busy: stop this pass; the caller backs off, honouring Retry-After. The row stays waiting.
        return { sent, stopped: "busy", retryAfterMs: retryAfterMs(response.headers?.get?.("Retry-After")) };
      } else return { sent, stopped: "error" };
    }
    return { sent, stopped: reviewed ? "review" : null };
  } catch { return { sent, stopped: "error" }; }
}

export function suggestedShiftStart(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Dar_es_Salaam", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23"
  }).formatToParts(now);
  const { year, month, day, hour } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const date = new Date(Date.UTC(+year, +month - 1, +day - (hour < 6 ? 1 : 0)));
  return { date: date.toISOString().slice(0, 10), shift: hour >= 6 && hour < 18 ? "DAY" : "NIGHT" };
}

export function openStore(factory = globalThis.indexedDB, name = DB_NAME) {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Run the check and its writes in one transaction so simultaneous tabs cannot exceed
// the quota, overwrite a newer draft, or resurrect a setup removed by logout.
export function withEntries(db, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    const keys = store.getAllKeys();
    const values = store.getAll();
    let result;
    values.onsuccess = () => {
      try { result = action(new Map(keys.result.map((k, i) => [k, values.result[i]])), store); }
      catch (error) { tx.abort(); reject(error); }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("Offline storage transaction was interrupted."));
  });
}

function recordedAt(row) {
  return row?.storedAt ?? Date.parse(row?.savedAt);
}

// Server-time anchor (D-108 / F-OS3): the latest server time seen in a /api/auth/session response "Date" header.
// The page persists it under ANCHOR_KEY. Ages are measured against it, never against the phone clock.
export const ANCHOR_KEY = "anchor";
let latestServerTime = null;
export const serverTimeSeen = () => latestServerTime;
export const forgetServerTime = () => { latestServerTime = null; };
export function noteServerTime(value) {
  const at = typeof value === "number" ? value : Date.parse(value ?? "");
  if (Number.isFinite(at)) latestServerTime = at;
}
// Age of a pending row relative to the server anchor (null when there is no anchor yet).
export function serverAge(row, anchor) {
  const at = recordedAt(row);
  return Number.isFinite(anchor) && Number.isFinite(at) ? anchor - at : null;
}

// Keeps unsent work. Sealed pending rows are NEVER deleted on age (Frankie/Sentinel, Dec 7). Old plaintext
// pending rows are re-sealed whenever their owner's key is already on the phone (no session needed to encrypt;
// a key is only provisioned for a verified session during a seal). A plaintext row with NO key may expire after
// 30 days of server-anchored age, outside a seal only, and the caller must show the returned `expired` count.
export async function maintainStore(db, seal = false, now = Date.now(), factory = globalThis.indexedDB) {
  const snapshot = await withEntries(db, "readonly", (rows) => rows);
  const anchor = snapshot.get(ANCHOR_KEY)?.serverTime;
  const replacements = new Map();
  let needsOwner = false;
  const ownerKeys = new Map();
  let session;
  for (const [k, row] of snapshot) {
    if (!isPending(k, row) || row.ciphertext) continue;
    const owner = keyOwner(k);
    if (!ownerKeys.has(owner)) {
      const keyDb = await openStore(factory, DB_NAME + "-keys");
      let key;
      try { key = await getValue(keyDb, owner); } finally { keyDb.close(); }
      // Only a seal (logout/lock/switch) may provision a key, and only for a verified session.
      if (!key && seal && globalThis.navigator?.onLine !== false) {
        // The seal clears the server-time anchor, so this lookup must not refresh it.
        session ??= await checkSession(fetch, { recordServerTime: false });
        if (session.user?.id === owner) key = await ownerKeyFor(owner, factory);
      }
      ownerKeys.set(owner, key);
    }
    const key = ownerKeys.get(owner);
    const storedAt = Number.isFinite(recordedAt(row)) ? recordedAt(row) : now;
    if (key) replacements.set(k, await encryptRow(key, k, row, storedAt));
    else if (seal) {
      // Keep a pre-upgrade row recoverable until its owner can provision a key.
      // Still scrub its business fields and complete the setup wipe below.
      needsOwner = true;
      const clean = await cleanRow(k, row);
      delete clean.termsCheck;
      replacements.set(k, { ...clean, storedAt });
    }
  }
  const result = await withEntries(db, "readwrite", (rows, store) => {
    let expired = 0, wiped = 0;
    for (const [key, previous] of snapshot) {
      if (!rows.has(key)) continue;
      const row = rows.get(key);
      if (isPending(key, row)) {
        const unchanged = !row.ciphertext && JSON.stringify(previous) === JSON.stringify(row);
        if (replacements.has(key) && unchanged) { store.put(replacements.get(key), key); continue; }
        // No server anchor yet (first launch after an update, or after a seal): never expire on the phone clock (Codex R1).
        const age = serverAge(row, anchor);
        if (!seal && !row.ciphertext && !replacements.has(key) && unchanged && age !== null && age >= MAX_AGE) {
          store.delete(key);            // unprotected plaintext with no key: visible notice by the caller
          expired++;
          continue;
        }
        if (!Number.isFinite(recordedAt(row))) store.put({ ...row, storedAt: now }, key);
        continue;
      }
      if (!seal || (typeof key === "string" && key.startsWith("setup:") && row?.savedAt !== previous?.savedAt)) continue;
      store.delete(key);
      wiped++;
    }
    return { expired, wiped, kept: rows.size - wiped - expired };
  });
  if (result.expired) console.info("Removed unprotected offline work older than 30 days:", result.expired);
  if (needsOwner) return { wiped: 0, kept: 0, error: true };
  return result.expired ? { kept: result.kept, wiped: result.wiped, expired: result.expired } : { kept: result.kept, wiped: result.wiped };
}

export async function sealOfflineData(options = {}) {
  const failure = { wiped: 0, kept: 0, error: true };
  try { (options.localStorage ?? globalThis.localStorage).removeItem(OWNER_KEY); } catch { /* Storage may be disabled. */ }
  forgetServerTime(); // Sentinel H1: a seal wipes the anchor; the in-memory copy must not write it back.
  let timer;
  let timedOut = false;
  try {
    const factory = options.indexedDB ?? globalThis.indexedDB;
    const wipe = openStore(factory).then(async (db) => {
      try { return timedOut ? failure : await maintainStore(db, true, Date.now(), factory); }
      finally { db.close(); }
    });
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => { timedOut = true; resolve(failure); }, 2000);
    });
    return await Promise.race([wipe, timeout]);
  } catch { return failure; }
  finally { clearTimeout(timer); }
}

export function checkCapacity(rows, key, next, replacedDraft) {
  if (!isPending(key, next)) return;
  let count = 0, bytes = 0;
  function include(k, row) {
    if (!isPending(k, row)) return;
    count++;
    bytes += encoder.encode(k).length + (row.ciphertext
      ? row.ciphertext.byteLength + row.iv.byteLength + encoder.encode(JSON.stringify({ ...row, ciphertext: null, iv: null })).length
      : encoder.encode(JSON.stringify(row)).length);
  }
  for (const [k, row] of rows) if (k !== key && k !== replacedDraft) include(k, row);
  include(key, next);
  if (count > MAX_ROWS || bytes > MAX_BYTES) throw new DOMException("Offline storage limit reached.", "QuotaExceededError");
}

export function storageMessage(error) {
  return error?.name === "QuotaExceededError" ? "Offline storage is full. Keep the form open and send saved reports when connected to free space."
    : error?.message || "Could not save on this phone. Keep the form open and try again.";
}

const fieldNames = "projectId rigId date shift holeNumber areaLocation fromMeter toMeter workHours rigMoves standbyHours delayHours delayReasonCategory delayReasonNote holeContinuityOverrideReason leadOperatorName assistantCount comments".split(" ");
function fields(input, allowed, extra = false) {
  return Object.fromEntries(Object.entries(input ?? {}).filter(([k, v]) =>
    (allowed.includes(k) || (extra && k.startsWith("extra:"))) &&
    (v == null || ["string", "number", "boolean"].includes(typeof v))));
}

async function termsDigest(id, version) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify([id, version])));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
}

export async function reportForSync(row, setup) {
  const version = setup?.projects.find((p) => p.id === row.payload.projectId)?.billingVersion;
  const { manualQuantities, ...payload } = row.payload;
  // Preserve the original property order for the server's idempotency hash.
  if (version && row.termsCheck === await termsDigest(row.id, version)) payload.offlineBillingVersion = version;
  if (manualQuantities !== undefined) payload.manualQuantities = manualQuantities;
  return { ...row, payload };
}

async function cleanRow(key, row) {
  if (key.startsWith("draft:")) return {
    ...fields(row, ["id", "revision", "moreFieldsOpen", "shiftApplied"]),
    fields: fields(row.fields, fieldNames, true),
    shiftEntries: (row.shiftEntries ?? []).map((entry) => fields(entry, ["activity", "start", "end"]))
  };
  if (key.startsWith("safety-pending:")) return fields(row, [
    "submissionKey", "offlineOwnerId", "kind", "occurredAt", "injuryObserved", "description", "location", "immediateResponse", "projectId", "rigId", "shift"
  ]);
  const clean = fields(row, ["ownerId", "companyId", "id", "status", "savedAt", "syncedAt", "replayed", "projectName", "rigName", "error", "termsCheck"]);
  clean.payload = fields(row.payload, [...fieldNames, "offlineOwnerId"]);
  if (row.payload?.manualQuantities) clean.payload.manualQuantities = Object.fromEntries(Object.entries(row.payload.manualQuantities)
    .filter(([, value]) => typeof value === "number" || typeof value === "string"));
  if (row.payload?.offlineBillingVersion) clean.termsCheck = await termsDigest(row.id, row.payload.offlineBillingVersion);
  return clean;
}

export function getValue(db, key, candidate) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, candidate ? "readwrite" : "readonly");
    const store = tx.objectStore(STORE);
    const read = store.get(key);
    read.onsuccess = () => { if (!read.result && candidate) store.add(candidate, key); };
    tx.oncomplete = () => resolve(read.result ?? candidate);
    tx.onabort = () => reject(tx.error);
  });
}

// Anyone holding a still-signed-in phone offline can view and record as its owner
// until sign-out or Lock. DevTools can invoke the same-origin non-extractable key.
// A PIN-derived key is post-pilot.
async function ownerKeyFor(owner, factory) {
  const db = await openStore(factory, DB_NAME + "-keys");
  try {
    const existing = await getValue(db, owner);
    if (existing) return existing;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    return await getValue(db, owner, key);
  } finally { db.close(); }
}

async function encryptRow(key, k, row, storedAt) {
  const clean = await cleanRow(k, row);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(k) }, key, encoder.encode(JSON.stringify(clean)));
  const envelope = { iv, ciphertext, storedAt };
  if (k.startsWith("report:")) envelope.status = row.status;
  if (k.startsWith("draft:")) Object.assign(envelope, { id: row.id, revision: row.revision ?? 0 });
  return envelope;
}

export async function openSessionVault(expected, fetchImpl = fetch, factory = globalThis.indexedDB) {
  const session = await checkSession(fetchImpl);
  const vault = expected && session.user?.id === expected
    ? ownerVault(session.user, await ownerKeyFor(expected, factory), fetchImpl) : null;
  return { session, vault };
}

export async function openOwnerVault(expected, fetchImpl = fetch, factory = globalThis.indexedDB) {
  return (await openSessionVault(expected, fetchImpl, factory)).vault;
}

export async function openOwnerVaultOffline(owner, db, factory = globalThis.indexedDB) {
  if (!owner || localStorage.getItem(OWNER_KEY) !== owner) return null;
  const setup = await getValue(db, "setup:" + owner);
  if (setup?.ownerId !== owner) return null;
  const keys = await openStore(factory, DB_NAME + "-keys");
  try {
    const key = await getValue(keys, owner);
    if (!(key instanceof CryptoKey) || key.algorithm.name !== "AES-GCM" || key.extractable ||
        localStorage.getItem(OWNER_KEY) !== owner) return null;
    return { setup, vault: ownerVault({ id: owner, companyId: setup.companyId ?? null }, key, fetch, db) };
  } finally { keys.close(); }
}

function ownerVault(user, key, fetchImpl, offlineDb) {
  async function prepared(db) {
    if (localStorage.getItem(OWNER_KEY) !== user.id) return false;
    const setup = await getValue(db, "setup:" + user.id);
    return setup?.ownerId === user.id && (setup.companyId ?? null) === (user.companyId ?? null) &&
      localStorage.getItem(OWNER_KEY) === user.id;
  }

  // Both opening paths use the live session as soon as it is reachable. Only
  // a prepared device can authorize local work while the session is unreachable.
  async function authorize(db = offlineDb) {
    const session = db && globalThis.navigator?.onLine === false ? { state: "unreachable" } : await checkSession(fetchImpl);
    const allowed = session.state === "unreachable" ? Boolean(db && await prepared(db)) :
      session.user?.id === user.id && (session.user.companyId ?? null) === (user.companyId ?? null);
    // After reconnect, ordinary reads require the live session again. The page
    // supplies its prepared store explicitly for subsequent losses of signal.
    if (allowed && session.state === "user") offlineDb = undefined;
    return { session, allowed };
  }

  function assertOwner(k, row) {
    if (keyOwner(k) !== user.id || rowOwner(row, k) !== user.id ||
        (row.offlineOwnerId != null && row.offlineOwnerId !== user.id) ||
        (row.companyId != null && row.companyId !== user.companyId)) throw new Error("Saved work belongs to another owner.");
  }
  return {
    user, authorize,
    async encrypt(k, row, storedAt = Date.now()) {
      assertOwner(k, row);
      if (offlineDb && !await prepared(offlineDb)) throw new Error("Offline access is locked.");
      return encryptRow(key, k, row, storedAt);
    },
    async read(entries, db) {
      const { session, allowed } = await authorize(db);
      if (!allowed) return { session };
      const rows = new Map();
      for (const [k, value] of entries) {
        if (keyOwner(k) !== user.id || k.startsWith("setup:")) continue;
        const row = value.ciphertext ? JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({
          name: "AES-GCM", iv: value.iv, additionalData: encoder.encode(k)
        }, key, value.ciphertext))) : value;
        assertOwner(k, row);
        rows.set(k, row);
      }
      return { session, rows };
    }
  };
}
