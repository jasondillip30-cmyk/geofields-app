# Gevro product inventory — S1 Discovery (reconciled)

Owner: Bore. Written Mon 7 Dec 2026, about 3:15 PM CST. Stage S1 only (Figma not touched). Docs only; nothing in the app repo was changed.

**Labels (exactly one per row):** `implemented-live` = on `origin/main` (prod main; latest app-code commit `81ffaf1`, deployed per register E-05; everything after it on main is docs/CI only) · `built-not-live` = on launch line `440126c` (`release/launch-integrated`, 377 commits ahead of main, 30 behind) · `in-development` = on a feature/hotfix branch or open GEV issue with code · `approved` = founder-approved, no code found · `proposed` = Bore/agent proposal or idea, not approved · `unverified` = could not confirm.

**Sources:** repo read-only (git `merge-base --is-ancestor`, `ls-tree`, `git grep` on `origin/main`, `440126c` and branch tips; Codex `gpt-6-luna`/low scan of main, matched by rg), Linear GEV (85 issues, 7 projects, KB home, Decision Register D-001–D-144 incl. E-01–E-06, Pending Approvals), `JASON-RULES.md` (to 1:55 PM 7 Dec), `history-recovery/bore.md`, `specs/roadmap-beat-coreplan.md`, `research/coreplan-gap-analysis-2026-12-06.md`. Newest decision wins; superseded ones noted.

**Branch tips used:** RC `integration/fsd49-50-rc` `87015e7` (= main + GEV-6 offline fix) · `feat/staff-access-foundations` `a6c7131` (import, exports copy, grants; on top of launch + launch-UX + nav-KPI) · `feat/nav-kpi-redesign` `6f7a27d` · `fix/launch-ux-quick` `2596df9` · `feat/post-launch-export` `6331f77` · `feat/post-launch-notifications-v2` `50debcc` · `feat/hole-details` `b89f917` · `feat/post-launch-setup-standby-billing-v2` `20074c8` · `feat/wave2-fxrate` `4dd5d91` · `feat/post-launch-plans` `85fc524`.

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
| Duplicate-plod guard (advisory lock, 409/replay, shift always set) | implemented-live | `81ffaf1` merge on main, deployed (E-05) | GEV-7 | Linear still says Ready for Release |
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
| Shared-phone owner scope, storage.persist, autosave (C-18, OP-2..OP-6, F5) | in-development | `hotfix/offline-owner-scope` `2c60d09` in RC `87015e7` | GEV-6 | Ready for Release; D-141 one-time OK |
| Stay signed in offline after restart; lock only on sign-out | in-development | D-101; GEV-6 | GEV-6 | |
| Expired login with signal locks phone until online sign-in | in-development | D-107 | GEV-6 | |
| Unsent plods never silently deleted; 30-day warning; owner-verified discard | in-development | D-108 | GEV-6 | |
| Offline billingVersion as server HMAC (rate leak to Field) | in-development | issue Todo | GEV-9 | No branch found |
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
| C3 linked stock-IN double-count fix | built-not-live | `77b2a53` not on main (E-03) | GEV-33 | Bug still live on main |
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

## Contradictions & missing information

1. **The launch line is not the whole launch.** `440126c` lacks main's 30 newer commits (C-15, OP-1 guard, F-HR1, rigs money hotfixes) and every 6 Dec founder-approved launch item built after it: hourly setup/standby billing (GEV-25, D-066/D-084), Approvals landing, Office Add expense, Mechanic opens breakdowns, phone charts hidden (D-084), nav-KPI (D-092), layout cleanup, exports, import. GEV-33 must reconcile all of these; it still says "Prod main = 83f26e8" (stale; app code is now `81ffaf1`).
2. **GEV statuses behind reality:** GEV-7 says Ready for Release, but the guard is merged on main and deployed (E-05). GEV-6 names branch `@ 96bcef4`; the reviewed code is `2c60d09` in RC `87015e7`.
3. **Stale issue text vs newer decisions:** GEV-36 still says Field cannot download the Daily Drill Production file (reversed by D-113). GEV-49 still says it waits for the water migration OK (approved for the launch stack by D-120) and sits in the Pilot project. GEV-39's title still lists J5, J6, retention, Field money view, J8 and second approver as open (answered by D-112–D-121). The Later & Ideas project lists cross-company roll-up on its skip list (approved to plan by D-123, GEV-75).
4. **Duplicate or competing copies:** Google sign-in has two issues (GEV-78 "off until OAuth env", based on superseded D-052; GEV-85 per D-138/D-143). Exports exist on two branches (`6331f77` and inside `a6c7131`). Setup/standby billing has two migrations (`20261205120000` on `20074c8`, `20261206153000` on the launch-UX stack), and GEV-25 points at the older one.
5. **Approved but not merged anywhere:** D-079 says Redesign A slice 1 merged into main. It is on `440126c` only. D-082's item-cost hotfix and the C3 fix are also off main (E-03), so the C3 double-count bug is still live.

Also missing or unclear (internal, not Jason questions): enforcement of several 1 Dec workflow rules (self-approval, receipts need a requisition, safety reviewer, breakdown close, fuel routing) was not traced in code in S1. No GEV issues exist for Microsoft sign-in (D-144) or built-in payroll (D-125). The AI copilot, forecasting and alerts are live but appear in no founder decision or roadmap. No Linear project "Gevro Product Map & Design System" and no S1 issue exist yet.

## Questions for Jason

None new. Every product question raised in S1 is already answered in the Decision Register or JASON-RULES, or is an open item already tracked (P-24 first portal client, P-25 safety-form samples, sensor details on GEV-65). The contradictions above are internal fixes for Frankie and Forge, not founder questions.

## Unverified (could not confirm in S1)

Code enforcement of D-008, D-012, D-013, A4 receipts, D-028 breakdown close, fuel routing, exploration/VAT cost treatment, D-059 invite limits, import column rules (agent-reported), hole datum per project (coordinator default). Whether production = `81ffaf1` today was taken from register E-05 (no Vercel check in S1, per brief).

Skills used: product-and-workflow-excellence, brainstorming, in-your-own-words, principle-experience-first
