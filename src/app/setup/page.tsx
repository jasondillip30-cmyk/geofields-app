"use client";

import { AccessGate } from "@/components/layout/access-gate";
import { SetupWizard } from "@/components/setup/setup-checklist";

// Setup wizard after "Create a company" (post-launch item 3). Middleware maps /setup to settings:manage (Admin);
// /api/company-setup re-checks the role in the database.
export default function SetupPage() {
  return (
    <AccessGate denyBehavior="redirect" permission="settings:manage">
      <SetupWizard />
    </AccessGate>
  );
}
