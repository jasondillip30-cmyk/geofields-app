import { NextResponse, type NextRequest } from "next/server";

import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { createCompanyForAccount } from "@/lib/auth/accounts/company-create";
import { requestClientIp, switchCompany } from "@/lib/auth/sign-in";
import { CHOOSE_COMPANY_PAGE } from "@/lib/auth/session-config";
import { withCompanyRequest } from "@/lib/db/company-context";
import { isCompanySignupEnabled } from "@/lib/feature-flags";

const SETUP_WIZARD_PAGE = "/setup";

// POST /api/companies (spec multi-company.md 3.6, post-launch item 3): a signed-in account with a verified email
// creates a company and becomes its first Admin (one transaction, src/lib/auth/accounts/company-create.ts), then is
// switched into it through the normal switchCompany (new LoginSession and counters; the old token dies) and sent to
// the setup wizard (after the authenticator setup that every Admin needs). Works from an `account` session (no
// company yet) and from a session in another company. Behind ENABLE_COMPANY_SIGNUP: OFF = 404 for everyone.
async function handlePOST(request: NextRequest) {
  if (!isCompanySignupEnabled()) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const auth = await requireSignedInAccount(request, { verifiedEmail: true });
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const ip = requestClientIp(request);
  const created = await createCompanyForAccount({ accountId: auth.accountId, body, ip });
  if (!created.ok) {
    return NextResponse.json({ message: created.message, ...(created.code ? { code: created.code } : {}), ...(created.errors ? { errors: created.errors } : {}) }, { status: created.status });
  }
  const current = auth.company ?? auth.account!;
  const switched = await switchCompany({
    accountId: auth.accountId, currentJti: current.jti, amr: current.amr, membershipId: created.membershipId, ip, landing: SETUP_WIZARD_PAGE, status: 201
  });
  if (switched.status === 201) return switched;
  // Created, but the company cannot be entered right now (e.g. NEW_COMPANY_INITIAL_STATUS set to PENDING_PAYMENT):
  // the current session stays; the picker shows the company and its state.
  return NextResponse.json({ companyId: created.companyId, membershipId: created.membershipId, user: null, next: CHOOSE_COMPANY_PAGE }, { status: 201 });
}

export const POST = withCompanyRequest(handlePOST);
