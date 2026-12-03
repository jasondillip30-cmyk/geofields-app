// Claim shape of a company session token (spec 3.2). Edge-safe: no Node or Prisma imports (used by the middleware).
import { ACCOUNT_TOKEN_TYP, SESSION_TOKEN_TYP } from "@/lib/auth/session-config";
import type { AccountOnlySession, AuthSession, SessionAmr } from "@/lib/auth/session-types";

const AMR_VALUES: ReadonlySet<string> = new Set<SessionAmr>(["pwd", "totp", "google"]);

/** Shape check shared by the Node and Edge verifiers: a `session` token with every claim of spec 3.2. */
export function parseSessionClaims(payload: Record<string, unknown>): AuthSession | null {
  const str = (v: unknown) => typeof v === "string" && v.length > 0;
  const int = (v: unknown) => typeof v === "number" && Number.isInteger(v);
  if (payload.typ !== SESSION_TOKEN_TYP) return null;
  if (!str(payload.jti) || !str(payload.accountId) || !str(payload.membershipId) || !str(payload.companyId)) return null;
  if (!int(payload.sv) || !int(payload.msv)) return null;
  if (!str(payload.email) || !str(payload.name) || !str(payload.role)) return null;
  if (!Array.isArray(payload.amr) || payload.amr.length === 0 || !payload.amr.every((a) => typeof a === "string" && AMR_VALUES.has(a))) return null;
  if (payload.userId !== undefined && payload.userId !== payload.membershipId) return null;
  return {
    typ: "session",
    jti: payload.jti as string,
    accountId: payload.accountId as string,
    membershipId: payload.membershipId as string,
    userId: payload.membershipId as string,
    companyId: payload.companyId as string,
    sv: payload.sv as number,
    msv: payload.msv as number,
    amr: payload.amr as SessionAmr[],
    email: payload.email as string,
    name: payload.name as string,
    role: payload.role as AuthSession["role"]
  };
}

/** Shape check of an `account` token (signed in, no company). Company claims must be absent. */
export function parseAccountClaims(payload: Record<string, unknown>): AccountOnlySession | null {
  const str = (v: unknown) => typeof v === "string" && v.length > 0;
  if (payload.typ !== ACCOUNT_TOKEN_TYP) return null;
  if (!str(payload.jti) || !str(payload.accountId) || !str(payload.email) || !str(payload.name)) return null;
  if (typeof payload.sv !== "number" || !Number.isInteger(payload.sv) || typeof payload.ev !== "boolean") return null;
  if (payload.membershipId !== undefined || payload.companyId !== undefined || payload.userId !== undefined || payload.role !== undefined) return null;
  if (!Array.isArray(payload.amr) || payload.amr.length === 0 || !payload.amr.every((a) => typeof a === "string" && AMR_VALUES.has(a))) return null;
  return {
    typ: "account",
    jti: payload.jti as string,
    accountId: payload.accountId as string,
    sv: payload.sv as number,
    amr: payload.amr as SessionAmr[],
    email: payload.email as string,
    name: payload.name as string,
    ev: payload.ev as boolean
  };
}
