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
      {/* One card width for the whole page (the gf-page-narrow column) and one 24px gap between sections. */}
      <div className="gf-page-stack gf-page-narrow">
        <CompanyProfilePanel />
        <AdminSettingsView />
        <CostVisibilityPanel />
        <StepDownPanel />
        {isCompanyPlansEnabled() ? <PlanSettingsCard /> : null}
      </div>
    </AccessGate>
  );
}
