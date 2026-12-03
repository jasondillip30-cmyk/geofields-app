// One key per purpose (Sentinel auth-core finding 9): HKDF-SHA256 from AUTH_SECRET with a purpose label, so a token
// or hash made for one purpose can never verify for another even if a `typ` check were missed. Node only. Session
// and `account` tokens stay on the raw AUTH_SECRET because the Edge middleware verifies them (Web Crypto, no
// node:crypto there); their `typ` claim separates them, and moving them is listed in the key-rotation plan.
import { hkdfSync } from "node:crypto";

import { resolveAuthSecretValue } from "@/lib/auth/secret";

export type KeyPurpose = "2fa-challenge" | "totp-enroll" | "verify-step" | "ip-hash";

export function purposeKey(purpose: KeyPurpose): Uint8Array {
  return new Uint8Array(hkdfSync("sha256", resolveAuthSecretValue(), "", `geofields/auth/v1/${purpose}`, 32));
}
