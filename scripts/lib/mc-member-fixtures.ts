// Shared fixtures for the membership tests (block 3): synthetic companies, accounts, memberships and route calls.
// Takes the caller's PrismaClient (the caller is the allowlisted file); local disposable Postgres only.
import { randomBytes } from "node:crypto";
import type { PrismaClient, UserRole } from "@prisma/client";
import { NextRequest } from "next/server";

import { testSessionToken } from "./mc-session";

export const COMPANY_A = "cmp_geofields";

export function memberFixtures(base: PrismaClient) {
  let ip = 0;
  const tokens = new Map<string, string>();
  const fx = {
    async company(id: string, name = id) {
      await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, $2, $3, 'ACTIVE', 'c/' || $1 || '/', now())`, id, name, id.replace(/_/g, "-"));
      return id;
    },
    async account(email: string, verified = true) {
      return base.account.create({ data: { email, firstName: "Fx", surname: email.split("@")[0], passwordHash: "x", emailVerifiedAt: verified ? new Date() : null } });
    },
    async member(companyId: string, key: string, role: UserRole, extra: { status?: "ACTIVE" | "PENDING" | "REMOVED"; isActive?: boolean } = {}) {
      const email = `${key}@example.invalid`;
      const account = (await base.account.findUnique({ where: { email } })) ?? (await fx.account(email));
      return base.user.create({ data: { companyId, email, fullName: `Fx ${key}`, passwordHash: "account-login-only", role, accountId: account.id, ...extra } });
    },
    /** A session token for the membership (re-minted after a sessionVersion change with fresh=true). */
    async token(membershipId: string, fresh = false) {
      if (fresh || !tokens.has(membershipId)) tokens.set(membershipId, await testSessionToken(membershipId));
      return tokens.get(membershipId)!;
    },
    req(path: string, token: string | null, method = "GET", body?: unknown) {
      return new NextRequest("http://localhost" + path, {
        method,
        headers: { ...(token ? { cookie: "gf_session=" + token } : {}), "content-type": "application/json", "x-forwarded-for": `192.0.2.${(++ip % 250) + 1}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    },
    async json(res: Response | Promise<Response>) {
      const r = await res;
      return { status: r.status, body: (await r.json().catch(() => null)) as Record<string, any> | null }; // eslint-disable-line @typescript-eslint/no-explicit-any
    },
    params<T extends Record<string, string>>(value: T) {
      return { params: Promise.resolve(value) };
    },
    newToken: () => randomBytes(32).toString("base64url")
  };
  return fx;
}
