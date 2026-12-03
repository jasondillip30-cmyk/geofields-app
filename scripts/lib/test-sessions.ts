// Test sign-ins for route tests (spec multi-company.md 3.2, section 10 item 8). Disposable local databases only.
// - Every membership signs in through its personal Account (created here from the synthetic membership if missing,
//   the way scripts/backfill-accounts.ts does it for real data).
// - Tokens come from the app's own signSessionToken (a real LoginSession row + current counters).
// - An Admin or Manager enrols the authenticator through the real routes: POST /api/account/2fa/enroll with the
//   enrollment-only session, then POST /api/account/2fa/confirm with a code computed from the returned secret.
//   There is no test-only bypass in app code: the 2FA gate reads Account.totpEnrolledAt from the database.
// - A membership the app would not sign in (deactivated, removed) gets a LoginSession row written here, i.e. a
//   session issued before the change, so tests can still check how the per-request check treats it.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { NextRequest, type NextResponse } from "next/server";

import type { AuthSession, SessionAmr } from "../../src/lib/auth/session-types";

const secrets = new Map<string, string>(); // accountId -> base32 secret (enrolled in this process)
const enrolling = new Map<string, Promise<void>>();

function assertDisposableDb() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1", "test sessions only on a disposable local database");
  if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
}

async function db() {
  return (await import("../../src/lib/db/unscoped")).unscopedPrisma;
}

function splitName(fullName: string) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0] || "Test";
  return { firstName, surname: parts.slice(1).join(" ") || firstName };
}

/** The membership's Account id; creates and links one (copying the membership's password hash) when missing. */
export async function ensureTestAccount(membershipId: string): Promise<string | null> {
  assertDisposableDb();
  const base = await db();
  const m = await base.user.findUnique({ where: { id: membershipId }, select: { id: true, email: true, fullName: true, passwordHash: true, accountId: true } });
  if (!m) return null;
  if (m.accountId) return m.accountId;
  const email = m.email.trim().toLowerCase();
  const account = (await base.account.findUnique({ where: { email }, select: { id: true } })) ??
    (await base.account.create({ data: { email, ...splitName(m.fullName), passwordHash: m.passwordHash, emailVerifiedAt: new Date() }, select: { id: true } }));
  await base.user.update({ where: { id: m.id }, data: { accountId: account.id } });
  return account.id;
}

function cookieOf(response: Response) {
  return (response as NextResponse).cookies?.get("gf_session")?.value ?? null;
}

async function enrolThroughRoutes(membershipId: string, accountId: string) {
  const { signSessionToken } = await import("../../src/lib/auth/session");
  const { totpCode } = await import("../../src/lib/auth/accounts/totp");
  const enroll = await import("../../src/app/api/account/2fa/enroll/route");
  const confirm = await import("../../src/app/api/account/2fa/confirm/route");
  const { token } = await signSessionToken({ membershipId, amr: ["pwd"] });
  const post = (path: string, body: unknown) => new NextRequest("http://localhost" + path, {
    method: "POST", headers: { cookie: "gf_session=" + token, "content-type": "application/json" }, body: JSON.stringify(body)
  });
  const started = await enroll.POST(post("/api/account/2fa/enroll", {}));
  if (started.status === 409) return; // already enrolled (another process or an earlier run)
  assert.equal(started.status, 200, "2FA enroll for a test Admin/Manager");
  const { ticket, secret } = (await started.json()) as { ticket: string; secret: string };
  const done = await confirm.POST(post("/api/account/2fa/confirm", { ticket, code: totpCode(secret) }));
  assert.equal(done.status, 200, "2FA confirm for a test Admin/Manager");
  assert.ok(cookieOf(done), "confirm re-issues the session");
  secrets.set(accountId, secret);
}

/** The base32 authenticator secret of an account enrolled by this helper (for tests of the login 2FA step). */
export function testTotpSecret(accountId: string) {
  return secrets.get(accountId) ?? null;
}

/** Enrols an Admin/Manager membership's account through the real routes if it is not enrolled yet. */
export async function ensureTestTwoFactor(membershipId: string) {
  const accountId = await ensureTestAccount(membershipId);
  if (!accountId) return;
  const base = await db();
  const [account, m] = await Promise.all([
    base.account.findUnique({ where: { id: accountId }, select: { totpEnrolledAt: true } }),
    base.user.findUnique({ where: { id: membershipId }, select: { role: true, isActive: true, status: true, company: { select: { status: true } } } })
  ]);
  if (account?.totpEnrolledAt || !m || (m.role !== "ADMIN" && m.role !== "MANAGER")) return;
  if (!m.isActive || m.status !== "ACTIVE" || m.company.status !== "ACTIVE") return; // cannot sign in to enrol
  if (!enrolling.has(accountId)) enrolling.set(accountId, enrolThroughRoutes(membershipId, accountId).finally(() => enrolling.delete(accountId)));
  await enrolling.get(accountId);
}

/**
 * A session cookie value for the membership, as after a normal sign-in: Admins and Managers have enrolled 2FA
 * (pass `enrol: false` to keep an enrollment-only session). Unknown ids get a well-formed token with no session row.
 */
export async function testSessionToken(membershipId: string, opts: { enrol?: boolean; amr?: SessionAmr[] } = {}): Promise<string> {
  assertDisposableDb();
  const { signSessionToken, signSessionClaims } = await import("../../src/lib/auth/session");
  const { SessionIssueError } = await import("../../src/lib/auth/accounts/login-sessions");
  const accountId = await ensureTestAccount(membershipId);
  if (!accountId) return testClaimsToken({ membershipId });
  if (opts.enrol !== false) await ensureTestTwoFactor(membershipId);
  const base = await db();
  const enrolled = Boolean((await base.account.findUnique({ where: { id: accountId }, select: { totpEnrolledAt: true } }))?.totpEnrolledAt);
  const amr: SessionAmr[] = opts.amr ?? (enrolled ? ["pwd", "totp"] : ["pwd"]);
  try {
    return (await signSessionToken({ membershipId, amr })).token;
  } catch (error) {
    if (!(error instanceof SessionIssueError)) throw error;
  }
  // Deactivated / removed membership: a session row as if issued before the change.
  const m = await base.user.findUniqueOrThrow({
    where: { id: membershipId },
    select: { id: true, companyId: true, role: true, fullName: true, sessionVersion: true, account: { select: { id: true, email: true, sessionVersion: true } } }
  });
  const row = await base.loginSession.create({
    data: { accountId, membershipId, amr, expiresAt: new Date(Date.now() + 8 * 3600 * 1000) }, select: { id: true }
  });
  return signSessionClaims({
    typ: "session", jti: row.id, accountId, membershipId, userId: membershipId, companyId: m.companyId,
    sv: m.account!.sessionVersion, msv: m.sessionVersion, amr, email: m.account!.email, name: m.fullName, role: m.role
  });
}

/** A signed, well-formed session token with the given claims and no LoginSession row (Edge / claim-shape tests). */
export async function testClaimsToken(claims: Partial<AuthSession> & { membershipId: string }) {
  const { signSessionClaims } = await import("../../src/lib/auth/session");
  return signSessionClaims({
    typ: "session", jti: "no-such-session", accountId: "no-such-account", companyId: "cmp_geofields",
    sv: 1, msv: 1, amr: ["pwd"], email: "nobody@example.invalid", name: "Nobody", role: "FIELD", ...claims, userId: claims.membershipId
  });
}
