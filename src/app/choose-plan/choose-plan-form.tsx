"use client";

// Choose a plan (ENABLE_COMPANY_PLANS). Self-serve 30-day no-card trial on Starter and Professional.
// Business/Enterprise: Book a demo. Pay is "Request invoice" (no processor).
import { useCallback, useEffect, useState } from "react";

import { AccessGate } from "@/components/layout/access-gate";

type CatalogPlan = {
  code: string;
  name: string;
  monthlyUsd: number;
  annualUsd: number;
  rigRange: { min: number; max: number | null };
  rigCap: number | null;
  contactUs: boolean;
  selfServeTrial: boolean;
};

type Payload = {
  access: { kind: string; reason?: string; endsAt?: string };
  daysLeft: number | null;
  countdownVisible: boolean;
  catalog: CatalogPlan[];
  plan: { lockedReason?: string | null };
};

const btn = "rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60";
const secondary = "rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-ink-700 hover:bg-slate-50 disabled:opacity-60";

export function ChoosePlanForm() {
  return (
    <AccessGate denyBehavior="redirect" permission="settings:manage">
      <ChoosePlanBody />
    </AccessGate>
  );
}

function ChoosePlanBody() {
  const [data, setData] = useState<Payload | null>(null);
  const [missing, setMissing] = useState(false);
  const [interval, setInterval] = useState<"monthly" | "annual">("monthly");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const res = await fetch("/api/plans", { credentials: "include", cache: "no-store" });
    if (res.status === 404) {
      setMissing(true);
      return;
    }
    if (!res.ok) {
      setMessage("Could not load plans.");
      return;
    }
    const json = (await res.json()) as { data: Payload };
    setData(json.data);
    setMissing(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function post(path: string, body: unknown, key: string) {
    setBusy(key);
    setMessage("");
    try {
      const res = await fetch(path, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(payload.message || "That did not work.");
        return;
      }
      if (payload.data?.message) setMessage(payload.data.message);
      await load();
    } finally {
      setBusy("");
    }
  }

  if (missing) return <p className="text-sm text-ink-700">Plans are not available right now.</p>;
  if (!data) return <p className="text-sm text-ink-600">Loading plans...</p>;

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="font-display text-2xl text-ink-900">Choose a plan</h1>
      {data.access.kind === "pilot" ? (
        <p className="mt-2 inline-flex items-center rounded-full bg-brand-50 px-3 py-1 text-sm font-medium text-brand-800">
          Pilot{data.access.endsAt ? ` until ${new Date(data.access.endsAt).toLocaleDateString()}` : ""}
        </p>
      ) : null}
      <p className="mt-2 text-sm text-ink-600">
        Setup is free until you start a 30-day trial (no card). Prices are in USD. Annual prepay is 15% off.
        {data.countdownVisible && data.daysLeft != null ? ` Your trial has ${data.daysLeft} day${data.daysLeft === 1 ? "" : "s"} left.` : null}
        {data.access.kind === "read_only" ? (data.access.reason === "payment_lapsed" ? " This company is read-only because payment has lapsed. Viewing and exports still work." : " Your trial has ended and the company is read-only. Viewing and exports still work.") : null}
        {data.access.kind === "choose_plan" ? " The complimentary pilot has ended. Choose a plan to continue." : null}
        {data.access.kind === "pilot" ? " This company is on the complimentary pilot (no rig cap and no trial countdown)." : null}
        {data.access.kind === "paid" ? " This company is marked paid." : null}
      </p>
      <div className="mt-4 flex gap-2">
        <button type="button" className={interval === "monthly" ? btn : secondary} onClick={() => setInterval("monthly")}>Monthly</button>
        <button type="button" className={interval === "annual" ? btn : secondary} onClick={() => setInterval("annual")}>Annual (15% off)</button>
      </div>
      {message && <p className="mt-3 text-sm text-ink-800">{message}</p>}
      <div className="mt-6 grid gap-4 md:grid-cols-2">
        {data.catalog.map((plan) => {
          const price = interval === "annual" ? plan.annualUsd : plan.monthlyUsd;
          const period = interval === "annual" ? "year" : "month";
          const rigs = plan.rigRange.max ? `${plan.rigRange.min}–${plan.rigRange.max} rigs` : `${plan.rigRange.min}+ rigs`;
          return (
            <section key={plan.code} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-card">
              <h2 className="font-display text-xl text-ink-900">{plan.name}</h2>
              <p className="mt-1 text-sm text-ink-600">{rigs}{plan.contactUs ? " · from " : " · "}${price.toLocaleString("en-US")} / {period}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {data.plan.lockedReason === "NON_PAYMENT" || data.access.kind === "pilot" || data.access.kind === "paid" ? null : plan.selfServeTrial ? (
                  <button type="button" className={btn} disabled={Boolean(busy)} onClick={() => void post("/api/plans/start-trial", { planCode: plan.code, interval }, plan.code)}>
                    Start 30-day trial
                  </button>
                ) : (
                  <a className={secondary} href="mailto:billing@example.invalid?subject=Book%20a%20demo">Book a demo / guided pilot</a>
                )}
                <button type="button" className={secondary} disabled={Boolean(busy)} onClick={() => void post("/api/plans/request-invoice", { planCode: plan.code, interval }, `inv-${plan.code}`)}>
                  Request invoice
                </button>
              </div>
              <p className="mt-2 text-xs text-ink-500">Request invoice does not take payment. We will contact you.</p>
            </section>
          );
        })}
      </div>
    </div>
  );
}
