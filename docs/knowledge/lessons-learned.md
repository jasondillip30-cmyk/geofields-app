# Known Issues & Lessons Learned

> Mirror of the canonical Linear document [Known Issues & Lessons Learned](https://linear.app/gevro/document/09-known-issues-and-lessons-learned-7077e02edfdc). Edit Linear first; this copy may lag. Mirrored 7 Dec 2026 (GEV-74).

Owner: Frankie. Every agent adds its own findings. Canonical copy: Linear document in team GEV. GitHub mirror: `docs/knowledge/lessons-learned.md`.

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
| T-11 | 2 Dec | Neon free tier restores only 6 hours back. | Neon Scale (30-day rollback). | No backup promise to customers beyond the plan's window. |
| T-12 | 1 Dec | Demo script steps broke on role rules close to the freeze. | Change the script, not the code, near a freeze. | Scout dry-runs the script against the real roles early. |
| T-13 | 6 Dec | A reused QA database had no `_prisma_migrations` table (built with `db push`), so it could not serve as Preview. | New Preview database. | Every database that receives migrations is created by `prisma migrate`. |
| T-14 | 4 Dec | A recompute-if-null branch for report amounts was dead code: the column is NOT NULL DEFAULT 0. | Recompute only when stored is 0, the row has billable lines, and it is not before project start. | Check the column's real constraints before writing null handling. |
| T-15 | 4 Dec | Rollback SQL failed on a second run. | Archive step runs only when history exists; tests run every down migration twice. | Rollbacks must be re-runnable. |
| T-16 | 4 Dec | Decimal-place limits were checked after normalising, so trailing zeros slipped through. | Check the typed text before normalising. | Validate what the user typed, not the cleaned value. |
| T-17 | 7 Dec | The box cannot open Postgres connections: port 5432 hangs at the egress proxy, so `prisma migrate` and `psql` to Neon fail from the box. | Approved live migrations are applied through the Neon connector's `run_sql_transaction`: duplicate or safety check plus the `_prisma_migrations` row (sha256 checksum) in one transaction, after a Neon restore branch and a recount. First used for GEV-8 on 7 Dec 12:54 AM CST. | Use this path for every approved live migration from the box; never skip the restore branch, recount or migrations row. Each live migration still needs Jason's specific OK. |

## Known issues still open

Tracked in Linear, not here: GEV-6 (C-18 F-OS1, F-OS2, F-OS3, OP-7, OP-8, P4), GEV-80 (F-MS2), GEV-81 (billing list amount, stale sign-off code), GEV-7 and GEV-8 (plod duplicates), GEV-9 (F1), GEV-10 (offline round 2), GEV-11 (plod guard without `companyId`), GEV-26 to GEV-31 (import bugs and gaps), GEV-25 (no Sentinel review file yet), GEV-15 (delta `55b0d6a..7b3b7ac` not re-checked), F-LR4 parallel resends can issue two tokens (`reviews/launch-integrated-sentinel.md`, post-launch list), and the C3 double-count fix (last listed open in `STATUS.md`, not verified since).
