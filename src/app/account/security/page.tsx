"use client";

// Spec 3.1: authenticator-app 2FA for the signed-in person. Admins and Managers without it are sent here
// (enrollment-only session) and can reach nothing else until it is set up. The secret and the recovery codes are
// shown once, in this browser only.
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { safeNextPath } from "@/lib/auth/safe-next-path";
import { PRODUCT_NAME } from "@/lib/brand";

type Status = { enrolled: boolean; required: boolean; recoveryCodesRemaining: number; enrollmentRequired: boolean };
type Pending = { ticket: string; secret: string; otpauthUri: string };

const inputClass = "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 outline-none ring-brand-300 focus:ring";
const buttonClass = "rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60";

async function post(path: string, body: unknown = {}) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, payload };
}

export default function AccountSecurityPage() {
  const router = useRouter();
  const [status, setStatus] = useState<Status | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/account/2fa", { credentials: "include", cache: "no-store" });
    if (response.status === 401) {
      router.push("/login?next=%2Faccount%2Fsecurity");
      return;
    }
    if (response.ok) setStatus(await response.json());
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try { await action(); } finally { setBusy(false); }
  }

  const start = () => run(async () => {
    const r = await post("/api/account/2fa/enroll");
    if (r.payload.code === "EMAIL_VERIFICATION_REQUIRED") {
      // Proof of the mailbox comes first (Sentinel must-fix 3): send a code, then the verification page.
      await post("/api/auth/verify-email/resend");
      router.push(safeNextPath(r.payload.next) ?? "/verify-email");
      return;
    }
    if (!r.ok) { setError(r.payload.message || "Could not start setup."); await load(); return; }
    setPending(r.payload as Pending);
    setCode("");
  });

  const confirm = () => run(async () => {
    if (!pending) return;
    const r = await post("/api/account/2fa/confirm", { ticket: pending.ticket, code });
    if (!r.ok) { setError(r.payload.message || "That code is not valid or has expired."); return; }
    setPending(null);
    setCode("");
    setCodes(r.payload.recoveryCodes as string[]);
    await load();
  });

  const regenerate = () => run(async () => {
    const r = await post("/api/account/2fa/recovery-codes", { code });
    if (!r.ok) { setError(r.payload.message || "Could not create new codes."); return; }
    setCode("");
    setCodes(r.payload.recoveryCodes as string[]);
    await load();
  });

  const disable = () => run(async () => {
    const r = await post("/api/account/2fa/disable", { code });
    if (!r.ok) { setError(r.payload.message || "Could not turn it off."); return; }
    setCode("");
    await load();
  });

  const signOut = () => run(async () => {
    await post("/api/auth/logout");
    router.push("/login");
    router.refresh();
  });

  const finish = () => {
    setCodes(null);
    // Create-company sends a new Admin here first, with ?next=/setup (the setup wizard).
    router.push(safeNextPath(new URLSearchParams(window.location.search).get("next")) ?? "/");
    router.refresh();
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-app-gradient px-4">
      <section className="w-full max-w-lg space-y-4 rounded-2xl border border-white/80 bg-white/90 p-6 text-sm text-ink-700 shadow-card">
        <h1 className="font-display text-2xl text-ink-900">Two-step verification</h1>
        {status?.enrollmentRequired && !codes && (
          <p className="rounded-lg bg-amber-50 p-3 text-amber-900">
            Admins and Managers must use an authenticator app. Set it up to continue.
          </p>
        )}

        {codes && (
          <div className="space-y-3">
            <p>Save these recovery codes somewhere safe. Each works once, and they are shown only now.</p>
            <ul className="grid grid-cols-2 gap-2 font-mono">
              {codes.map((c) => <li key={c} className="rounded bg-slate-100 px-2 py-1">{c}</li>)}
            </ul>
            <button type="button" className={buttonClass} onClick={finish}>I saved them, continue</button>
          </div>
        )}

        {!codes && status && !status.enrolled && !pending && (
          <div className="space-y-3">
            <p>Use an authenticator app (for example Google Authenticator or Microsoft Authenticator) for a 6-digit code at sign-in.</p>
            <button type="button" className={buttonClass} disabled={busy} onClick={start}>Set up authenticator app</button>
          </div>
        )}

        {!codes && pending && (
          <div className="space-y-3">
            {/* No QR code yet: the repo has no QR encoder (jsqr only decodes) and adding one needs Jason's approval.
                Manual entry: the key, the issuer and the time-based type are all an app needs. */}
            <p>In your authenticator app, choose to enter a setup key, then use:</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-ink-600">Account</dt><dd>{PRODUCT_NAME}</dd>
              <dt className="text-ink-600">Key</dt>
              <dd className="break-all rounded bg-slate-100 px-2 py-1 font-mono" data-testid="totp-secret">{groupKey(pending.secret)}</dd>
              <dt className="text-ink-600">Type</dt><dd>Time-based</dd>
            </dl>
            <button type="button" className="text-sm text-brand-700 underline" onClick={() => void navigator.clipboard?.writeText(pending.secret)}>Copy key</button>
            <p>On this phone you can instead <a className="text-brand-700 underline" href={pending.otpauthUri}>open it in your authenticator app</a>.</p>
            <label className="block">
              Then enter the 6-digit code it shows
              <input className={inputClass} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <button type="button" className={buttonClass} disabled={busy} onClick={confirm}>Confirm</button>
          </div>
        )}

        {!codes && status?.enrolled && (
          <div className="space-y-3">
            <p>Authenticator app is on. Recovery codes left: {status.recoveryCodesRemaining}.</p>
            <label className="block">
              Current 6-digit code (needed to change anything here)
              <input className={inputClass} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={buttonClass} disabled={busy} onClick={regenerate}>New recovery codes</button>
              {!status.required && <button type="button" className={buttonClass} disabled={busy} onClick={disable}>Turn off</button>}
            </div>
            {status.required && <p className="text-ink-600">Admins and Managers cannot turn it off.</p>}
          </div>
        )}

        {error && <p className="text-red-700">{error}</p>}
        <button type="button" className="text-ink-600 underline" disabled={busy} onClick={signOut}>Sign out</button>
      </section>
    </main>
  );
}

/** Setup key in groups of four for reading and typing (apps ignore the spaces). */
function groupKey(secret: string) {
  return secret.replace(/(.{4})(?=.)/g, "$1 ");
}
