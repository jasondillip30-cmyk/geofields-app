"use client";

import { AccessGate } from "@/components/layout/access-gate";
import { AdminSettingsView } from "@/components/settings/admin-settings-view";
import { CostVisibilityPanel } from "@/components/settings/cost-visibility-panel";

// GF-6 Admin Settings. Middleware maps /settings to settings:manage (Admin only); the API
// re-checks the Admin role in the database on every call.
export default function SettingsPage() {
  return (
    <AccessGate denyBehavior="redirect" permission="settings:manage">
      <AdminSettingsView />
      <div className="mt-6">
        <CostVisibilityPanel />
      </div>
    </AccessGate>
  );
}
