// Small crypto helpers for the accounts folder (node:crypto only).
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { resolveAuthSecretValue } from "@/lib/auth/secret";

export const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** Equal-length hex/ASCII compare in constant time (different lengths are simply unequal). */
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Keyed hash of an IP for AccountEvent (an unkeyed hash of an IPv4 address is reversible by brute force). */
export function ipHash(ip: string | null | undefined) {
  if (!ip) return null;
  return createHmac("sha256", resolveAuthSecretValue()).update(`v2|ip|${ip}`).digest("hex");
}
