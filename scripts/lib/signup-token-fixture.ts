// Wave 1 (R2): /signup needs a live invite or join token, so every test that signs people up gets one here.
// A long-lived join link in cmp_geofields made by a synthetic Admin membership that has NO account (so tests that count
// accounts still start at 0). Takes the caller's PrismaClient (the caller is the allowlisted file); disposable Postgres only.
import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

const cache = new WeakMap<PrismaClient, { kind: "join"; token: string }>();

export async function signupToken(base: PrismaClient): Promise<{ kind: "join"; token: string }> {
  const known = cache.get(base);
  if (known) return known;
  const admin = await base.user.create({
    data: { companyId: "cmp_geofields", email: "signup-fixture-admin@example.invalid", fullName: "Signup Fixture Admin", passwordHash: "account-login-only", role: "ADMIN" }
  });
  const token = randomBytes(32).toString("base64url");
  await base.joinLink.create({
    data: { companyId: "cmp_geofields", tokenHash: createHash("sha256").update(token).digest("hex"), role: "FIELD", requiresApproval: true, expiresAt: new Date(Date.now() + 30 * 86_400_000), createdById: admin.id }
  });
  const result = { kind: "join" as const, token };
  cache.set(base, result);
  return result;
}
