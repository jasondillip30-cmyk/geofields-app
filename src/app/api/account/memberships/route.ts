import type { NextRequest } from "next/server";

import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { accountJson } from "@/lib/auth/account-route";
import { isUsableMembership, listAccountMemberships } from "@/lib/auth/accounts/memberships";
import { withCompanyRequest } from "@/lib/db/company-context";
import { isCompanySignupEnabled } from "@/lib/feature-flags";

// Spec 3.1 step 3 / 3.2: the signed-in person's own memberships, for the company picker and the switcher. Company or
// `account` session. Only the caller's account; no tenant rows (names and states come from the global Company row).
// A membership still waiting for approval is not listed (block 3 item 3, Sentinel B2-02 pickers): until an Admin
// approves it, the person is not a member of that company, and a pending-only account sees the "no company yet" note.
async function handleGET(request: NextRequest) {
  const auth = await requireSignedInAccount(request);
  if (!auth.ok) return auth.response;
  const memberships = await listAccountMemberships(auth.accountId);
  return accountJson({
    account: { email: auth.company?.email ?? auth.account!.email, name: auth.account?.name ?? auth.company!.name, emailVerified: auth.emailVerified },
    currentMembershipId: auth.company?.membershipId ?? null,
    // Self-serve "Create a company" (ENABLE_COMPANY_SIGNUP, OFF by default): the picker and the switcher show the
    // entry only when this is true; a verified email is required (spec 3.1).
    canCreateCompany: isCompanySignupEnabled() && auth.emailVerified,
    memberships: memberships.filter((m) => m.status === "ACTIVE").map((m) => ({
      id: m.id,
      companyName: m.companyName,
      role: m.role,
      displayName: m.displayName,
      // Only ACTIVE companies can be entered until the lock-state surface (spec 3.6) lands.
      available: isUsableMembership(m) && m.companyStatus === "ACTIVE",
      state: !m.isActive ? "inactive" : m.companyStatus === "ACTIVE" ? "active" : "unavailable"
    }))
  });
}

export const GET = withCompanyRequest(handleGET);
