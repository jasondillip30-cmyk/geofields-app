"use client";

import { AccessGate } from "@/components/layout/access-gate";
import { AdminSettingsView } from "@/components/settings/admin-settings-view";
import { CostVisibilityPanel } from "@/components/settings/cost-visibility-panel";
import { CompanyProfilePanel } from "@/components/settings/company-profile-panel";
import { StepDownPanel } from "@/components/settings/step-down-panel";
import Link from "next/link";

// GF-6 Admin Settings. Middleware maps /settings to settings:manage (Admin only); the API
// re-checks the Admin role in the database on every call.
export default function SettingsPage() {
  return (
    <AccessGate denyBehavior="redirect" permission="settings:manage">
      <div className="mb-6">
        <CompanyProfilePanel />
      </div>
      <AdminSettingsView />
      <div className="mt-6">
        <CostVisibilityPanel />
      </div>
      <div className="mt-6">
        <StepDownPanel />
      </div>
      <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-card">
        <h2 className="font-display text-lg text-ink-900">Plan and trial</h2>
        <p className="mt-1 text-sm text-ink-600">Start a trial, request an invoice, or extend a trial once.</p>
        <Link className="mt-3 inline-block text-sm font-medium text-brand-700 underline" href="/choose-plan">Choose a plan</Link>
      </div>
    </AccessGate>
  );
}
