// Setup wizard after "Create a company" (Jason, Dec 5). Pure: the step list, the stored skip state and how the
// checklist is put together. Company details come first and cannot be skipped (they are required by
// POST /api/companies). The optional steps follow the app's own order: (a) import a workbook, OR (b) step by step:
// first client, rigs, first project with billing rates, invite staff, roles and safety reviewers, the cost toggle.
// "Done" is derived from real rows where it can be (src/lib/company-setup/server.ts); only skips, and the one step
// with no row to look at (the assisted import), are stored, in AppSetting "setup_wizard" of that company.
// Skipping never blocks anything: the wizard and the checklist only link to the normal pages.

export const SETUP_WIZARD_SETTING_KEY = "setup_wizard";

export const OPTIONAL_SETUP_STEPS = ["import", "client", "rigs", "project_rates", "staff", "roles_reviewers", "cost_toggle"] as const;
export type OptionalSetupStep = (typeof OPTIONAL_SETUP_STEPS)[number];
export type SetupStepKey = "details" | OptionalSetupStep;

export const SETUP_STEP_INFO: Record<SetupStepKey, { label: string; hint: string; href: string; path: "required" | "import" | "manual" }> = {
  details: { label: "Company details", hint: "Name, country, currency and time zone.", href: "/setup", path: "required" },
  import: {
    label: "Import your Excel workbook",
    hint: "Send your filled-in workbook and we load clients, rigs, projects and rates for you. You can also set things up yourself below.",
    href: "/setup#import", path: "import"
  },
  client: { label: "Add your first client", hint: "The company you drill for.", href: "/clients/setup", path: "manual" },
  rigs: { label: "Add your rigs", hint: "Each rig you run.", href: "/rigs/setup", path: "manual" },
  project_rates: { label: "Add your first project and its billing rates", hint: "A project for a client, with at least one rate (metres, hours, setup, standby...).", href: "/projects/setup", path: "manual" },
  staff: { label: "Invite your staff", hint: "Send invites from Employees.", href: "/employees", path: "manual" },
  roles_reviewers: { label: "Pick roles and safety reviewers", hint: "Give Managers or Admins safety reviewer access.", href: "/employees", path: "manual" },
  cost_toggle: { label: "Choose who sees costs", hint: "Turn cost visibility on or off per role.", href: "/settings", path: "manual" }
};

export type SetupWizardState = { v: 1; skipped: OptionalSetupStep[]; importRequestedAt: string | null };

export const EMPTY_SETUP_WIZARD_STATE: SetupWizardState = { v: 1, skipped: [], importRequestedAt: null };

export const isOptionalSetupStep = (value: unknown): value is OptionalSetupStep =>
  typeof value === "string" && (OPTIONAL_SETUP_STEPS as readonly string[]).includes(value);

export function parseSetupWizardState(valueJson: string | null | undefined): SetupWizardState {
  try {
    const raw = JSON.parse(valueJson || "{}") as Partial<SetupWizardState>;
    const skipped = Array.isArray(raw.skipped) ? [...new Set(raw.skipped.filter(isOptionalSetupStep))] : [];
    return { v: 1, skipped, importRequestedAt: typeof raw.importRequestedAt === "string" ? raw.importRequestedAt : null };
  } catch {
    return { ...EMPTY_SETUP_WIZARD_STATE };
  }
}

export type SetupAction = "skip" | "resume" | "import_requested";

/** Applies one wizard action. `details` can never be skipped (the caller answers 400). */
export function applySetupAction(state: SetupWizardState, step: OptionalSetupStep, action: SetupAction, now: Date): SetupWizardState {
  const skipped = new Set(state.skipped);
  if (action === "skip") skipped.add(step);
  if (action === "resume") skipped.delete(step);
  const importRequestedAt = action === "import_requested" && step === "import" ? (state.importRequestedAt ?? now.toISOString()) : state.importRequestedAt;
  if (action === "import_requested") skipped.delete("import");
  return { v: 1, skipped: OPTIONAL_SETUP_STEPS.filter((s) => skipped.has(s)), importRequestedAt };
}

export type SetupChecklistStep = { key: SetupStepKey; label: string; hint: string; href: string; path: "required" | "import" | "manual"; optional: boolean; done: boolean; skipped: boolean };

export function buildSetupChecklist(input: { detailsDone: boolean; done: Record<OptionalSetupStep, boolean>; state: SetupWizardState }) {
  const steps: SetupChecklistStep[] = [
    { key: "details", ...SETUP_STEP_INFO.details, optional: false, done: input.detailsDone, skipped: false },
    ...OPTIONAL_SETUP_STEPS.map((key) => ({
      key, ...SETUP_STEP_INFO[key], optional: true,
      done: input.done[key],
      skipped: !input.done[key] && input.state.skipped.includes(key)
    }))
  ];
  const left = steps.filter((s) => !s.done && !s.skipped).map((s) => s.key);
  return { steps, left, complete: left.length === 0, doneCount: steps.filter((s) => s.done).length, total: steps.length };
}
