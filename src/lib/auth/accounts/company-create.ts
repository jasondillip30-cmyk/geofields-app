// Self-serve "Create a company" (spec multi-company.md 3.3 item 5 and 3.6; post-launch item 3, Jason Dec 5).
// Account-level work, like joining.ts: the company does not exist yet and the caller may be signed in to another
// company, so the rows are written with the unscoped client in ONE transaction, every tenant row naming the new
// company explicitly, inside runAsNewCompany(newId) (the caller's current company context is left, so nothing of it
// can be reached from here). In that transaction:
//   1. the account row is locked (an UPDATE of the row, held to commit), so two parallel creations by one account queue, and the
//      per-account name rule is checked again under the lock;
//   2. Company (status NEW_COMPANY_INITIAL_STATUS, details in settingsJson.profile, a generated code);
//   3. the creator's ACTIVE ADMIN membership of that company only (spec 3.3 item 5: the creator is the first Admin);
//   4. AuditLog "company_created" in the new company, and the wizard's AppSetting row (empty skip state);
//   5. AccountEvent "company_created".
// Nothing is copied from any other company (no seed data, no roles beyond the global Role lookup). Rules checked
// before the transaction: verified email, not disabled, valid details, name not already used by a company this
// account belongs to, and the creation throttle (cc:/cci:, 1 day). The caller then switches the session in through
// the normal switchCompany (new LoginSession, current counters).
import { randomBytes } from "node:crypto";
import { Prisma, type UserRole } from "@prisma/client";

import { MEMBERSHIP_NO_PASSWORD } from "@/lib/auth/accounts/joining";
import { recordAccountEvent } from "@/lib/auth/accounts/events";
import {
  companyCodeFromName, companyNameKey, companySettingsJsonWithProfile, NEW_COMPANY_INITIAL_STATUS, parseCompanyDetails,
  readCompanyProfile, type CompanyDetailsInput, type CompanyProfile
} from "@/lib/company-setup/profile";
import { EMPTY_SETUP_WIZARD_STATE, SETUP_WIZARD_SETTING_KEY } from "@/lib/company-setup/wizard";
import { requireCompanyId, runAsNewCompany } from "@/lib/db/company-context";
import { COMPANY_CREATE_THROTTLED_MESSAGE, companyCreateThrottleKeys, reserveCompanyCreate } from "@/lib/db/login-throttle";
import { unscopedPrisma } from "@/lib/db/unscoped";

export type CreateCompanyResult =
  | { ok: true; companyId: string; membershipId: string; companyName: string }
  | { ok: false; status: 400 | 401 | 403 | 409 | 429; message: string; code?: string; errors?: Record<string, string> };

export const DUPLICATE_NAME_MESSAGE = "You already belong to a company with this name. Choose another name.";

class DuplicateNameError extends Error {}

/** Names of the companies this account belongs to (any membership that is not REMOVED). */
async function accountCompanyNameKeys(db: Pick<Prisma.TransactionClient, "user">, accountId: string) {
  const rows = await db.user.findMany({ where: { accountId, status: { not: "REMOVED" } }, select: { company: { select: { name: true } } } });
  return new Set(rows.map((r) => companyNameKey(r.company.name)));
}

function newCompanyId() {
  return "cmp_" + randomBytes(12).toString("hex");
}

async function insertCompany(accountId: string, account: { email: string; firstName: string; surname: string }, details: CompanyDetailsInput, ip: string | null | undefined) {
  const companyId = newCompanyId();
  const code = companyCodeFromName(details.name, randomBytes(4).toString("hex").slice(0, 5));
  const fullName = `${account.firstName} ${account.surname}`.trim();
  return runAsNewCompany(companyId, () => unscopedPrisma.$transaction(async (tx) => {
    // Row lock on the account (an UPDATE holds it to commit): parallel creations by one account queue here.
    await tx.account.update({ where: { id: accountId }, data: { updatedAt: new Date() }, select: { id: true } });
    if ((await accountCompanyNameKeys(tx, accountId)).has(companyNameKey(details.name))) throw new DuplicateNameError();
    const { name, ...profile } = details;
    await tx.company.create({
      data: { id: companyId, name, code, status: NEW_COMPANY_INITIAL_STATUS, blobPrefix: `c/${companyId}/`, settingsJson: companySettingsJsonWithProfile(profile) }
    });
    const roleRef = await tx.role.findUnique({ where: { name: "ADMIN" }, select: { id: true } });
    const membership = await tx.user.create({
      data: {
        companyId, accountId, email: account.email, fullName, passwordHash: MEMBERSHIP_NO_PASSWORD,
        role: "ADMIN", roleId: roleRef?.id ?? null, status: "ACTIVE", isActive: true
      },
      select: { id: true }
    });
    await tx.auditLog.create({
      data: {
        companyId, module: "company", entityType: "company", entityId: companyId, action: "company_created",
        description: `${fullName} created ${name} and is its first Admin.`,
        afterValueJson: JSON.stringify({ name, code, status: NEW_COMPANY_INITIAL_STATUS, ...profile, adminMembershipId: membership.id }),
        actorId: membership.id, actorName: fullName, actorRole: "ADMIN"
      }
    });
    await tx.appSetting.create({ data: { companyId, key: SETUP_WIZARD_SETTING_KEY, valueJson: JSON.stringify(EMPTY_SETUP_WIZARD_STATE), updatedById: membership.id } });
    await recordAccountEvent(accountId, "company_created", { ip, details: { companyId }, db: tx });
    return { companyId, membershipId: membership.id, companyName: name };
  }));
}

export async function createCompanyForAccount(input: { accountId: string; body: unknown; ip?: string | null }): Promise<CreateCompanyResult> {
  const parsed = parseCompanyDetails(input.body);
  if (!parsed.ok) return { ok: false, status: 400, message: "Check the highlighted company details.", errors: parsed.errors };
  const account = await unscopedPrisma.account.findUnique({
    where: { id: input.accountId },
    select: { id: true, email: true, firstName: true, surname: true, emailVerifiedAt: true, disabledAt: true }
  });
  if (!account || account.disabledAt) return { ok: false, status: 401, message: "Unauthorized" };
  if (!account.emailVerifiedAt) return { ok: false, status: 403, message: "Verify your email address first.", code: "EMAIL_VERIFICATION_REQUIRED" };
  if ((await accountCompanyNameKeys(unscopedPrisma, account.id)).has(companyNameKey(parsed.value.name))) {
    return { ok: false, status: 409, message: DUPLICATE_NAME_MESSAGE, errors: { name: DUPLICATE_NAME_MESSAGE } };
  }
  if (!(await reserveCompanyCreate(companyCreateThrottleKeys({ accountId: account.id, ip: input.ip })))) {
    return { ok: false, status: 429, message: COMPANY_CREATE_THROTTLED_MESSAGE };
  }
  for (let attempt = 1; ; attempt += 1) {
    try {
      return { ok: true, ...(await insertCompany(account.id, account, parsed.value, input.ip)) };
    } catch (error) {
      if (error instanceof DuplicateNameError) return { ok: false, status: 409, message: DUPLICATE_NAME_MESSAGE, errors: { name: DUPLICATE_NAME_MESSAGE } };
      // A generated code (or id) that is already taken: try again with a new suffix.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && attempt < 3) continue;
      throw error;
    }
  }
}


/**
 * An Admin of the current company edits its details (Frankie, Dec 5). The company id comes only from the session
 * context (requireCompanyId), never from the body, so this cannot write another company. Company is a read-only
 * global model on the scoped client, so the write uses the unscoped client with `where: { id: companyId }`.
 * Name uniqueness: the create rule applied to every current ACTIVE Admin of this company (including the actor) —
 * the new name must not match another company any of those accounts still belongs to. The company code is not
 * changed. settingsJson is merged so other keys are kept. AuditLog company_profile_updated holds before/after
 * details only (no secrets).
 */
export type UpdateCompanyProfileResult =
  | { ok: true; name: string; code: string; profile: CompanyProfile }
  | { ok: false; status: 400 | 409; message: string; errors?: Record<string, string> };

async function nameTakenForCompanyAdmins(db: Pick<Prisma.TransactionClient, "user">, companyId: string, name: string) {
  const key = companyNameKey(name);
  const admins = await db.user.findMany({
    where: { companyId, role: "ADMIN", status: "ACTIVE", isActive: true, accountId: { not: null } },
    select: { accountId: true }
  });
  const accountIds = [...new Set(admins.map((row) => row.accountId).filter((id): id is string => Boolean(id)))];
  if (accountIds.length === 0) return false;
  const rows = await db.user.findMany({
    where: { accountId: { in: accountIds }, status: { not: "REMOVED" }, companyId: { not: companyId } },
    select: { company: { select: { id: true, name: true } } }
  });
  return rows.some((row) => row.company.id !== companyId && companyNameKey(row.company.name) === key);
}

export async function updateCompanyProfile(input: { actor: { id: string; name: string; role: UserRole }; body: unknown }): Promise<UpdateCompanyProfileResult> {
  const companyId = requireCompanyId("update company profile");
  const existing = await unscopedPrisma.company.findUnique({ where: { id: companyId }, select: { name: true } });
  const parsed = parseCompanyDetails(input.body, { currentName: existing?.name });
  if (!parsed.ok) return { ok: false, status: 400, message: "Check the highlighted company details.", errors: parsed.errors };
  try {
    return await unscopedPrisma.$transaction(async (tx) => {
      const current = await tx.company.findUnique({ where: { id: companyId }, select: { id: true, name: true, code: true, settingsJson: true } });
      if (!current || current.id !== companyId) throw new Error("Company not found in this session.");
      if (await nameTakenForCompanyAdmins(tx, companyId, parsed.value.name)) throw new DuplicateNameError();
      const { name, ...profile } = parsed.value;
      const before = { name: current.name, ...(readCompanyProfile(current.settingsJson) ?? {}) };
      await tx.company.update({
        where: { id: companyId },
        data: { name, settingsJson: companySettingsJsonWithProfile(profile, current.settingsJson) }
      });
      await tx.auditLog.create({
        data: {
          companyId, module: "company", entityType: "company", entityId: companyId, action: "company_profile_updated",
          description: `${input.actor.name} updated the company details.`,
          beforeValueJson: JSON.stringify(before), afterValueJson: JSON.stringify({ name, ...profile }),
          actorId: input.actor.id, actorName: input.actor.name, actorRole: input.actor.role
        }
      });
      return { ok: true as const, name, code: current.code, profile };
    });
  } catch (error) {
    if (error instanceof DuplicateNameError) return { ok: false, status: 409, message: DUPLICATE_NAME_MESSAGE, errors: { name: DUPLICATE_NAME_MESSAGE } };
    throw error;
  }
}
