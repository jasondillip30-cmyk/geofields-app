# Gevro product inventory — S1 Discovery (reconciled)

Owner: Bore. Written Mon 7 Dec 2026, about 3:15 PM CST. Stage S1 only (Figma not touched). Docs only; nothing in the app repo was changed.

**Update Mon 7 Dec 2026, about 3:30 PM CST:** GEV-6/GEV-7 offline release went live at 3:12 PM CST (Frankie). Git check (read-only, after `git fetch`): `origin/main` = `a145440`, which contains RC `87015e7`; `git diff 87015e7 a145440` touches only `docs/knowledge/*`, so app code is identical. Offline rows moved to implemented-live; counts and contradictions updated.

**Update Mon 7 Dec 2026, 7:20 PM CST (Frankie, docs sync):** Prod main is now `de90890`: the GEV-95 C3 stock-in fix (`398924b`, cherry-pick of `77b2a53`, same patch-id) went live at 4:58 PM CST, and the GEV-96 maintenance-area cost fix (`de90890`) went live at 6:15 PM CST. Previous prod: `a145440` (GEV-6/GEV-7 offline release, 3:12 PM CST), before that `81ffaf1` (register E-05). C3 row moved to implemented-live; counts, launch-line distance and contradictions updated.

**Update Mon 7 Dec 2026, 11:55 PM CST (Frankie, docs sync):** Prod app code is now **`6e1d7b7`**: GEV-97, "Executive Overview cost by project/rig excludes stock replenishment (matches /reports)". Vercel shows production deployment `dpl_5NLpbZqAK6UKuEn287Nw8Z8CwUFG` at `6e1d7b7`, state READY, created 7 Dec 11:27 PM CST (read-only check). Previous prod app code: `de90890` (GEV-96, live 6:15 PM CST). `git diff de90890 6e1d7b7` touches `src/app/api/cost-tracking/summary/route.ts`, `src/lib/cost-tracking-project-rig-totals.ts` and one test script. Launch line `440126c` is 377 ahead / 55 behind `origin/main` (`6e1d7b7`). Follow-up, open: GEV-99, shared project/rig cost basis across Overview, /reports and the budget table (Scout F-1 and F-2). No row counts changed. Earlier update notes above are kept as history.

**Labels (exactly one per row):** `implemented-live` = on `origin/main` (prod main; prod app code `de90890` since 7 Dec 2026 6:15 PM CST = `a145440` + GEV-95 C3 `398924b` + GEV-96 `de90890`; earlier prod: `a145440` from 7 Dec 2026 3:12 PM CST = RC `87015e7` + docs; before that `81ffaf1`, register E-05) · `built-not-live` = on launch line `440126c` (`release/launch-integrated`, still 377 commits ahead of main and now 52 behind, up from 49 at `a145440` and 30 earlier) · `in-development` = on a feature/hotfix branch or open GEV issue with code · `approved` = founder-approved, no code found · `proposed` = Bore/agent proposal or idea, not approved · `unverified` = could not confirm.

**Sources:** repo read-only (git `merge-base --is-ancestor`, `ls-tree`, `git grep` on `origin/main`, `440126c` and branch tips; Codex `gpt-6-luna`/low scan of main, matched by rg), Linear GEV (85 issues, 7 projects, KB home, Decision Register D-001–D-144 incl. E-01–E-06, Pending Approvals), `JASON-RULES.md` (to 1:55 PM 7 Dec), `history-recovery/bore.md`, `specs/roadmap-beat-coreplan.md`, `research/coreplan-gap-analysis-2026-12-06.md`. Newest decision wins; superseded ones noted.

**Branch tips used:** RC `integration/fsd49-50-rc` `87015e7` (GEV-6/GEV-7 release; on main via `a145440`) · `feat/staff-access-foundations` `a6c7131` (import, exports copy, grants; on top of launch + launch-UX + nav-KPI) · `feat/nav-kpi-redesign` `6f7a27d` · `fix/launch-ux-quick` `2596df9` · `feat/post-launch-export` `6331f77` · `feat/post-launch-notifications-v2` `50debcc` · `feat/hole-details` `b89f917` · `feat/post-launch-setup-standby-billing-v2` `20074c8` · `feat/wave2-fxrate` `4dd5d91` · `feat/post-launch-plans` `85fc524`.

---

## A. Pilot-critical modules

### 1. Plods / drilling reports

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Daily plod: date, shift, hole number, metres, hours, standby, delay + reason, crew, project/rig | implemented-live | `prisma/schema.prisma` `DrillReport`; `src/app/drilling-reports/` | — | Hole is a text field, no Hole table |
| Statuses Draft/Submitted/Approved/Rejected, approver, reject reason | implemented-live | `EntryApprovalStatus`; `api/drilling-reports/[id]/status` | — | D-008 |
| Field cannot self-approve; Office may approve own; Manager may approve own | unverified | D-008; code path not re-checked in S1 | — | Rule approved; enforcement not traced |
| Shift grid view | implemented-live | `api/drilling-reports/shift-grid` | — | |
| Draft plods visible only to author + Office/Admin/Manager (C-15) | implemented-live | `8f75ce6`, `2dfc6cc` on main | GEV-14 | Done |
| Duplicate-plod guard (advisory lock, 409/replay, shift always set) | implemented-live | `5fe2828` via `81ffaf1` on main; in prod `a145440` (7 Dec 3:12 PM CST) | GEV-7 | Done in Linear |
| Unique index on plod key, live DB | implemented-live | migration `20261206230000`, applied 12:54 AM 7 Dec (E-05) | GEV-8 | D-100 |
| Plod consumables posted as stock usage | implemented-live | `src/lib/drill-report-consumables.ts` | — | |
| Plain labels, blocked-reason banner, "Metres" spelling (Q1–Q5) | in-development | `fix/launch-ux-quick` `2596df9` (`fb2f062`, `71681bd`, `99cd772`) | — | Not on `440126c` |
| Empty plod (0 m / 0 h) and inverted depths accepted | implemented-live | GEV-82 (F-SC1) | GEV-82 | Backlog guard; behaviour is live |
| Plod warnings + pending/invalid banner | approved | roadmap B3/G3 | GEV-40 | Pilot |
| Quick-reason chips, history log, Save draft | approved | roadmap B4/B5/G6 | GEV-47 | Pilot |
| Shift timeline bar on approval card | approved | roadmap B1; D-094 | GEV-44 | Pilot; migration needs OK |
| Driller performance (metres, speed per named driller; no pay) | approved | D-094 | GEV-45 | Pilot; P-1 resolver |
| Core recovery per diamond run | approved | D-094 | GEV-53 | Q2; migration needs OK |
| Optional water used + source on plod | approved | D-120 (migration approved for launch stack) | GEV-49 | No code anywhere |
| Time-code catalogue (many codes, billable flag) | approved | D-094 | GEV-46 | Pilot |
| Hole steps with photos | approved | D-094 | GEV-54 | Q2 |

### 2. Offline (installable web app)

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Offline plod page with IndexedDB queue + service worker + manifest | implemented-live | `public/offline-drilling.{html,js,sw.js,webmanifest}` | — | |
| Offline safety report | implemented-live | `public/offline-safety.mjs` | — | |
| Idempotent offline submit (per-user key + payload hash) | implemented-live | `OfflineDrillingSubmission` model | — | |
| Phone-first web app, shared rig tablets supported; no store app | approved | D-122, D-096 | GEV-6 | Rule; store app rejected |
| Shared-phone owner scope (per-user AES-GCM seal), storage.persist, autosave (C-18, OP-2..OP-6) | implemented-live | `96bcef4`, `2c60d09`; `public/offline-seal.mjs`, `navigator.storage.persist` in `offline-drilling.js` on `a145440` | GEV-6 | Done; live 7 Dec 3:12 PM CST; D-141 one-time OK |
| Busy-server auto retry (Retry-After 1–60 s, max 5) and storage-full message (OP-7, F-OS5) | implemented-live | `2a2ec89`, `fa54d5d` on `a145440` | GEV-6 | |
| Stay signed in offline after restart; lock only on sign-out | implemented-live | D-101; `28c3500` on `a145440` | GEV-6 | |
| Expired login with signal locks phone until online sign-in | implemented-live | D-107; GEV-6 release in `a145440` (Scout PASS on RC `87015e7`, `qa/followup-rc-87015e7.md`); D-107 lock code path not re-traced by Bore | GEV-6 | |
| Unsent plods never silently deleted; 30-day warning; owner-verified discard | implemented-live | D-108; `195e4bf`, `2c60d09` on `a145440` | GEV-6 | |
| Offline billingVersion as server HMAC (rate leak to Field) | in-development | issue Todo | GEV-9 | No branch found; live code still uses a client-side SHA-256 check (`termsDigest` in `offline-seal.mjs`), not a server HMAC |
| Offline hard-test round 2 (real devices, clock, stale rates) | approved | issue Todo | GEV-10 | Scout |
| Harden phone storage beyond C-18 | approved | roadmap H1 | GEV-48 | Pilot |
| Per-worker PIN | approved | Jason 6 Dec 10:30 PM | GEV-66 | After pilot |

### 3. Rigs and holes

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Rigs: code, model, serial, condition, status, setup, detail page | implemented-live | `Rig` model; `src/app/rigs/` | — | |
| Locked rigs card hides money, never shows $0 | implemented-live | `b22c2ce` on main | — | |
| $0 only after a successful profit call (F-HR1) | implemented-live | `83f26e8` | GEV-13 | Done |
| Rig status bar/filter, project-lock filter (F-NK2, F-NK6) | in-development | `feat/nav-kpi-redesign` `6f7a27d` | GEV-15 | Security Review |
| Hole fields (dip, azimuth, planned depth, coordinates) + hole page | in-development | `feat/hole-details` `b89f917`, migration `20261206120000`, `api/holes` | GEV-55 | D-076; flag OFF, after launch |
| Hole datum/zone per project | unverified | DECISIONS 6 Dec 12:36 PM (Frankie default) | — | Coordinator call, not founder |
| Rig week plan | approved | D-094; D-117 (moved to Later) | GEV-57 | |
| Rig plan caps (hard cap at add-rig, upgrade prompt) | approved | D-133 | — | Not built; billing code needs OK (P-17) |
| Sensor import / telemetry | approved | D-096; Jason 7 Dec 1:44 PM: wait until he says go | GEV-65 | Not started |
| Bit and wear tracking | approved | D-096 | GEV-51 | Q2 |
| Hole map, parent/sibling holes, equipment per-shift charge | proposed | roadmap Later | GEV-63 | idea |

### 4. Requisitions, purchasing, inventory

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Requisitions create/list/status | implemented-live | `api/requisitions` | — | |
| Office requisition needs Manager; Manager self-approve = S4 OFF | unverified | D-013; S4 lives in Admin Settings (launch line) | — | Main has no AppSetting table |
| Admin Settings switches (incl. S4) + history | built-not-live | `AppSetting` model, `api/admin/settings` on `440126c` | — | D-014; prod migration needs OK |
| Receipt intake (scan/upload, extract, FX quote, commit) | implemented-live | `inventory/receipt-intake`, `api/inventory/receipt-intake/*` | — | |
| Receipt follow-up page | implemented-live | `purchasing/receipt-follow-up` | — | |
| Receipts not postable without a requisition | unverified | D-010/A4 | — | Not traced |
| Inventory items, locations, suppliers, movements, issues, merge | implemented-live | `inventory/*`, `api/inventory/*` | — | |
| Usage requests + batches; Field only for assigned projects | implemented-live | `api/inventory/usage-requests` (assigned rig check) | — | D-016 |
| Usage-request item-cost hotfix | built-not-live | `c9462d1` / `hotfix/usage-unitcost` `cc4f0c7` in `440126c` (E-03) | — | D-082 approved publish; not on main |
| C3 linked stock-IN double-count fix, plus follow-up: maintenance-area cost list excludes linked stock-IN and mixed stock expenses count as project cost (D-147) | implemented-live | `398924b` on main (cherry-pick of `77b2a53`, same patch-id), live 7 Dec 4:58 PM CST; GEV-96 follow-up `de90890`, live 6:15 PM CST | GEV-95, GEV-96 (was listed under GEV-33) | Was built-not-live in S1 (`77b2a53` not on main, E-03) |
| Mechanics see item and requisition line costs; Field does not | implemented-live | D-077, D-126 (F-MS2 not a bug) | GEV-80 | Canceled as not a bug |
| Services (truck/crane hire) against project/rig + service invoice file | built-not-live | `services/page.tsx`, `api/requisitions/service-invoice-file` on `440126c` | — | D-017 |
| Fuel: site tank via stock, pump-to-rig expense only | unverified | DECISIONS 1 Dec 7:55 PM (Frankie default from Bore spec) | — | Not traced |
| Landed cost per item (freight/duty allocated later) | in-development | issue Todo, no branch | GEV-23 | Must-have M3; Decimal rewrite needs OK |

### 5. Safety incidents

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Incidents (injury, near miss, damage, vehicle), severity outcome, high-potential flag | implemented-live | `SafetyIncident`; `src/lib/safety-incident-policy.ts` | — | |
| Corrective actions + incident events, closeout | implemented-live | `SafetyAction`, `SafetyIncidentEvent` | — | |
| Reviewers are Manager/Admin only; may verify own follow-up | unverified | D-012 | — | Not traced |
| Hours worked + LTIFR/TRIFR rates | built-not-live | `SafetyHoursWorked`; `api/safety-incidents/hours`, `/rates` on `440126c` | — | D-137: visible to all roles |
| "Report an incident" one blue button, spacing | in-development | `fe682f5` on `fix/launch-layout-cleanup` | — | |
| Fuller industry forms (hazard, environmental, JSA, Take-5, toolbox) | approved | D-055 (staff ask); P-25 waits on dad's samples | GEV-77 | Design blocked on samples |
| Daily rig pre-start checklist + emergency card | approved | D-117 (Later) | GEV-58 | |

### 6. Billing, rates, invoices

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Project rate items incl. unit, stage, depth bands | implemented-live | `ProjectBillingRateItem.depthBandStartM/EndM` on main | — | D-094 depth bands |
| Plod billable lines, billableAmount computed then locked | implemented-live | `DrillReportBillableLine`; `billableAmount` | — | |
| Invoices, payments, change orders, revenue summary | implemented-live | `ProjectInvoice*`, `ProjectChangeOrder`, `api/revenue/summary` | — | |
| Rates import from workbook, FX provenance, live pricing, rate history, billing feed | built-not-live | `scripts/import-project-rates.ts`; wave2 migrations on `440126c` | — | CLI/admin scripts, not self-serve |
| Hourly setup (PACK MOVE SET) + standby billing (M1) | in-development | `20074c8`; also `2194871` on launch-UX/nav-KPI/staff branches | GEV-25 | D-066/D-084; missing from `440126c` |
| Minimum charge per shift per contract | approved | D-094 | GEV-34 | Thin slice; no code |
| Billable vs non-billable standby/delay | approved | D-094 | GEV-35 | Thin slice; no code |
| Min-charge reviewer picker | approved | roadmap B3 | GEV-43 | Pilot |
| Invoice from approved plods, grouped ledger | approved | D-117 (Later) | GEV-60 | |
| BoT daily FX rate table + USD/TZS toggle | in-development | `feat/wave2-fxrate` `4dd5d91` | GEV-21 | D-053, D-093 |
| Billing list recomputed vs stored; stale sign-off code | in-development | P-32 | GEV-81 | Low |
| Cross-company currency roll-up | approved | D-123 (plan, not build) | GEV-75 | |

### 7. Import (staff's own Excel)

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Seed clients/rigs/projects from workbook via Admin review | built-not-live | `scripts/seed-master-data.ts` on `440126c` | — | D-056/D-065 era |
| Historical drilling summaries import + screen | built-not-live | `DrillingSummary`; `drilling-summaries/page.tsx`; `scripts/import-drilling-summaries.ts` | — | |
| Audited replace on re-import | built-not-live | migration `20261204140000_wave2_audited_replace` | — | D-060 |
| Self-serve import: upload, preview, approve, post, void, file (flag OFF) | in-development | `api/imports/*`, `imports/` on `a6c7131`; `ImportBatch/StagedRow/Mapping/Approval` | GEV-18 | Must-have M1 |
| Dad signs off imported totals before they count | in-development | D-090; `imports:approve` grant | GEV-29 | |
| `imports:approve` to Jason's dad and Jason via audited script | approved | D-121 | GEV-30 | |
| Void as undo for posted batches | in-development | D-111; `api/imports/[id]/void` | GEV-18 | |
| Keep files 30 days; staged rows 14 days | approved | D-116 | GEV-30 | Purge cron not built |
| Masters (rigs etc.) created from file only with review | approved | D-118 | GEV-18 | Build later |
| Manager may download original import file (pay, phone columns) | in-development | D-099; `api/imports/[id]/file` | GEV-29 | |
| Import migrations: dry run mid-Jan then live | approved | D-115, D-139 | GEV-32, GEV-37 | |
| Re-upload adds duplicates (M1), 429/413 handling, lows | in-development | Scout findings | GEV-26, 27, 28 | |
| xlsx worker in Vercel bundle | in-development | issue Todo | GEV-31 | |
| Petty cash as expenses; skip BANK/Salaries/pay columns | unverified | DECISIONS 3–4 Dec, "via Frankie" (register: agent-reported) | GEV-18 | |

### 8. Staff access, roles, accounts

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Six roles: Admin, Manager, Staff, Office, Mechanic, Field + role matrix | implemented-live | `src/lib/auth/permissions.ts` | — | No CLIENT role |
| Individual pay only Admin/Manager; Office sees unnamed totals | implemented-live | D-031; money-leak fixes on main (E-02) | — | |
| Cost visibility default + per-role hide toggle | built-not-live | `CostVisibilitySetting`, `api/admin/cost-visibility` on `440126c` | — | F-CT2 bug stands (D-127) |
| Personal account + per-company memberships, company code, invites, join links, verify email, password reset | built-not-live | `Account*`, `Company`, `UserInvite`, `JoinLink` + routes on `440126c` | — | D-041, D-042 |
| Authenticator (TOTP) for Admin/Manager incl. recovery codes | built-not-live | `api/account/2fa/*` on `440126c` | — | D-043, D-084 |
| Admin step-down with last-admin guard | built-not-live | `api/members/step-down` | — | |
| Invite limits 20/person/hour, 100/company/day | unverified | D-059 (memory only) | — | |
| Office/Manager/Admin land on Approvals; Office Add expense | in-development | `5ec6493`, `5bdfbd5` on `fix/launch-ux-quick` | — | D-084; not on `440126c` |
| Mechanics can open (not close) breakdowns | in-development | `c1e91b5` on launch-UX branches | — | D-084; main/launch lack `breakdowns:submit` for Mechanic |
| Per-person switches (add or remove) | in-development | `MembershipGrant` on `a6c7131` (imports only); full work Todo | GEV-24 | Must-have M4; D-090 |
| Field/Mechanic/Staff money view via audited Admin switch | approved | D-112 | GEV-39 | Not built |
| Google sign-in | approved | D-138, deferred by D-143 | GEV-85 | ON HOLD |
| Microsoft sign-in | approved | D-144 | — | Later; no issue |
| Public company sign-up after launch | built-not-live | `choose-company/create`, `api/companies` on `440126c` | GEV-76 | D-124/D-139; flag OFF |

### 9. Reports and exports

| Feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Reports page, summary report, profit/revenue/spending summaries | implemented-live | `reports/page.tsx`, `api/summary-report`, `api/profit/summary` | — | |
| CSV/xlsx exports v1 (Plods, Holes, Expenses, Inventory), flag OFF | in-development | `feat/post-launch-export` `6331f77`; copy on `a6c7131` | GEV-19 | QA Review |
| Five PDF report types in TZS or USD (launch gate; no logo/signature on CSV/xlsx) | approved | D-119 | GEV-20 | No PDF generator yet |
| Monthly cost summary per rig with depth-band columns | approved | gap analysis C1/C2 | GEV-22 | Rides in exports |
| Daily Drill Production file; Field may download | approved | D-113 | GEV-36 | Issue text still says Field cannot |
| Great Excel/CSV pack (no accounting links) | approved | D-096 | GEV-52 | Q2 |
| Stat strips, "Hidden" for gated money (F-NK1, NK3) | in-development | `7571ba7`, `85c4f9f` | GEV-15 | |

---

## B. Other modules (shorter pass)

| Module / feature | Label | Evidence | GEV | Note |
|---|---|---|---|---|
| Multi-company isolation (`companyId` everywhere) | built-not-live | `Company` + 216 `companyId` refs in `440126c` schema | GEV-11 | Plod guard needs multi-company re-review |
| Gevro plans: trial, extend trial, request invoice, platform invoices | built-not-live | `api/plans/*`, `choose-plan`, `platform/invoices` on `440126c` | GEV-69 | Prices D-063; payment code needs OK (P-17) |
| Pilot fee, Enterprise floor, support tiers, no setup fees | approved | D-128–D-134 | GEV-69 | Nothing built or billed |
| Redesign A slice 1 (house style, blue `#0071E3`) | built-not-live | `feat/redesign-a-slice1` `b29ece3` in `440126c` | — | D-072, D-074; D-079 "merge into main" not on main |
| Nav/KPI: single project picker locks app, short More, stat strips | in-development | `feat/nav-kpi-redesign` `6f7a27d` | GEV-15, 16, 17 | D-092 |
| Layout cleanup (one card/spacing system) | in-development | `fix/launch-layout-cleanup` `3d8c0d9` | — | |
| Hide Overview charts on phone | in-development | `73eeba3` | — | D-084 |
| en-GB dates | implemented-live | D-026; en-GB use in `src` | — | |
| Swahili labels | approved | D-084, D-117 | GEV-59 | After launch |
| Notifications v1 (bell + email) | in-development | `50debcc`, migration `20261205230000` | GEV-56 | D-075; flag OFF |
| Resend launch mail | built-not-live | Resend refs on `440126c` | — | |
| Client portal with sign-off (CLIENT role, sign-off OFF by default) | approved | D-048, D-068, D-096 | GEV-50 | Q2; first client TBD (P-24) |
| Maintenance requests, workshop updates, mechanics directory | implemented-live | `maintenance`, `workshop-updates`, `mechanics` | — | |
| Breakdowns; only Field/Admin close after Mechanic marks fixed | implemented-live | `breakdowns`; D-028 | — | Close rule not traced |
| Expenses (manual, analytics), spending, budgets, forecasting, operating costs, labour entries | implemented-live | `expenses`, `spending`, `api/budgets`, `forecasting`, `api/projects/[id]/*` | — | |
| Exploration expenses count in project cost; VAT in cost | unverified | D-053 era / JASON-RULES §3 | — | Not traced |
| AI copilot, alerts centre, data-quality linkage centre, activity log | implemented-live | `api/ai/copilot/*`, `alerts-center`, `data-quality`, `activity-log` | — | Not in any founder decision |
| Workspace launch / demo page | implemented-live | `workspace-launch/` | — | Demo era |
| Payroll built in | approved | D-125 | — | Later; no issue |
| Timesheets, live rig view, web push | proposed | roadmap Later | GEV-64 | idea |
| Documents folder, second approver | approved | D-117 | GEV-61 | Later |
| Dashboard extras (% chips, calendars) | proposed | roadmap stretch | GEV-62 | idea |
| Gevro Connect (IoT/MWD) | proposed | D-085 | GEV-68 | idea |
| Weekly off-site DB backup | proposed | GEV-67 | GEV-67 | idea |
| SKIP list (benchmarking, tenements, store app, accounting links, public API until asked, etc.) | proposed | roadmap §SKIP; D-096 for links/store app | — | Do not build |

---

## Label counts (updated 7 Dec 2026, 7:20 PM CST)

| Label | Pilot-critical | Other | Total |
|---|---|---|---|
| implemented-live | 34 | 6 | 40 |
| built-not-live | 13 | 4 | 17 |
| in-development | 20 | 4 | 24 |
| approved | 34 | 5 | 39 |
| proposed | 1 | 5 | 6 |
| unverified | 8 | 1 | 9 |
| **Total** | **110** | **25** | **135** |

Change since first S1 pass (about 3:15 PM CST): pilot implemented-live 28 → 33, in-development 24 → 20, pilot total 109 → 110 (one new row: busy-server auto retry / storage-full message, OP-7). Other modules unchanged.

Change at 7:20 PM CST sync to prod `de90890`: pilot implemented-live 33 → 34 (C3 row moved from built-not-live; its text now also covers the GEV-96 follow-up), pilot built-not-live 14 → 13, pilot total unchanged at 110. Other modules unchanged.

---

## Contradictions & missing information

1. **The launch line is not the whole launch.** `440126c` lacks main's 52 newer commits (C-15, OP-1 guard, F-HR1, rigs money hotfixes, since 7 Dec 3:12 PM CST the whole GEV-6 offline release: `offline-seal.mjs` and `offline-seal-client.ts` do not exist on `440126c`; it also lacks the GEV-95/GEV-96 stock fixes, live 4:58 PM and 6:15 PM CST) and every 6 Dec founder-approved launch item built after it: hourly setup/standby billing (GEV-25, D-066/D-084), Approvals landing, Office Add expense, Mechanic opens breakdowns, phone charts hidden (D-084), nav-KPI (D-092), layout cleanup, exports, import. GEV-33 must reconcile all of these; its "Prod main = 83f26e8" reference was stale (prod app code was `a145440` from 3:12 PM CST; it is now `de90890`, updated on GEV-33 7 Dec 7:20 PM CST).
2. ~~GEV statuses behind reality~~ **Resolved 7 Dec 3:12 PM CST:** GEV-6 and GEV-7 are Done in Linear and their code (`87015e7`, including `2c60d09`) is live in `a145440`. Replaced by: the launch line now misses the live offline code too, so GEV-33's reconcile must carry it (item 1).
3. **Stale issue text vs newer decisions:** GEV-36 still says Field cannot download the Daily Drill Production file (reversed by D-113). GEV-49 still says it waits for the water migration OK (approved for the launch stack by D-120) and sits in the Pilot project. GEV-39's title still lists J5, J6, retention, Field money view, J8 and second approver as open (answered by D-112–D-121). The Later & Ideas project lists cross-company roll-up on its skip list (approved to plan by D-123, GEV-75).
4. **Duplicate or competing copies:** Google sign-in has two issues (GEV-78 "off until OAuth env", based on superseded D-052; GEV-85 per D-138/D-143). Exports exist on two branches (`6331f77` and inside `a6c7131`). Setup/standby billing has two migrations (`20261205120000` on `20074c8`, `20261206153000` on the launch-UX stack), and GEV-25 points at the older one.
5. **Approved but not merged anywhere:** D-079 says Redesign A slice 1 merged into main. It is on `440126c` only. D-082's item-cost hotfix is also off main (E-03). ~~The C3 fix is also off main (E-03), so the C3 double-count bug is still live.~~ **Resolved 7 Dec 4:58 PM CST:** the C3 fix is live on main as `398924b` (GEV-95), with the GEV-96 follow-up `de90890` live at 6:15 PM CST.

Also missing or unclear (internal, not Jason questions): enforcement of several 1 Dec workflow rules (self-approval, receipts need a requisition, safety reviewer, breakdown close, fuel routing) was not traced in code in S1. No GEV issues exist for Microsoft sign-in (D-144) or built-in payroll (D-125). The AI copilot, forecasting and alerts are live but appear in no founder decision or roadmap. This inventory is tracked on GEV-86 (S1) in the Linear project "Gevro Product Map & Design System" (decision D-145), and the Linear copy of this doc lives in that project.

## Questions for Jason

None new. Every product question raised in S1 is already answered in the Decision Register or JASON-RULES, or is an open item already tracked (P-24 first portal client, P-25 safety-form samples, sensor details on GEV-65). The contradictions above are internal fixes for Frankie and Forge, not founder questions.

## Unverified (could not confirm in S1)

Code enforcement of D-008, D-012, D-013, A4 receipts, D-028 breakdown close, fuel routing, exploration/VAT cost treatment, D-059 invite limits, import column rules (agent-reported), hole datum per project (coordinator default). Production = `de90890` (since 7 Dec 6:15 PM CST) comes from git (`origin/main` = `de90890`, checked 7:20 PM CST) and the GEV-95/GEV-96 release notes; earlier `a145440` came from Frankie's 3:12 PM CST release note; no Vercel check, per brief.

Skills used: product-and-workflow-excellence, brainstorming, in-your-own-words, principle-experience-first
