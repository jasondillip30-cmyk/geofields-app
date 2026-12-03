// Accounts backfill (spec multi-company.md section 5 step 6a, section 10 item 2). Shared by
// scripts/preflight-accounts.ts (read-only) and scripts/backfill-accounts.ts (writes), and by the tests.
// - Pre-flight: users grouped by lower(btrim(email)) across ALL companies; any group with more than one row
//   stops the backfill (the script never merges or guesses; a human resolves it first). Also blocking: a
//   missing/empty email, or a full name that does not split into a first name and a surname.
//   Output is counts and user ids only, never emails.
// - Backfill: per user without an account (active users first), create the Account for its normalised email
//   (bcrypt hash copied unchanged; firstName = first word, surname = the rest; phone copied; emailVerifiedAt
//   left null), then set User.accountId. An inactive user gets a DISABLED account with no usable password.
//   Each User row stays the membership with the same id, role, active flag and fullName. Idempotent, batched.
import type { Prisma, PrismaClient } from "@prisma/client";

export const normaliseEmail = (email: string | null | undefined) => (email ?? "").trim().toLowerCase();

export function splitFullName(fullName: string): { firstName: string; surname: string } | null {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  return { firstName: parts[0], surname: parts.slice(1).join(" ") };
}

export type PreflightReport = {
  users: number;
  alreadyLinked: number;
  duplicateGroups: Array<{ userIds: string[] }>;
  missingEmail: string[];
  unsplittableName: string[];
  blocking: boolean;
};

export async function preflightAccounts(db: PrismaClient): Promise<PreflightReport> {
  const users = await db.user.findMany({ select: { id: true, email: true, fullName: true, accountId: true }, orderBy: { id: "asc" } });
  const groups = new Map<string, string[]>();
  const missingEmail: string[] = [];
  const unsplittableName: string[] = [];
  for (const u of users) {
    const email = normaliseEmail(u.email);
    if (!email) missingEmail.push(u.id);
    else groups.set(email, [...(groups.get(email) ?? []), u.id]);
    if (!u.accountId && !splitFullName(u.fullName)) unsplittableName.push(u.id);
  }
  const duplicateGroups = [...groups.values()].filter((ids) => ids.length > 1).map((userIds) => ({ userIds }));
  return {
    users: users.length,
    alreadyLinked: users.filter((u) => u.accountId).length,
    duplicateGroups,
    missingEmail,
    unsplittableName,
    blocking: duplicateGroups.length > 0 || missingEmail.length > 0 || unsplittableName.length > 0
  };
}

export type BackfillResult = { accountsCreated: number; membershipsLinked: number; disabledAccounts: number };

export async function backfillAccounts(db: PrismaClient, options: { batchSize?: number } = {}): Promise<BackfillResult> {
  const preflight = await preflightAccounts(db);
  if (preflight.blocking) {
    throw new Error(`Backfill refused: pre-flight found ${preflight.duplicateGroups.length} duplicate email group(s), ${preflight.missingEmail.length} missing email(s), ${preflight.unsplittableName.length} unsplittable name(s). Run scripts/preflight-accounts.ts and resolve them first.`);
  }
  const beforePerCompany = await membershipCounts(db);
  const batchSize = options.batchSize ?? 200;
  const result: BackfillResult = { accountsCreated: 0, membershipsLinked: 0, disabledAccounts: 0 };
  for (;;) {
    // Active users first, so a person's account is never created disabled from an old inactive row.
    const batch = await db.user.findMany({
      where: { accountId: null },
      orderBy: [{ isActive: "desc" }, { id: "asc" }],
      take: batchSize,
      select: { id: true, email: true, fullName: true, passwordHash: true, phone: true, isActive: true }
    });
    if (batch.length === 0) break;
    await db.$transaction(async (tx) => {
      for (const u of batch) {
        const email = normaliseEmail(u.email);
        const names = splitFullName(u.fullName)!;
        let account = await tx.account.findUnique({ where: { email }, select: { id: true } });
        if (!account) {
          const data: Prisma.AccountCreateInput = {
            email,
            firstName: names.firstName,
            surname: names.surname,
            phone: u.phone,
            passwordHash: u.isActive ? u.passwordHash : null,
            disabledAt: u.isActive ? null : new Date()
          };
          account = await tx.account.create({ data, select: { id: true } });
          result.accountsCreated++;
          if (!u.isActive) result.disabledAccounts++;
        }
        const linked = await tx.user.updateMany({ where: { id: u.id, accountId: null }, data: { accountId: account.id } });
        result.membershipsLinked += linked.count;
      }
    });
  }
  await assertBackfillComplete(db, beforePerCompany);
  return result;
}

async function membershipCounts(db: PrismaClient) {
  const rows = await db.user.groupBy({ by: ["companyId"], _count: { _all: true } });
  return new Map(rows.map((r) => [r.companyId, r._count._all]));
}

/** Spec 6a assertions: every user has an account; every account has a membership; one account per distinct email. */
export async function assertBackfillComplete(db: PrismaClient, beforePerCompany?: Map<string, number>) {
  const unlinked = await db.user.count({ where: { accountId: null } });
  if (unlinked) throw new Error(`Backfill check failed: ${unlinked} user(s) without an account.`);
  const orphans = await db.account.count({ where: { memberships: { none: {} } } });
  if (orphans) throw new Error(`Backfill check failed: ${orphans} account(s) without a membership.`);
  const [{ n: distinctEmails }] = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(DISTINCT lower(btrim(email))) AS n FROM "User"`);
  const accounts = await db.account.count();
  if (Number(distinctEmails) !== accounts) throw new Error(`Backfill check failed: ${accounts} accounts for ${distinctEmails} distinct emails.`);
  if (beforePerCompany) {
    const after = await membershipCounts(db);
    for (const [companyId, n] of beforePerCompany) {
      if (after.get(companyId) !== n) throw new Error(`Backfill check failed: membership count changed for company ${companyId}.`);
    }
  }
}

// ---- --verify-active-staff (Sentinel M1 part 2). NOT APPROVED BY JASON YET: separable, off by default. ----
// Legacy staff were typed in by their own company's Admin in the old app; without this their accounts keep emailVerifiedAt null and
// Admins/Managers cannot enrol in 2FA (enrolment needs a verified email). Eligible: an account that is not disabled, has a password
// and is still unverified, with at least one membership that is ACTIVE, isActive and carries a legacy password hash (not the
// "account-login-only" placeholder of memberships created by the new join flows). Accounts made by signup/invite/join are never touched.
export const LEGACY_MEMBERSHIP_PLACEHOLDER = "account-login-only"; // = MEMBERSHIP_NO_PASSWORD (src/lib/auth/accounts/joining.ts); the test pins it

const eligibleAccountWhere = {
  emailVerifiedAt: null,
  disabledAt: null,
  passwordHash: { not: null },
  memberships: { some: { isActive: true, status: "ACTIVE" as const, passwordHash: { not: LEGACY_MEMBERSHIP_PLACEHOLDER } } }
};

export const maskEmail = (email: string) => {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
};

export async function countActiveStaffToVerify(db: PrismaClient): Promise<number> {
  return db.account.count({ where: eligibleAccountWhere });
}

export async function verifyActiveStaff(db: PrismaClient, options: { now?: Date; log?: (line: string) => void } = {}): Promise<{ verified: number }> {
  const now = options.now ?? new Date();
  const log = options.log ?? ((line: string) => console.error(line));
  const rows = await db.account.findMany({ where: eligibleAccountWhere, select: { id: true, email: true }, orderBy: { id: "asc" } });
  let verified = 0;
  for (const row of rows) {
    // Re-checks emailVerifiedAt: null in the write, so an account verified meanwhile is not overwritten or logged.
    const done = await db.account.updateMany({ where: { id: row.id, emailVerifiedAt: null }, data: { emailVerifiedAt: now } });
    if (done.count !== 1) continue;
    verified++;
    log(`verify-active-staff: account ${row.id} (${maskEmail(row.email)}) emailVerifiedAt set`);
  }
  return { verified };
}
