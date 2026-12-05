# Cost visibility toggle (Wave 2, dec4 spec §1)

Per company and per role, an Admin decides who sees costs: project money, expenses, invoices, revenue, margins and billing rates (not pay).

- Defaults (no stored row): ON for Admin, Manager, Office; OFF for Staff, Mechanic, Field. Table `CostVisibilitySetting` (migration
  `20261204160000_wave2_cost_visibility`, additive; rollback drops the table and every role returns to its default).
- Change: `PUT /api/admin/cost-visibility` `{ role, value, expectedValue, reason }`, Admin only, reason 5-300 chars, optimistic version (stale or
  racing change = 409), audit entry in the same transaction (module `admin_settings`, entityType `cost_visibility`, who, old -> new, reason;
  shown in Settings history, Admin only). UI: Settings > Cost visibility.
- Only takes away: OFF denies `finance:view` / `finance:edit` on top of the role matrix (API guard, fresh read per request, fails closed);
  ON never grants a permission a role does not have.
- Admin can be hidden: the settings page and API depend on `settings:manage` only, never on the toggle, so an Admin can always turn costs back on.
- One helper (`src/lib/cost-visibility.ts` `redactCostFields`, server `canSeeCosts`) drives: the audit log, the drilling reports list (billable
  amounts, rates, contract values, approved-billable stats show "hidden"), the drilling summaries API and screen (billable amount and basis only
  when allowed), the spending drilling-report routes and project operating costs. The session returns `costsVisible`; `AccessGate` and the
  drilling report screen use it, so money pages and figures disappear for a hidden role.
- Server pages do not read money when costs are OFF: the project page does not select the contract fields or the rate-line rates (`projectPageQuery` in `src/lib/cost-visibility-pages.ts`), and the rig page does not select report amounts or carry requisition estimates. The decision is made before the query.
- List counts: the redaction hides every key in COST_KEYS (`total`, `amount`, `price`, `revenue`, ...), so a record COUNT must not use one of those names. The expenses list's `meta.counts.totalCount` is a record count (renamed from `counts.total`, which came back as "hidden"); it stays a number when costs are OFF. A sweep of every response a Manager can still reach with costs OFF (expenses, drilling reports, projects, inventory expenses, summary report, the status/PATCH echoes, audit logs) found no other count hidden: the drilling-reports list keeps `counts.total` outside the redaction (only `data` and `stats` are redacted), and the spending, requisition-queue and approvals counts sit on routes that are denied outright while costs are hidden or are not redacted. Rule for new lists: name a count `totalCount` (or similar), never `total`. `scripts/test-mc-cost-counts-db.ts` sweeps those routes and fails if any count-like path is hidden.
- Not yet: the per-person override on the membership (spec §1, Employees screen); nav items for money pages still follow the role matrix
  (the pages and APIs deny); receipt file access is unchanged.
