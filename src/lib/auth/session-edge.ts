import { resolveAuthSecretValue } from "@/lib/auth/secret";
import { parseAccountClaims, parseSessionClaims } from "@/lib/auth/session-claims";
import type { AccountOnlySession, AuthSession } from "@/lib/auth/session-types";

interface EdgeSessionPayload {
  claims: AuthSession | AccountOnlySession;
  exp?: number;
  nbf?: number;
}

function decodeBase64UrlToString(value: string) {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    return atob(padded);
  } catch {
    return null;
  }
}

function decodeBase64UrlToBytes(value: string) {
  const binary = decodeBase64UrlToString(value);
  if (!binary) {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function parsePayload(payloadSegment: string): EdgeSessionPayload | null {
  const decoded = decodeBase64UrlToString(payloadSegment);
  if (!decoded) {
    return null;
  }

  try {
    const payload = JSON.parse(decoded) as Record<string, unknown> | null;
    if (!payload || typeof payload !== "object") return null;
    // Spec 3.2: a `session` token or an `account` token with every claim; a `2fa` challenge or an older token is
    // neither.
    const claims = payload.typ === "account" ? parseAccountClaims(payload) : parseSessionClaims(payload);
    if (!claims) return null;
    return {
      claims,
      exp: typeof payload.exp === "number" ? payload.exp : undefined,
      nbf: typeof payload.nbf === "number" ? payload.nbf : undefined
    };
  } catch {
    return null;
  }
}

async function verifySignature({
  headerSegment,
  payloadSegment,
  signatureSegment
}: {
  headerSegment: string;
  payloadSegment: string;
  signatureSegment: string;
}) {
  const signature = decodeBase64UrlToBytes(signatureSegment);
  if (!signature) {
    return false;
  }

  const secret = resolveAuthSecretValue();
  const data = new TextEncoder().encode(`${headerSegment}.${payloadSegment}`);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  return crypto.subtle.verify("HMAC", key, signature, data);
}

/** A company session token (signature, expiry, claims), or null. */
export async function verifyEdgeSessionToken(token: string): Promise<AuthSession | null> {
  const claims = await verifyEdgeAnyToken(token);
  return claims?.typ === "session" ? claims : null;
}

/** Either cookie kind: a company session or an `account` token (signature, expiry, claims), or null. */
export async function verifyEdgeAnyToken(token: string): Promise<AuthSession | AccountOnlySession | null> {
  const [headerSegment, payloadSegment, signatureSegment] = token.split(".");
  if (!headerSegment || !payloadSegment || !signatureSegment) {
    return null;
  }

  const headerRaw = decodeBase64UrlToString(headerSegment);
  if (!headerRaw) {
    return null;
  }

  let header: { alg?: string };
  try {
    header = JSON.parse(headerRaw) as { alg?: string };
  } catch {
    return null;
  }

  if (header.alg !== "HS256") {
    return null;
  }

  const signatureIsValid = await verifySignature({
    headerSegment,
    payloadSegment,
    signatureSegment
  });
  if (!signatureIsValid) {
    return null;
  }

  const payload = parsePayload(payloadSegment);
  if (!payload) {
    return null;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds) {
    return null;
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSeconds) {
    return null;
  }

  return payload.claims;
}
