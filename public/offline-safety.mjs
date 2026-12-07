import { checkSession, storageMessage } from "./offline-seal.mjs";

export function mountOfflineSafety({ owner, company, ready, list, save, remove, linkedContext, lockForSession }) {
  const get = (id) => document.getElementById(id);
  const form = get("offline-safety-form");
  const panel = get("offline-safety-panel");
  const send = get("offline-safety-send");
  const pending = get("offline-safety-pending");
  const status = (text) => { get("offline-safety-status").textContent = text; };
  const prefix = (id) => "safety-pending:" + id + ":";
  const signIn = "Sign in online with the account that saved the reports. Unsynced reports are still on this phone.";
  let busy = false;

  function drawContext() {
    const context = linkedContext();
    const label = get("offline-safety-context");
    label.hidden = !context;
    label.querySelector("span").textContent = context ? "Link current " + context.label : "";
  }

  async function render() {
    const account = owner();
    const available = Boolean(account && ready());
    get("offline-safety").hidden = !available;
    if (!available) {
      form.reset();
      panel.open = false;
      pending.textContent = "";
      status("");
      send.hidden = true;
      return;
    }
    drawContext();
    try {
      const rows = await list(prefix(account));
      if (account !== owner() || !ready()) return;
      if (!rows) {
        pending.textContent = "Connect and sign in to view saved incidents.";
        send.hidden = true;
        return;
      }
      pending.textContent = rows.length ? rows.length + " incident report(s) saved here, not sent. No one has been notified." : "";
      send.hidden = !rows.length;
      send.disabled = busy || navigator.onLine === false;
    } catch {
      status("Offline incident storage could not be read.");
    }
  }

  panel.addEventListener("toggle", () => {
    if (!panel.open) return;
    const field = form.elements.namedItem("occurredAt");
    const now = new Date();
    if (!field.value) field.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    drawContext();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const account = owner();
    if (!account || !ready() || busy) return;
    const submissionKey = crypto.randomUUID();
    const fields = Object.fromEntries(new FormData(form));
    const context = fields.linkContext ? linkedContext() : null;
    const description = fields.description.trim();
    const location = fields.location.trim();
    if (!description || !location) { status("Enter what happened and where."); return; }
    busy = true;
    const button = form.querySelector("[type=submit]");
    button.disabled = true;
    try {
      await save(prefix(account) + submissionKey, {
        submissionKey, offlineOwnerId: account, kind: fields.kind, occurredAt: new Date(fields.occurredAt).toISOString(),
        injuryObserved: fields.injuryObserved === "yes" ? true : fields.injuryObserved === "no" ? false : null,
        description, location, immediateResponse: fields.immediateResponse.trim(),
        projectId: context?.projectId ?? null, rigId: context?.rigId ?? null, shift: context?.shift ?? null
      });
      if (account === owner() && ready()) {
        form.reset();
        panel.open = false;
        status("Saved on this phone only. Send when connected.");
      }
    } catch (error) { status(storageMessage(error)); }
    finally {
      busy = false;
      button.disabled = false;
      await render();
    }
  });

  send.addEventListener("click", async () => {
    const account = owner();
    if (!account || !ready() || busy || navigator.onLine === false) return;
    busy = true;
    send.disabled = true;
    try {
      const reports = await list(prefix(account), true);
      if (!reports) throw new Error(signIn);
      if (!reports.length) return;
      for (const report of reports) {
        if (owner() !== account || !ready()) return;
        const session = await checkSession();
        if (owner() !== account || report.offlineOwnerId !== account) throw new Error(signIn);
        if (session.user?.id !== account || (session.user.companyId ?? null) !== company()) {
          if (session.state !== "unreachable") await lockForSession(session);
          throw new Error(signIn);
        }
        const response = await fetch("/api/safety-incidents", {
          method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(15000),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(report)
        });
        if (response.status === 401 || response.status === 403) {
          if (owner() === account) await lockForSession({ state: "signed-out" });
          throw new Error(signIn);
        }
        if (!response.ok) throw new Error("A report could not be sent. It is still on this phone. Contact your safety reviewer for help.");
        await remove(prefix(account) + report.submissionKey);
      }
      status("Incident reports recorded in GeoFields. This did not send an emergency alert.");
    } catch (error) { status(error instanceof TypeError || error.name === "TimeoutError" ? "Sending could not be confirmed. Your incident is still saved. Retry when connected." : error.message); }
    finally {
      busy = false;
      await render();
    }
  });

  window.addEventListener("online", () => void render());
  window.addEventListener("offline", () => void render());
  return { render, drawContext, busy: () => busy };
}
