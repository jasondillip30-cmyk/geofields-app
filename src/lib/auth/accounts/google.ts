// "Continue with Google" (spec 3.1): OpenID Connect authorization-code flow with PKCE (S256), `state` and `nonce`
// bound to a short-lived httpOnly cookie (set by the route), a fixed redirect URI, scopes `openid email profile`.
// The server exchanges the code with fetch and verifies the ID token with jose (already a dependency) against the
// provider's JWKS: signature, iss, aud = our client id, exp, nonce. No new dependency.
// Account resolution, in this order: (1) (GOOGLE, sub) linked -> that account (never matched by email; the token's
// email never rewrites Account.email); (2) not linked and email_verified !== true -> one generic failure, nothing
// created or linked; (3) verified email, no account -> create a verified, password-less account + identity;
// (4) verified email, existing account -> link (identity row, AccountEvent, security notice, account sv bump); an
// UNVERIFIED existing account is first taken back: password cleared, sessions revoked, marked verified;
// (5) a sub linked to another account wins (step 1); no merge. Roles, memberships and 2FA are never changed here.
import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

import { recordAccountEvent } from "@/lib/auth/accounts/events";
import { getAccountMailer } from "@/lib/auth/accounts/mailer";
import { accountSessionVersionBump } from "@/lib/auth/session-version";
import { unscopedPrisma } from "@/lib/db/unscoped";

export const GOOGLE_FAILURE_MESSAGE = "Could not sign in with Google.";

export type OidcConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  issuers: string[];
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwks: JWTVerifyGetKey;
};

let googleJwks: JWTVerifyGetKey | null = null;

/** Google's endpoints; null (feature off) unless GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI are set. */
export function googleConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OidcConfig | null {
  const clientId = (env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || "").trim();
  const redirectUri = (env.GOOGLE_REDIRECT_URI || "").trim();
  if (!clientId || !clientSecret || !redirectUri) return null;
  googleJwks ??= createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
  return {
    clientId, clientSecret, redirectUri,
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    jwks: googleJwks
  };
}

const b64url = (buf: Buffer) => buf.toString("base64url");

/** The route stores state, nonce and codeVerifier in a signed httpOnly cookie (10 minutes) and redirects to url. */
export function createAuthorizationRequest(config: OidcConfig) {
  const state = b64url(randomBytes(32));
  const nonce = b64url(randomBytes(32));
  const codeVerifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(codeVerifier).digest());
  const url = new URL(config.authorizationEndpoint);
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: "code", scope: "openid email profile",
    state, nonce, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account"
  }).toString();
  return { url: url.toString(), state, nonce, codeVerifier };
}

export type GoogleClaims = { sub: string; email: string; emailVerified: boolean; givenName: string | null; familyName: string | null; name: string | null };

/** Code -> verified ID token claims, or null on any failure (never says why to the user). */
export async function exchangeAndVerify(config: OidcConfig, input: { code: string; codeVerifier: string; nonce: string }, fetchImpl: typeof fetch = fetch): Promise<GoogleClaims | null> {
  let idToken: unknown;
  try {
    const res = await fetchImpl(config.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code", code: input.code, redirect_uri: config.redirectUri,
        client_id: config.clientId, client_secret: config.clientSecret, code_verifier: input.codeVerifier
      }).toString(),
      redirect: "error"
    });
    if (!res.ok) return null;
    idToken = ((await res.json()) as { id_token?: unknown }).id_token;
  } catch {
    return null;
  }
  if (typeof idToken !== "string") return null;
  try {
    const { payload } = await jwtVerify(idToken, config.jwks, { issuer: config.issuers, audience: config.clientId, algorithms: ["RS256", "ES256"] });
    if (payload.nonce !== input.nonce || typeof payload.sub !== "string" || !payload.sub || typeof payload.email !== "string") return null;
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
    return {
      sub: payload.sub,
      email: payload.email.trim().toLowerCase(),
      emailVerified: payload.email_verified === true,
      givenName: str(payload.given_name), familyName: str(payload.family_name), name: str(payload.name)
    };
  } catch {
    return null;
  }
}

export type GoogleResolution = { ok: true; accountId: string; outcome: "signed_in" | "created" | "linked" } | { ok: false };

function namesFrom(claims: GoogleClaims) {
  const parts = (claims.name ?? "").split(/\s+/).filter(Boolean);
  const firstName = claims.givenName ?? parts[0] ?? claims.email.split("@")[0];
  const surname = claims.familyName ?? (parts.length > 1 ? parts.slice(1).join(" ") : "-");
  return { firstName: firstName.slice(0, 100), surname: surname.slice(0, 100) };
}

export async function resolveGoogleAccount(claims: GoogleClaims, ip?: string | null): Promise<GoogleResolution> {
  const linked = await unscopedPrisma.accountIdentity.findUnique({ where: { provider_subject: { provider: "GOOGLE", subject: claims.sub } }, select: { accountId: true, account: { select: { disabledAt: true } } } });
  if (linked) {
    if (linked.account.disabledAt) return { ok: false };
    await recordAccountEvent(linked.accountId, "google_signin", { ip });
    return { ok: true, accountId: linked.accountId, outcome: "signed_in" };
  }
  if (claims.emailVerified !== true) return { ok: false };
  const now = new Date();
  const result = await unscopedPrisma.$transaction(async (tx): Promise<GoogleResolution> => {
    const existing = await tx.account.findUnique({ where: { email: claims.email }, select: { id: true, emailVerifiedAt: true, disabledAt: true } });
    if (!existing) {
      const created = await tx.account.create({ data: { email: claims.email, emailVerifiedAt: now, ...namesFrom(claims) }, select: { id: true } });
      await tx.accountIdentity.create({ data: { accountId: created.id, provider: "GOOGLE", subject: claims.sub, emailAtLink: claims.email } });
      return { ok: true, accountId: created.id, outcome: "created" };
    }
    if (existing.disabledAt) return { ok: false };
    // Sentinel should-fix 2 (finding 5): an unverified account that already has memberships is a migrated staff
    // account (the backfill leaves emailVerifiedAt null), not a squatter's signup: it is treated as verified by
    // migration (its password and sessions stay; the per-request 2FA rule still applies to Admins and Managers).
    const migrated = !existing.emailVerifiedAt && (await tx.user.count({ where: { accountId: existing.id } })) > 0;
    if (migrated) {
      await tx.account.update({ where: { id: existing.id }, data: { emailVerifiedAt: now, ...accountSessionVersionBump("google_link") } });
      // Block 8 (Sentinel should-fix): the address is now verified, so a code or link still live from before the link must
      // not outlive it (finish() could still clear the kept password if an old code were used afterwards).
      await tx.accountToken.updateMany({ where: { accountId: existing.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    } else if (!existing.emailVerifiedAt) {
      // Possibly a squatter's signup with this address: the earlier password holder is locked out.
      await tx.account.update({ where: { id: existing.id }, data: { passwordHash: null, emailVerifiedAt: now, ...accountSessionVersionBump("google_link") } });
      await tx.loginSession.updateMany({ where: { accountId: existing.id, revokedAt: null }, data: { revokedAt: now } });
      // Block 7 (Sentinel should-fix): a verification code or link the squatter's signup left behind is bound to the squatter's
      // signup ticket; it must not outlive the takeover (it would now sign in the account instead of only verifying it).
      await tx.accountToken.updateMany({ where: { accountId: existing.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    } else {
      await tx.account.update({ where: { id: existing.id }, data: { ...accountSessionVersionBump("google_link") } });
    }
    await tx.accountIdentity.create({ data: { accountId: existing.id, provider: "GOOGLE", subject: claims.sub, emailAtLink: claims.email } });
    return { ok: true, accountId: existing.id, outcome: "linked" };
  }).catch((error: unknown) => {
    // A parallel callback for the same sub/email: treat as a generic failure (the user retries).
    if ((error as { code?: string })?.code === "P2002") return { ok: false } as const;
    throw error;
  });
  if (result.ok) {
    await recordAccountEvent(result.accountId, result.outcome === "linked" ? "google_linked" : "google_signin", { ip });
    if (result.outcome === "linked") await getAccountMailer().send({ kind: "security_notice", to: claims.email, event: "google_linked" });
  }
  return result;
}
