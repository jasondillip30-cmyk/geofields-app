// Account-level security log (spec 1, AccountEvent): readable by that account and platform admins only.
import type { Prisma } from "@prisma/client";

import { ipHash } from "@/lib/auth/accounts/crypto-util";
import { unscopedPrisma } from "@/lib/db/unscoped";

export type AccountEventType =
  | "signup" | "login" | "login_2fa" | "logout" | "logout_everywhere" | "switch" | "email_verified"
  | "password_changed" | "password_reset" | "google_signin" | "google_linked" | "2fa_enabled" | "2fa_disabled"
  | "recovery_code_used" | "recovery_codes_regenerated" | "membership_joined" | "company_created";

type Db = Pick<Prisma.TransactionClient, "accountEvent">;

export async function recordAccountEvent(accountId: string, type: AccountEventType, options: { ip?: string | null; details?: Record<string, unknown>; db?: Db } = {}) {
  const db = options.db ?? unscopedPrisma;
  await db.accountEvent.create({ data: { accountId, type, ipHash: ipHash(options.ip), detailsJson: JSON.stringify(options.details ?? {}) } });
}
