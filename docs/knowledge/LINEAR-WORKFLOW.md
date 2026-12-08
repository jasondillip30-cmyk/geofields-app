# How Gevro uses Linear

Owner: Frankie (Product Manager). Effective 7 Dec 2026 (Jason): Linear is Gevro's central project management system. Read this before any task. It sits under `JASON-RULES.md`; if the two disagree, JASON-RULES wins. Never put secrets, passwords, tokens or connection strings in Linear.

## Where things are
- Workspace: https://linear.app/gevro   Team key: **GEV**   (issue ids look like GEV-6)
- Only Jason has a Linear user. Agents do not have their own Linear users, so **agent labels are the assignment**.
- Projects: Hotfixes & Stability (now) · Launch Must-Haves (milestones M1 Self-serve import, M2 Exports and PDF TZS/USD, M3 Landed cost, M4 Per-person permissions, Practice run and launch; target Feb 25 2027, likely Mar 10) · Nav & UX Redesign · Pilot (6 weeks after go-live) · Q2 2027 Beat-CorePlan · Later & Ideas · Business & Finance (Atlas).
- The first four issues (GEV-1 to GEV-4) are Linear's own onboarding tips. Ignore them.

## Statuses (exact names, use only these)
Backlog · Todo · In Progress · QA Review · Security Review · Ready for Release · Done · Canceled · Duplicate
(There is also a leftover status called "In Review" from Linear's template. Do not use it. Jason may delete it.)

| Status | Meaning | Who acts |
|---|---|---|
| Backlog | Not started. Without the `idea` label = planned after launch (approved in principle). With `idea` = not approved, never start. | nobody yet |
| Todo | Approved and ready to start now. | the owner |
| In Progress | Being built or worked. | the owner (Forge builds; Codex writes code per JASON-RULES) |
| QA Review | Built; waiting for independent testing. | Scout |
| Security Review | Scout passed (or the item is security-only); waiting for Sentinel. | Sentinel |
| Ready for Release | Scout PASS and Sentinel approval are both linked. Waiting to ship. | Frankie coordinates; Jason approves where required |
| Done | Shipped and verified (or the task is finished). | none |
| Canceled | Will not be done. Say why in a comment. | none |
| Duplicate | Same as another issue. Set "duplicate of". | none |

Normal flow for software: Backlog -> Todo -> In Progress -> QA Review -> Security Review -> Ready for Release -> Done.
Findings go back to In Progress (same owner). Re-tests use the `targeted-retest` skill and only re-check what changed.

## Ready for Release needs evidence (no exceptions)
Before an issue moves to Ready for Release, a comment on the issue must contain:
1. **Scout PASS**: path of the report (for example `qa/<name>-<sha>.md`), the commit sha tested, verdict PASS (a CONDITIONAL PASS must list the conditions and say they are closed).
2. **Sentinel approval**: path of the review (for example `reviews/<name>-sentinel.md`), commit sha, verdict APPROVED (CONDITIONAL APPROVAL must say which conditions are closed). A security approval is not permission to deploy.
3. The branch and final commit sha.
Frankie (or anyone) must send an issue back to QA Review or Security Review if the sha changed after the verdicts.

## Who may release what
- **Code-only change** with Scout PASS + Sentinel approval: deploy without asking first (Jason's 6 Dec publish rule). Frankie tells Jason afterwards. Then Done.
- Anything on the `migration` label, feature flags turned on for users, opening staff sign-in, the real data import, secrets/env vars, snapshots/copies/restores, the big launch stack, payment/billing code, spending, subscriptions, pricing, legal, agent permissions, major strategy: **needs Jason's specific OK. Label `needs-founder-approval`**, quote his words in a comment before acting. Do not infer approval.
- Nothing in production changes because an issue says so. The issue records the decision; it does not grant it.

## Ownership (one owner per issue)
- Every issue has exactly **one** `agent:<name>` label: the accountable owner. It stays the same while the issue moves through QA Review and Security Review. The status tells you who acts next (Scout in QA Review, Sentinel in Security Review).
- Labels: `agent:frankie` (coordination, founder questions, release logistics), `agent:forge` (all app code; only Forge edits app code), `agent:bore` (product, workflow, specs, research), `agent:sentinel` (security and release review), `agent:scout` (independent QA), `agent:atlas` (finance, pricing, strategy, cost tracking).
- **Agents work only on issues carrying their own label in Todo or In Progress** (or a review status that names them). Do not start Backlog items. Do not take another agent's issue. If you think work is needed, comment or ask Frankie to create it.
- Before creating an issue, search by keyword to avoid duplicates. If you find one, comment on it instead. If two exist, mark one Duplicate.
- Blocked? Set the "blocked by" relation, comment what you need, and **pick up the next assigned issue**. Do not wait idle.
- Go idle right after reporting. Do not poll Linear in a loop; Frankie runs the daily check.

## Branches, commits and GitHub links
- New branches: `gev-<number>-short-name`, for example `gev-16-navkpi-block2`. Linear shows the exact name on each issue ("Copy git branch name"; it starts with jasondillip30/ and that also works).
- Put the issue id in every commit message or PR title: `GEV-16 ...`. That is what links commits and PRs to the issue through the GitHub integration.
- Existing branches (for example `hotfix/offline-owner-scope`) keep their names; the issue description names the branch and sha. Add the issue id to new commits on them.
- Do not write `#` followed by digits (like #1) in descriptions: Linear turns it into a pull-request link.
- Branches are pushed to GitHub only when the task brief allows it (JASON-RULES).

## Priority (Linear field) and our P0-P4
P0 = Urgent · P1 = High · P2 = Medium · P3 and P4 = Low. Security/data-integrity P0 issues are escalated to Jason at once.

## Labels
- Type: `Bug`, `Feature`, `Improvement` (Linear defaults), `security`, `qa`, `hotfix`, `migration`, `needs-founder-approval`, `idea`.
- Area: `area:import`, `area:exports`, `area:landed-cost`, `area:permissions`, `area:offline`, `area:nav-ux`, `area:drilling`, `area:platform`, `area:business`.
- Agent: `agent:frankie|forge|bore|sentinel|scout|atlas`.

## What each issue should contain
Owner · branch and sha · what and why (customer value) · acceptance · risks · source files (`specs/`, `qa/`, `reviews/`) · gate (who must pass it, what needs Jason). Evidence goes in comments as file paths and shas, not pasted logs. Short, plain wording, Chicago time with a zone label.

## Frankie's routines (credit-light)
- Morning report (9:00 AM Chicago): pull issues by status (In Progress, QA Review, Security Review, Ready for Release, anything labelled needs-founder-approval, blocked issues) and report done / doing now / left.
- Daily: look for issues stuck in one status for more than 2 days, owners with more than one In Progress, missing agent labels, missing evidence on Ready for Release, and duplicates.
- On each new decision from Jason: update `JASON-RULES.md`, then comment on or relabel the affected issues.
- Ideas Jason or agents raise: create in Later & Ideas with the `idea` label, Backlog. Only Frankie moves an idea into Todo, and only after approval.

## Known limits
- Agents cannot be Linear assignees (only Jason has a user), hence the labels.
- The workflow statuses live in Linear settings; the API cannot delete or rename them.
- PR and commit links appear only after a branch/commit/PR mentions a GEV id and Jason's GitHub integration sees it.

## Definition of done: design and map updated (D-145, added 7 Dec 2026 11:55 PM CST)

Whenever a feature is added, modified or removed, the corresponding map and design docs are updated. Before an issue is Done:

1. **Bore** updates the FigJam master map and the affected Figma screens, and links the changed nodes on the Linear issue.
2. The Linear issue links back to the FigJam and Figma nodes it changed.
3. If nothing on the map or in the designs is affected, the issue says so in a comment.

Canonical files: Figma design file https://www.figma.com/design/Ny3Fn6qOYaAS1xgrcyeub9 · FigJam board https://www.figma.com/board/aOG9EfCPptOpjFJyvbYAqY.
Maintenance cadence: Frankie checks in the evening wrap-up and the weekly Sunday review whether shipped changes updated the map. Details and the D-145 roles: GitHub `docs/knowledge/agent-workflows.md`.
