// Recovery codes (spec 3.1): 10 single-use codes, shown once, SHA-256 stored (80 random bits each, so a plain
// hash is not brute-forceable). Regenerating replaces all of them.
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";

import { sha256Hex } from "@/lib/auth/accounts/crypto-util";
import { base32Encode } from "@/lib/auth/accounts/totp";
import { unscopedPrisma } from "@/lib/db/unscoped";

export const RECOVERY_CODE_COUNT = 10;

export const normaliseRecoveryCode = (code: string) => code.replace(/[\s-]/g, "").toLowerCase();

function newCode() {
  const raw = base32Encode(randomBytes(10)).toLowerCase().slice(0, 16);
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

/** Replaces the account's codes; returns the new plaintext codes (show once, never store or log). */
export async function replaceRecoveryCodes(accountId: string, db: Pick<Prisma.TransactionClient, "accountRecoveryCode"> = unscopedPrisma) {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newCode);
  await db.accountRecoveryCode.deleteMany({ where: { accountId } });
  await db.accountRecoveryCode.createMany({ data: codes.map((c) => ({ accountId, codeHash: sha256Hex(normaliseRecoveryCode(c)) })) });
  return codes;
}

/** Single use, atomic. */
export async function consumeRecoveryCode(accountId: string, code: string, db: Pick<Prisma.TransactionClient, "accountRecoveryCode"> = unscopedPrisma) {
  const normalised = normaliseRecoveryCode(code);
  if (!/^[a-z2-7]{16}$/.test(normalised)) return false;
  const used = await db.accountRecoveryCode.updateMany({ where: { accountId, codeHash: sha256Hex(normalised), usedAt: null }, data: { usedAt: new Date() } });
  return used.count === 1;
}
