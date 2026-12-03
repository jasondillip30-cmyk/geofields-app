import type { NextRequest } from "next/server";

import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { accountJson } from "@/lib/auth/account-route";
import { isUsableMembership, listAccountMemberships } from "@/lib/auth/accounts/memberships";
import { withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1 step 3 / 3.2: the signed-in person's own memberships, for the company picker and the switcher. Company or
// `account` session. Only the caller's account; no tenant rows (names and states come from the global Company row).
async function handleGET(request: NextRequest) {
  const auth = await requireSignedInAccount(request);
  if (!auth.ok) return auth.response;
  const memberships = await listAccountMemberships(auth.accountId);
  return accountJson({
    account: { email: auth.company?.email ?? auth.account!.email, name: auth.account?.name ?? auth.company!.name, emailVerified: auth.emailVerified },
    currentMembershipId: auth.company?.membershipId ?? null,
    memberships: memberships.map((m) => ({
      id: m.id,
      companyName: m.companyName,
      role: m.role,
      displayName: m.displayName,
      // Only ACTIVE companies can be entered until the lock-state surface (spec 3.6) lands.
      available: isUsableMembership(m) && m.companyStatus === "ACTIVE",
      state: m.status !== "ACTIVE" ? "pending" : !m.isActive ? "inactive" : m.companyStatus === "ACTIVE" ? "active" : "unavailable"
    }))
  });
}

export const GET = withCompanyRequest(handleGET);
