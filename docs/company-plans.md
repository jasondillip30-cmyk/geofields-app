# Company plans, trials and platform billing

`ENABLE_COMPANY_PLANS` is a server-only flag and is **OFF by default**. Turning it ON in production is a Vercel env change and needs Jason's approval.

## Platform operators

`PLATFORM_ADMIN_ACCOUNT_IDS` is a comma-separated allowlist of Account ids (not User ids, never logged, not a `NEXT_PUBLIC_` value). Unset or empty means nobody is a platform admin (fail closed). Adding or changing the list in production is a Vercel env change and needs Jason's approval.

Platform routes (`/api/platform/*` and platform-only plan actions such as extend-trial):

- An allowlisted operator must have a **verified email** and **TOTP enrolled**, and the session must include `totp` in `amr`.
- A signed-in account that is **not** on the allowlist receives **404 Not found.** (not 403). This hides the operator surface. Frankie, 5 Dec 2026 (F-PL8).
- Anonymous callers still get 401. Unverified email still gets 403 `EMAIL_VERIFICATION_REQUIRED`.

Mark-paid, mark-unpaid and trial extension record the acting platform admin's account id on the audit row (`afterValueJson.platformAccountId`). Mark-paid never unsuspends a company, and it refuses `OFFBOARDING` and `DELETED` companies.

## Pilot

The complimentary pilot for company #1 (`cmp_geofields`) ends at `2027-01-31T23:59:59+03:00`. After that the company is read-only until it is marked paid or starts a plan. Admins are sent to `/choose-plan`.
