// Setup checklist for the company of the current session (scoped client only: every count below is forced into
// that company). "Done" comes from real rows; the skip state and the assisted-import request live in the company's
// AppSetting "setup_wizard" row, which exists only for companies made by self-serve creation (so company #1 and
// any company set up by us shows no checklist).
import { prisma } from "@/lib/prisma";
import { requireCompanyId } from "@/lib/db/company-context";
import { readCompanyProfile } from "@/lib/company-setup/profile";
import {
  applySetupAction, buildSetupChecklist, parseSetupWizardState, SETUP_WIZARD_SETTING_KEY,
  type OptionalSetupStep, type SetupAction
} from "@/lib/company-setup/wizard";

async function loadWizardRow() {
  return prisma.appSetting.findFirst({ where: { key: SETUP_WIZARD_SETTING_KEY }, select: { valueJson: true, version: true } });
}

export async function getSetupChecklist() {
  const companyId = requireCompanyId("setup checklist");
  const row = await loadWizardRow();
  if (!row) return { applicable: false as const };
  const state = parseSetupWizardState(row.valueJson);
  const [company, clients, rigs, rateItems, invites, members, reviewers, costSettings] = await Promise.all([
    prisma.company.findFirst({ where: { id: companyId }, select: { name: true, code: true, settingsJson: true } }),
    prisma.client.count(),
    prisma.rig.count(),
    prisma.projectBillingRateItem.count(),
    prisma.userInvite.count(),
    prisma.user.count({ where: { status: "ACTIVE", isActive: true } }),
    prisma.user.count({ where: { status: "ACTIVE", isActive: true, isSafetyReviewer: true } }),
    prisma.costVisibilitySetting.count()
  ]);
  const profile = readCompanyProfile(company?.settingsJson);
  const done: Record<OptionalSetupStep, boolean> = {
    import: state.importRequestedAt !== null,
    client: clients > 0,
    rigs: rigs > 0,
    project_rates: rateItems > 0,
    staff: invites > 0 || members > 1,
    roles_reviewers: reviewers > 0,
    cost_toggle: costSettings > 0
  };
  return {
    applicable: true as const,
    company: { name: company?.name ?? "", code: company?.code ?? "", profile },
    importRequestedAt: state.importRequestedAt,
    ...buildSetupChecklist({ detailsDone: profile !== null, done, state })
  };
}

export class SetupStepError extends Error {
  constructor(message: string, public status: 400 | 404 | 409) { super(message); }
}

/** Skip, resume or (import step only) mark the workbook as sent. Optimistic version check; one retry. */
export async function changeSetupStep(input: { step: OptionalSetupStep; action: SetupAction; actorId: string; now?: Date }) {
  const companyId = requireCompanyId("setup step");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const row = await loadWizardRow();
    if (!row) throw new SetupStepError("This company has no setup checklist.", 404);
    const next = applySetupAction(parseSetupWizardState(row.valueJson), input.step, input.action, input.now ?? new Date());
    const updated = await prisma.appSetting.updateMany({
      where: { companyId, key: SETUP_WIZARD_SETTING_KEY, version: row.version },
      data: { valueJson: JSON.stringify(next), version: row.version + 1, updatedById: input.actorId }
    });
    if (updated.count === 1) return getSetupChecklist();
  }
  throw new SetupStepError("Someone changed the checklist just now. Refresh.", 409);
}
