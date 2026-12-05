/** Platform operators (internal invoice list, mark-paid, and trial extension). Account ids only, never logged. */
import { NextResponse, type NextRequest } from "next/server";

import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { unscopedPrisma } from "@/lib/db/unscoped";

export function isPlatformAdmin(accountId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.PLATFORM_ADMIN_ACCOUNT_IDS ?? "";
  const allowed = raw.split(",").map((part) => part.trim()).filter(Boolean);
  return allowed.includes(accountId);
}

export type PlatformAdminAuth =
  | { ok: true; accountId: string; name: string }
  | { ok: false; response: NextResponse };

/**
 * Allowlisted platform operator with a verified email and TOTP enrolled and present in the session (`amr`).
 * Non-allowlisted accounts get 404 (the operator surface is hidden; see docs/company-plans.md).
 */
export async function requirePlatformAdmin(request: NextRequest): Promise<PlatformAdminAuth> {
  const auth = await requireSignedInAccount(request, { verifiedEmail: true });
  if (!auth.ok) return auth;
  if (!isPlatformAdmin(auth.accountId)) return { ok: false, response: NextResponse.json({ message: "Not found." }, { status: 404 }) };
  const account = await unscopedPrisma.account.findUnique({
    where: { id: auth.accountId },
    select: { totpEnrolledAt: true, firstName: true, surname: true }
  });
  const amr = auth.account?.amr ?? auth.company?.amr ?? [];
  if (!account?.totpEnrolledAt || !amr.includes("totp")) {
    return {
      ok: false,
      response: NextResponse.json({ message: "Authenticator verification is required.", code: "2FA_REQUIRED" }, { status: 403 })
    };
  }
  const name = `${account.firstName ?? ""} ${account.surname ?? ""}`.trim() || "platform";
  return { ok: true, accountId: auth.accountId, name };
}
