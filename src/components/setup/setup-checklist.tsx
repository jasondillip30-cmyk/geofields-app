"use client";

// Setup wizard and dashboard checklist (post-launch item 3, Jason Dec 5). Talks only to /api/company-setup
// (Admin, company of the session). Every optional step has Skip and Resume; skipping never blocks anything, the
// steps only link to the normal pages. A company without a checklist (company #1) renders nothing.
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { useRole } from "@/components/layout/role-provider";
import { Card } from "@/components/ui/card";

type Step = { key: string; label: string; hint: string; href: string; path: "required" | "import" | "manual"; optional: boolean; done: boolean; skipped: boolean };
type Profile = { country: string; defaultCurrency: string; timezone: string; registrationNumber: string | null; tin: string | null } | null;
type Checklist =
  | { applicable: false }
  | { applicable: true; company: { name: string; code: string; profile: Profile }; importRequestedAt: string | null; steps: Step[]; left: string[]; complete: boolean; doneCount: number; total: number };

const buttonClass = "rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-ink-700 hover:bg-slate-50 disabled:opacity-60";
const primaryClass = "rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-60";

export function useSetupChecklist(enabled: boolean) {
  const [data, setData] = useState<Checklist | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!enabled) return;
    const response = await fetch("/api/company-setup", { credentials: "include", cache: "no-store" }).catch(() => null);
    if (!response || !response.ok) { setData({ applicable: false }); return; }
    setData(((await response.json()) as { data: Checklist }).data);
  }, [enabled]);
  useEffect(() => { void load(); }, [load]);
  const act = useCallback(async (step: string, action: "skip" | "resume" | "import_requested") => {
    setBusy(step);
    setError("");
    try {
      const response = await fetch("/api/company-setup", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ step, action })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return setError(payload.message || "Could not save. Try again.");
      setData(payload.data as Checklist);
    } finally {
      setBusy(null);
    }
  }, []);
  return { data, error, busy, act, reload: load };
}

function StepRow({ step, busy, onAct }: { step: Step; busy: boolean; onAct: (action: "skip" | "resume" | "import_requested") => void }) {
  const state = step.done ? "Done" : step.skipped ? "Skipped" : step.optional ? "To do" : "Required";
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2" data-step={step.key}>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-ink-900">{step.label} <span className="ml-1 text-xs font-normal text-slate-500">· {state}</span></p>
        <p className="text-xs text-ink-600">{step.hint}</p>
      </div>
      <div className="flex gap-2">
        {!step.done && step.key === "import" && !step.skipped && (
          <button type="button" className={primaryClass} disabled={busy} onClick={() => onAct("import_requested")}>I have sent my workbook</button>
        )}
        {!step.done && step.key !== "import" && step.optional && !step.skipped && <Link className={primaryClass} href={step.href}>Start</Link>}
        {step.optional && !step.done && !step.skipped && <button type="button" className={buttonClass} disabled={busy} onClick={() => onAct("skip")}>Skip</button>}
        {step.optional && step.skipped && <button type="button" className={buttonClass} disabled={busy} onClick={() => onAct("resume")}>Resume</button>}
      </div>
    </li>
  );
}

/** The full wizard on /setup: details first (required, filled in at creation), then the two optional paths. */
export function SetupWizard() {
  const { data, error, busy, act } = useSetupChecklist(true);
  if (!data) return <p className="text-sm text-ink-600">Loading your setup...</p>;
  if (!data.applicable) return <Card title="Setup"><p className="text-sm text-ink-700">There is no setup checklist for this company.</p></Card>;
  const by = (path: Step["path"]) => data.steps.filter((s) => s.path === path);
  const profile = data.company.profile;
  return (
    <div className="gf-page-stack">
      <Card title={`Set up ${data.company.name}`} subtitle={`${data.doneCount} of ${data.total} done${data.complete ? " · all set" : ""}. You can skip any optional step and come back from the dashboard. When you are ready for live work, choose a plan.`}>
        {by("required").map((s) => (
          <div key={s.key} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <p className="font-semibold text-ink-900">1. {s.label} · {s.done ? "Done" : "Required"}</p>
            {profile ? (
              <p className="text-xs text-ink-600">
                {profile.country} · {profile.defaultCurrency} · {profile.timezone}
                {profile.registrationNumber ? ` · Reg. ${profile.registrationNumber}` : ""}{profile.tin ? ` · TIN ${profile.tin}` : ""} · code {data.company.code}
              </p>
            ) : <p className="text-xs text-red-700">Company details are missing. They are required before anything else.</p>}
          </div>
        ))}
      </Card>
      <Card title="2a. Import your Excel workbook" subtitle="Fastest if you already keep clients, rigs, projects and rates in Excel.">
        <ul id="import" className="space-y-2">{by("import").map((s) => <StepRow key={s.key} step={s} busy={busy === s.key} onAct={(a) => void act(s.key, a)} />)}</ul>
      </Card>
      <Card title="2b. Or set up step by step" subtitle="In the order the app works: client, rigs, project and rates, staff, roles and reviewers, costs.">
        <ul className="space-y-2">{by("manual").map((s) => <StepRow key={s.key} step={s} busy={busy === s.key} onAct={(a) => void act(s.key, a)} />)}</ul>
      </Card>
      {error && <p className="text-sm text-red-700">{error}</p>}
      <Link href="/" className="text-sm text-ink-600 underline">Go to the dashboard</Link>
    </div>
  );
}

/** Dashboard card for Admins of a self-serve company while steps are left; hidden once everything is done or skipped. */
export function SetupChecklistCard() {
  const { role } = useRole();
  const { data, error, busy, act } = useSetupChecklist(role === "ADMIN");
  if (!data || !data.applicable) return null;
  const optional = data.steps.filter((s) => s.optional);
  const skipped = optional.filter((s) => s.skipped);
  if (data.complete && skipped.length === 0) return null;
  return (
    <Card title="Finish setting up" subtitle={`${data.doneCount} of ${data.total} done, ${data.left.length} left${skipped.length ? `, ${skipped.length} skipped` : ""}.`} action={<Link className={primaryClass} href="/setup">Continue setup</Link>}>
      <ul className="space-y-2">
        {optional.filter((s) => !s.done).map((s) => <StepRow key={s.key} step={s} busy={busy === s.key} onAct={(a) => void act(s.key, a)} />)}
        <p className="mt-3 text-sm"><Link className={primaryClass} href="/choose-plan">Choose a plan</Link></p>
      </ul>
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </Card>
  );
}
