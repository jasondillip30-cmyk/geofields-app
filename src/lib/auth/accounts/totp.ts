// TOTP (RFC 6238: SHA-1, 6 digits, 30 s steps, +/- one step) with node:crypto only, plus AES-256-GCM encryption
// of the secret at rest under TOTP_ENC_KEY (32 bytes, base64 or hex; spec 3.1). A step may be used once
// (Account.totpLastStep): a code that was already accepted, or an older one, is refused.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

import { PRODUCT_NAME } from "@/lib/brand";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(bytes: Buffer) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string) {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error("Invalid base32.");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret() {
  return base32Encode(randomBytes(20));
}

export function totpStep(nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 15;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export function totpCode(secretBase32: string, nowMs = Date.now()) {
  return hotp(base32Decode(secretBase32), totpStep(nowMs));
}

/** Returns the matched step, or null. Window +/- 1 step; steps <= lastStep are refused (no replay). */
export function verifyTotp(secretBase32: string, code: string, lastStep: number | null | undefined, nowMs = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretBase32);
  const now = totpStep(nowMs);
  let matched: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    // Check every candidate (no early exit) so timing does not depend on which step matched.
    if (hotp(secret, step) === code && (lastStep == null || step > lastStep)) matched = matched ?? step;
  }
  return matched;
}

export function otpauthUri(secretBase32: string, accountEmail: string, issuer = PRODUCT_NAME) {
  const label = encodeURIComponent(`${issuer}:${accountEmail}`);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export class TotpConfigurationError extends Error {}

function encKey(): Buffer {
  const raw = (process.env.TOTP_ENC_KEY || "").trim();
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) throw new TotpConfigurationError("TOTP_ENC_KEY must be 32 bytes (hex or base64).");
  return key;
}

/** "v1.<iv>.<tag>.<ciphertext>" (base64url parts). */
export function encryptTotpSecret(secretBase32: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encKey(), iv);
  const ct = Buffer.concat([cipher.update(secretBase32, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptTotpSecret(stored: string) {
  const [version, iv, tag, ct] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !ct) throw new Error("Unreadable TOTP secret.");
  const decipher = createDecipheriv("aes-256-gcm", encKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
