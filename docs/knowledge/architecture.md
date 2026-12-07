# Technical Architecture & Documentation

**Canonical home: this file (GitHub, `docs/knowledge/architecture.md`).** Owner: Frankie reviews; Forge and Sentinel document their areas. Linear pointer: [06 Technical Architecture](https://linear.app/gevro/document/06-technical-architecture-and-documentation-e93e017ebf93). Deeper repo docs: `docs/app-architecture.md`, `docs/backend-logic.md`, `docs/offline-drilling-pilot.md`, `docs/pilot-database-migrations.md`, `docs/pilot-receipt-storage.md`, `docs/design-system.md`.

No secrets in this file. Environment variables are named, never valued. Update this file in the same PR as any architecture, environment or migration change.

## Stack

| Layer | What | Notes |
|---|---|---|
| App | Next.js 15.5, React 19, TypeScript 5.8 | Repo `jasondillip30-cmyk/geofields-app` |
| Data | Prisma 6.5 on Neon Postgres | Prod project `green-thunder-22429450`, database `neondb`; 42 Prisma models on `main` (count: `grep -c '^model ' prisma/schema.prisma`) |
| Hosting | Vercel project `geofields-app` | Push to `main` auto-deploys production. Pushing any other branch builds a Preview. Prod URL https://geofields-app.vercel.app |
| Files | Vercel Blob | Receipts are private. |
| Email | Resend | Jason owns the keys and DNS. |
| Offline | PWA service worker (`public/offline-drilling*.js`) and `src/app/api/offline-drilling` | Per-user WebCrypto seal for shared phones. |

The `build` script is `npm run -s db:generate && next build`. It runs no migrations.

## Environments

- **Production:** `main`. At 7 Dec 2026 12:40 AM CST, `main` = `83f26e8`, deployment `dpl_FTE5kQhDx2u6wNdtAUSLq7mMCTc5`; by 12:58 AM `origin/main` = `81ffaf1` (GEV-7 merge). This is a snapshot. Rollback target `dpl_4P2weFGmPM5SjjtVR9UkuVVEQoCj`. Check the live deployment before relying on these; they change with every deploy.
- **Preview:** its own isolated Neon database (separation approved 2 Dec, D-038; plan in `specs/preview-setup-plan-2026-12-06.md`, and Preview builds were in use for C-18 testing on 6–7 Dec). Confirm with Sentinel before assuming a Preview is isolated. Guard env vars `GEOFIELDS_PROD_DB_HOSTS`, `GEOFIELDS_PREVIEW_DB_HOST`, `GEOFIELDS_PROD_NEON_PROJECT_ID` stop seeds and destructive scripts from hitting prod.
- **QA:** isolated QA databases with synthetic records only.
- **Demo:** separate Vercel project `geofields-demo` with its own database and fake data (D-021).
- **GitHub `main` is not necessarily production.** Some past releases went out by Vercel CLI. Compare the real deployment first (D-006).

## Branches and release lines

From GEV-33 (counts may be stale): prod `main` (hotfix line), `release/wave1`, `wave2/stack`, `release/launch-integrated` (`440126c`), `preview/launch-ux`, `feat/redesign-a-slice1`, `feat/multi-company`, `feat/hole-details`. These have diverged. Reconciling them for the one launch is GEV-33 and needs Jason's OK. Never merge old branches blindly.

New work: `gev-<number>-short-name` branches; commits carry the GEV id. Backups go to the `backup` remote (`gevro-branch-backup`).

## Key technical decisions

- **Multi-company:** one personal account, per-company memberships, tenant isolation enforced server-side, no RLS yet (compensating controls reviewed by Sentinel). Project filtering is not multi-company security (`ROADMAP.md` §7).
- **Money:** USD is the functional currency. Bank of Tanzania daily mean on the transaction date, receipt rate overrides, originals kept (D-053). Money fields are omitted for roles that cannot see them, never shown as zero.
- **Pay privacy** is a fixed server-side rule (D-031).
- **Imports:** dry-run, Admin sign-off, audited replace; masters may be created from the file only when staged and approved (D-118). `imports:approve` is a per-person grant with fresh 2FA; Jason approved it for himself and his dad via a one-time audited script he approves when it runs (D-121, GEV-30). Original files are kept 30 days after post or cancel (Admin and `imports:approve` only), then deleted; staged rejected or stale rows 14 days (D-116).
- **Contract migrations** run as a separate post-deploy step (`prisma/contract-migrations/`, `npm run db:migrate:contract`), never inside `prisma migrate deploy`. Applying `100500` before the new app is live breaks the old app's writes.
- **Plod duplicates:** advisory-lock guard per project, hole, day and shift; partial unique index on non-null shift (`20261206230000_drillreport_unique_plod_key`, GEV-8).
- **Feature flags** keep finished work dark: for example `ENABLE_HOLE_DETAILS`. Turning a flag on for users needs Jason's OK.
- **Google sign-in (7 Dec 2026 1:45 PM CST, D-138; verified read-only same day):** Jason chose "Set it up" for launch, which supersedes the Google part of D-052 (off unless the OAuth env is confirmed). The helper `src/lib/auth/accounts/google.ts` (OIDC authorization-code with PKCE, `state` and `nonce`) exists only on the launch-line branches (`440126c`, `release/launch-integrated`, `preview/launch-ux`), not on `main`. `git grep` over all 15 remote branches found no route or UI that imports it; only the test scripts `scripts/test-mc-accounts-core.ts` and `scripts/test-wave1-features-off.ts` and `scripts/unscoped-prisma-allowlist.json` mention it. Still to build (GEV-85, Forge): the start route, the callback `/api/auth/google/callback` and the "Continue with Google" button; it rides with the launch build (GEV-33). Env var names it needs: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`. Jason creates the Google client and enters them in Vercel himself. `REQUIRE_TOTP_FOR_GOOGLE_ADMINS` stays ON (D-043).
- **Google sign-in deferred (7 Dec 2026 1:55 PM CST, D-143, t669u):** partly supersedes the D-138 timing. Google sign-in waits until closer to launch; GEV-85 is in Backlog, "ON HOLD until pre-launch", not being built. Jason's reason is that he believes he would have to pay; that is his concern, unverified (a basic Google OAuth client is normally free). The D-138 notes above stand for when it resumes. **Microsoft sign-in** alongside Google is approved for later (D-144), not scheduled or built.
- **Telemetry-ready:** keep a separate ingest path and device-sourced vs manual fields in mind; Gevro never sends control commands to rigs (`ROADMAP.md` §9).

## Pending migrations (none applied without Jason's OK)

`20261206200000_self_serve_import_expand`, `20261206210000_membership_grants` (GEV-32); `20261206230000_drillreport_unique_plod_key` (GEV-8, applied to prod 7 Dec 12:54 AM CST via the Neon connector; see Lessons T-17); `20261206120000_hole_details` (GEV-55); `20261205230000_notifications` (GEV-56); AppSetting; landed-cost Decimal rewrite (GEV-23); the launch-stack set (GEV-33).

## Where evidence lives

`/workspace/geofields-team/qa/` (Scout), `reviews/` (Sentinel and Forge reports), `specs/` (Bore), `mockups/` and `redesign/` (design). Forge worktrees are under `/workspace/wt-forge-*`.

## Applying an approved live migration from the box

The box cannot reach Postgres on port 5432 (egress proxy), so `prisma migrate` and `psql` fail. Use the Neon connector's `run_sql_transaction`: make a Neon restore branch, recount, then run the safety or duplicate check, the migration SQL and the `_prisma_migrations` row (sha256 checksum) in one transaction. Delete the restore branch after a week (Pending Approvals M-01). Jason's specific OK is still required for each live migration.

## Hosting plans (verified read-only, 7 Dec 2026 about 1:05 AM CST)

- Vercel team plan: `pro` (connector `get_git_deployment_context`). Billing period began 5 Dec 2026 08:00 UTC; two days of Pro were charged by 7 Dec.
- Neon project `green-thunder-22429450`: subscription `scale_v3`, owner account Jason's.
- Point-in-time history window: **21,600 seconds (6 hours)** when checked at 1:05 AM CST (E-01, then P-35). At 2:44 AM CST the same day, after Jason's OK (D-110), it was set to **2,592,000 seconds (30 days)** and read back as that value (E-06). Other project settings were unchanged. The API did not report a cost figure. The connector schema maximum is 2,592,000 seconds, which is the value set.
- Evidence: Decision Register E-01 (plans) and E-06 (history window).
