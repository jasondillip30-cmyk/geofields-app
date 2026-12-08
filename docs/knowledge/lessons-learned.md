# Known Issues & Lessons Learned

**Canonical home: this file (GitHub, `docs/knowledge/lessons-learned.md`).** Every agent adds its own lessons in the PR or issue where the mistake or fix happened; Frankie reviews. Linear pointer: [09 Known Issues & Lessons Learned](https://linear.app/gevro/document/09-known-issues-and-lessons-learned-7077e02edfdc). Open defects live in Linear as GEV issues; this file records the lesson.

Each entry: what went wrong, the fix, and the prevention. Add new entries at the end with the date. Never delete old ones; mark them `resolved` or `superseded`.

Each entry: what went wrong, the fix, and the prevention measure. Add new entries at the end with the date. Do not delete old ones; mark them `resolved` or `superseded`.

## Process lessons

| # | Date | What went wrong | Fix | Prevention |
|---|---|---|---|---|
| L-01 | 2–6 Dec | Forge hand-wrote code without Codex hitting a limit (GF-9 follow-up, integration, Preview-DB guard `b71fae5`, several 5–6 Dec rounds). Jason had to restate the rule on 6 Dec. | Rule restated (D-088). | Commits and reports name the author (Codex model, or "hand-coded" with the reason). Sentinel checks it in review. Hand-coding before a Codex run goes to Jason (open case: `d729496`, `5d15307`, P-10). |
| L-02 | 4–6 Dec | The launch plan parked items staff had asked for (import run, exports, landed cost, permission grants). Jason had to repeat on 6 Dec that staff don't get the app until they are done. | One launch with four must-haves (D-089). | Every plan is checked against the Decision Register and `specs/staff-feedback-coverage-2026-12-04.md` before it goes to Jason. |
| L-03 | 6 Dec | A CSS spacing pass shipped, but the project picker, More menu and oversized number boxes Jason called out were not in it. | Mockups first, then approval (D-092). | Each Jason ask becomes an issue with his words as acceptance criteria. |
| L-04 | 5 Dec | Forge's first Redesign A build did not match the approved mockups. | The mockups in `redesign/round1/after/` became the spec. | Approved mockups are linked on the issue; Scout compares screens to them. |
| L-05 | 6 Dec | An agent wrote an approval into team rules before Jason's words were checked. Sentinel refused to treat it as fact. | Frankie quoted Jason's words (10:29 PM OP-1). | An agent's say-so is never approval. Quote Jason's words, with time, on the issue. |
| L-06 | 6 Dec | Atlas got a stale brief ("GeoFields pays list price") after Jason had made GeoFields a free pilot. | Atlas followed JASON-RULES.md instead. | Briefs are checked against JASON-RULES.md and the Decision Register before sending. |
| L-07 | 6 Dec | Specs recorded agent defaults as Jason's decisions (for example dad's `imports:approve` grant, "void as undo"). | Sentinel flagged them. | Label defaults "default until Jason answers" and list them in Pending Founder Approvals. |
| L-08 | 7 Dec | Frankie told Jason the shared-phone fix was in testing; Scout had tested the older sha and failed it. | Correction sent to Jason. | Before reporting a status, check the verdict's sha matches the issue tip. |
| L-09 | 2 Dec | "Atlas" meant the coordinator in old docs and the CFO later. | Renamed: Frankie is coordinator, Atlas is CFO only. | One name per role, everywhere. |
| L-10 | 1–6 Dec | Decisions were spread over chats, `DECISIONS.md`, `JASON-RULES.md` and memory. Some were only in Frankie's main chat. | This knowledge base (GEV-74). | Daily capture into the Decision Register with quotes. |
| L-11 | 7 Dec | An agent's "founder go-ahead" was treated as recorded before the words were in JASON-RULES or the Decision Register (Forge cited a 3:15 AM go-ahead for `195e4bf`; Sentinel could not find it). | Recorded as D-135. | Treat an agent's "founder go-ahead" as unconfirmed until the words are in JASON-RULES or the Register. |
| L-12 | 7 Dec | The F-L8 question put to Jason called it the "client rates list (finance)", but F-L8 is GET /api/safety-incidents/rates (LTIFR/TRIFR injury rates), on the launch line only, not on main. His "finance roles only" answer (D-127) therefore rests on a mislabelled question (D-136). | P-34 F-L8 reopened; GEV-84 on hold pending re-confirmation. | Before asking the founder about a QA finding, read the finding's source (route, file) and describe it in plain words that match the actual thing. |
| L-13 | 7 Dec | `2c60d09` (GEV-6, 4:46 AM) was hand-coded after Codex was back (4:25 AM), but was described as "Codex review fixes". A read-only Codex review is not a write. D-135 covered `195e4bf` only. | Jason accepted `2c60d09` this once (D-141, widget t668s2972, 1:53 PM). | A Codex exception covers one sha only. Every new hand-coded commit needs its own recorded basis. Calling it "Codex fixes" when Codex only reviewed is a provenance error to catch at review (Sentinel). |
| L-14 | 7 Dec | Same case (Forge). A read-only Codex review was treated as if it were a Codex write. | Forge disclosed the hand-coding on GEV-6 and added a Codex re-review of `2c60d09` as the record. | A read-only Codex review is never a basis for hand-coding. Probe Codex and save the failed-run log before any hand edit, and put the log path in the commit (Forge). |
| L-15 | 7 Dec | Sentinel (S6 review of the Figma pilot screens, GEV-91): design notes need the same role and approver check as code. Sentinel found three errors in the S5 design notes: Admin Settings drawn as an Admin/Manager screen, the import screen skipping the approver sign-off, and Office drawn as approving requisitions, against D-013. A wrong approver, or an Admin-only control drawn on a wider-role screen, can cause a server-side gate regression if someone builds from it. | Bore corrected all three in Figma (checked 7 Dec: nodes 57:1485-87, 64:338, 57:511, 57:1640). | Before a design note is used as a build source, check every role, approver and Admin-only claim against the app and the founder rules. |
| L-16 | 7 Dec | Sentinel: GEV-97 (`6e1d7b7`) fixed the Executive Overview route (`/api/cost-tracking/summary`) so project and rig cost leave out stock replenishment, and it was called a match with `/reports`. Scout then found two other bases still differ: link-only expenses are attributed by the linked project/rig in the Overview but by the expense's own project/rig in `/reports` (GEV-99 F-1), and the Overview budget table uses a third basis that counts replenishment (GEV-99 F-2). | GEV-99 (open) asks for one explicitly named shared cost basis. | When a dashboard card and a report must show the same number, name the shared basis in the ticket (which ids decide the project/rig, and which rows count) and test the routes against each other, not one route alone. |
| L-17 | 8 Dec | Sentinel (GEV-99 reviews): a brief once wrongly said Office lacks `finance:view` (JASON-RULES line 65 says Office has it). | Recorded as a lesson. | When a brief states who has which permission, take it from `permissions.ts` and cite the rule. |
| L-18 | 8 Dec | Sentinel (GEV-99 reviews): one shared helper serves routes with different permissions. `/api/summary-report` returns money behind `reports:view` alone (latent P3, S99-6, tracked in GEV-101). | Tracked in GEV-101. | Record that the routes' role sets match today but could diverge. |
| L-19 | 8 Dec | Sentinel (GEV-99 reviews): a shared cost basis dropped amounts of 0 or less at the classifier, so every route using it inherited the drop (credits fell out of budget rows). | Credits restored in GEV-99 (D-150). | Every route that uses a shared cost basis inherits a drop at the classifier. Cross-route tests should include a credit or negative row. |

## Technical lessons

| # | Date | What went wrong | Fix | Prevention |
|---|---|---|---|---|
| T-01 | 1–2 Dec | Pushing a branch made a Vercel Preview that used the production database. | Separate Preview database and host guards. | Never push until the Preview DB is confirmed isolated; guard env vars on every seed or destructive script. |
| T-02 | 1 Dec | GitHub `main` was not what was live (releases went out by Vercel CLI). | Compare the real deployment first. | Release checklists start with the live deployment sha. |
| T-03 | 1 Dec | Vercel Authentication on the demo protected only per-deployment URLs, not the main alias. | Jason accepted app-login only for the demo. | Check which URLs a protection setting covers. |
| T-04 | 3 Dec | Contract migration `100500` applied before the new app is live breaks every write of the old app (23502). | Contract migrations moved to a separate post-deploy step with a down file. | Expand-then-contract; contract steps never run in `prisma migrate deploy`. |
| T-05 | 5 Dec | The drilling-reports API leaked money fields (`billableAmount`, `contractRatePerM`) to Field and Staff on prod. | Money-leak fixes deployed in two steps (`3fa26b1`, then the L1–L14 sweep). | Cost visibility is enforced server-side in every API and page; Sentinel sweeps new routes. |
| T-06 | 6 Dec | Rigs showed $0 profit when the profit call failed (F-HR1), painting hidden money as zero. | GEV-13. | Omit money that is unknown or hidden; never show it as zero. |
| T-07 | 6 Dec | OP-1: two devices syncing the same plod both saved (no DB uniqueness). | Advisory-lock guard (GEV-7) and a partial unique index (GEV-8). | Duplicate checks must be atomic, not check-then-insert. |
| T-08 | 6 Dec | OP-2: on a shared phone, user B offline saw A's queue and recorded as A. | Per-user WebCrypto seal (GEV-6). | Offline data is scoped to its owner. Test shared phones on real devices. |
| T-09 | 7 Dec | F-OS3: unsent plods older than 30 days (phone clock) were deleted silently. | Rule: never delete silently; warn at 30 days; delete only on the owner's confirmation; Sentinel conditions (GEV-6). | Any data-expiry rule gets a product review; a security control must not silently destroy work. |
| T-10 | 6 Dec | The offline `billingVersion` hash is unsalted and can leak rates (F1). | Server-side HMAC (GEV-9). | Do not expose derived values that can reverse sensitive inputs. |
| T-11 | 2 Dec | Neon free tier restores only 6 hours back. | Neon Scale (30-day rollback). | No backup promise to customers beyond the plan's window. On 7 Dec the project was on Scale but its history window was still 6 hours (T-18). |
| T-12 | 1 Dec | Demo script steps broke on role rules close to the freeze. | Change the script, not the code, near a freeze. | Scout dry-runs the script against the real roles early. |
| T-13 | 6 Dec | A reused QA database had no `_prisma_migrations` table (built with `db push`), so it could not serve as Preview. | New Preview database. | Every database that receives migrations is created by `prisma migrate`. |
| T-14 | 4 Dec | A recompute-if-null branch for report amounts was dead code: the column is NOT NULL DEFAULT 0. | Recompute only when stored is 0, the row has billable lines, and it is not before project start. | Check the column's real constraints before writing null handling. |
| T-15 | 4 Dec | Rollback SQL failed on a second run. | Archive step runs only when history exists; tests run every down migration twice. | Rollbacks must be re-runnable. |
| T-16 | 4 Dec | Decimal-place limits were checked after normalising, so trailing zeros slipped through. | Check the typed text before normalising. | Validate what the user typed, not the cleaned value. |
| T-17 | 7 Dec | The box cannot open Postgres connections: port 5432 hangs at the egress proxy, so `prisma migrate` and `psql` to Neon fail from the box. | Approved live migrations are applied through the Neon connector's `run_sql_transaction`: duplicate or safety check plus the `_prisma_migrations` row (sha256 checksum) in one transaction, after a Neon restore branch and a recount. First used for GEV-8 on 7 Dec 12:54 AM CST. | Use this path for every approved live migration from the box; never skip the restore branch, recount or migrations row. Each live migration still needs Jason's specific OK. |
| T-18 | 7 Dec | Neon project is on the Scale plan, but its history window is still 21,600 seconds (6 hours), not 30 days. | Resolved 7 Dec 2:44 AM CST: set to 2,592,000 seconds (30 days) and read back (D-110, E-06). The API did not report a cost figure. Other project settings unchanged. | After any plan change, read the project setting, not just the plan name. |
| T-19 | 7 Dec | Vercel's ignoreCommand uses inverted exit codes (0 skips, 1 builds). Never use HEAD^ as the base, because Vercel deploys only the tip of a multi-commit push. | PR #3: compare only to VERCEL_GIT_PREVIOUS_SHA, and build when it is missing or is not in the depth-10 clone, on preview and production. | Never use HEAD^ as the ignore-step base. Exit 0 cancels the build; exit 1 builds. |
| T-20 | 7 Dec | Unsent work must never be deleted silently by the device clock (F-OS3). A wiped persisted time anchor can come back if its in-memory copy is left behind. | Retention "now" comes from server time; a missing or garbage value fails closed (GEV-6, `195e4bf`). After wiping a persisted anchor, also clear its in-memory copy, or the next save writes it back. | Never use the phone clock as retention "now". Fail closed on a bad server-time value. Clear memory when clearing storage. |


## QA process lessons (from Scout, 7 Dec history audit)

| # | Lesson | Source |
|---|---|---|
| Q-01 | Never use Forge's worktrees or databases (`/workspace/wt-forge-*`, ports in use by Forge). Check `ss` first, pick distinct ports, kill only your own recorded processes. | Scout reports 6-7 Dec |
| Q-02 | Verify the sha with `git rev-parse` in your own worktree. Do not give a verdict on a sha that does not build alone (`2b41db9`). | `2b41db9`, `5fe2828` reports |
| Q-03 | A commit that lands a failing test before its implementation can break the build on its own. Check each sha builds. | Staff-access M1, fixed by `888e753` |
| Q-04 | Browser session cookies must reach disk before a hard kill, or a relaunch looks signed out. Playwright's injected cookie takes about 20 s to flush, so offline kill tests need about 45 s settle, or log in for real earlier. | `28c3500` F-OS1 check; Forge, 7 Dec, `195e4bf` handoff |
| Q-05 | Interaction and `test-qa-*` failures are often fixture or port pinning, not product bugs. Confirm against the API and the page before filing. Official suites must not be hard-wired to Forge's database. | `7b3b7ac` I-2, GEV-83 |
| Q-06 | Money-leak assertions walk JSON keys or use bounded patterns. Loose numbers and unescaped dots match timestamps and ids (flaky 5-13%). | `89c1e5c` (c), GEV-83 |
| Q-07 | A CONDITIONAL PASS lists its open conditions. A narrow check is not a full retest. | `28c3500` check |
| Q-08 | An agent's claim is not Jason's approval; a Scout PASS is not a deploy; Linear Done is not independent verification (GEV-7 text said "waiting on Scout PASS" after it passed; GEV-8 was applied but never independently verified). | Scout recovery file D.4 |
| Q-09 | Redact emails in evidence, delete env files, tokens and database directories on cleanup; evidence goes under `/workspace/qa-evidence/`. | Standing Scout practice |

## Recurring bug patterns

| Pattern | Seen | Status |
|---|---|---|
| Hidden money shown as `$0` instead of omitted or "Hidden" | F-NK2 locked `/rigs`, F-CT5 tiles, F-RA4, money-leak sweeps (4-6 Dec). The inverse over-fix, F-HR1 "Hidden" for a true $0, fixed at `83f26e8`. | Instances fixed. Watch for more. |
| 429 or 503 answered with the wrong status or message | W1 upload busy 429 shown as 400 (GEV-27); pool timeout 500 fixed to 503 at `5fe2828` | W1 open |
| Offline client ignores Retry-After; one refused row stalls the queue | OP-7, OP-8, F-OS6 (GEV-6) | Open |
| 403 vs 404 reveals whether a batch exists | Import mutations (GEV-26) | Open, Low |
| Cost toggle ON for a role without `finance:view` reveals amounts | F-ST1 fixed; F-CT2 not re-verified (GEV-84) | Needs retest |
| Continuity is case-sensitive while the unique key folds case (`bh-` and `BH-` give 409) | `5fe2828` handoff | Known, not filed |

## Known issues still open

Tracked in Linear, not here: GEV-6 (C-18: F-OS2 to F-OS6, OP-3, OP-7, OP-8, P4), GEV-80 (F-MS2), GEV-81 (billing list amount, stale sign-off code), GEV-82 (0 m / 0 h and inverted depths accepted), GEV-83 (QA test debt), GEV-84 (F-M1, F-L8, F-CT2), GEV-9 (F1), GEV-10 (offline round 2), GEV-11 (plod guard without `companyId`), GEV-26 to GEV-31 (import bugs and gaps), GEV-25 (no Sentinel review file yet), GEV-15 (delta `55b0d6a..7b3b7ac` not re-checked), F-LR4 parallel resends can issue two tokens (`reviews/launch-integrated-sentinel.md`, post-launch list).

Checked 7 Dec: the C3 double-count fix (`77b2a53`) is **not** on `main` and not in production (Register E-03). It is part of the launch stack (GEV-33).

