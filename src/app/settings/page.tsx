import { AccessGate } from "@/components/layout/access-gate";
import { AdminSettingsView } from "@/components/settings/admin-settings-view";
import { CostVisibilityPanel } from "@/components/settings/cost-visibility-panel";
import { CompanyProfilePanel } from "@/components/settings/company-profile-panel";
import { StepDownPanel } from "@/components/settings/step-down-panel";
import { PlanSettingsCard } from "@/components/plans/plan-settings-card";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";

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
      {isCompanyPlansEnabled() ? <PlanSettingsCard /> : null}
    </AccessGate>
  );
}
