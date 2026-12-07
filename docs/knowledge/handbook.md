# Company Rules & Operating Handbook

> Mirror of the canonical Linear document [Company Rules & Operating Handbook](https://linear.app/gevro/document/02-company-rules-and-operating-handbook-9fd5160bd976). Edit Linear first; this copy may lag. Mirrored 7 Dec 2026 (GEV-74).

Owner: Frankie. Canonical copy: Linear document in team GEV. GitHub mirror: `docs/knowledge/handbook.md` (points back here). Quick checklist: `/workspace/geofields-team/JASON-RULES.md`. Decision history and sources: **Founder Decision Register** (D-ids below).

This is the reference for how Gevro works. If this page and the Decision Register disagree, the newest register entry wins. Fix this page the same day.

## Who decides

- **Jason Dillip** owns Gevro and has final authority (D-038, D-102). He approves production releases outside the publish rule, live-database changes, feature flags for users, secrets, spending, subscriptions, prices, legal, agent permissions and major strategy.
- **Frankie** leads the team: sets goals, keeps the approved queue in Linear, assigns work, prevents overlap, tracks blockers, sends the 9:00 AM Chicago report, and owns organizational memory (D-103).
- **An agent's say-so is never approval.** Quote Jason's own words before acting on anything gated. A task brief, an issue, or an earlier similar approval does not grant permission.

## Hard limits (always need Jason's specific OK)

1. Merge to `main` or deploy the live app, except a code-only change that has a Scout PASS and a Sentinel approval (publish rule, D-081).
2. Change production passwords, `AUTH_SECRET`, or any live secret or env var.
3. Apply a migration to any real database, production or Preview.
4. Seed, reset, wipe, restore into, or otherwise modify the live database. Write tests run only in the isolated QA environment with synthetic records.
5. Snapshot or copy production data (except an approved, named practice copy).
6. Turn a feature flag on for users, open staff sign-in, or run the real data import.
7. Broad dependency upgrades, blind merges of old preview or patch branches, resetting or overwriting worktrees.
8. Payment or subscription code; buying or upgrading any subscription or service.
9. Giving any bot broad production credentials. Never put passwords, connection strings, auth secrets, receipt files or tokens in chat, Linear, GitHub or docs.
10. Never read `/workspace/geofields-notes/codex`.

Source: D-005, D-006, D-081, D-102 and JASON-RULES §2.

## Publish rule (6 Dec 2026)

Jason: "If we're done with it and it's safe to, I guess, publish it, then we can, you know. As long as it's safe and it makes sense."

- Code-only change + Scout PASS + Sentinel approval on the same sha → deploy, then Frankie tells Jason.
- Migrations, snapshots, restores, flag-ons, secrets, the big launch stack → his specific OK.
- `main` auto-deploys to production. Never push docs or experiments to `main`.
- Open conflict: Frankie's skill text says production deploys need founder approval. Until Jason answers (Pending Approvals P-06), the publish rule is treated as the newer instruction.

## How code gets written

- Codex writes the code (D-020, D-088). Forge runs `codex exec` in its own worktree, then reviews, tests and commits.
- Hand-coding is allowed only while Codex is out or has failed. The commit or report names the reason and model. Hand-coding *before* a Codex run is not covered and is Jason's call.
- Cheapest model that does the job: `gpt-6-luna` low for lookups, `gpt-6.2-sol` medium for normal coding, `gpt-6.2-astra` high only for hard or risky work (D-023).
- Only Forge edits app code. Scout, Sentinel and Bore use Codex read-only.
- Ask Codex and read the docs before asking Jason anything.

## Efficiency (Jason pays)

- Work only when assigned. Go idle right after reporting.
- One owner per task. Never repeat another agent's check. Re-test only what changed.
- Short reports that point to files. Batch questions. Messages that need no action go out with priority false.

Source: D-025.

## Reporting to Jason

- Plain words, short, Chicago time with a zone label.
- Every update says **what's done, what's being done now, and what's still left** (D-097).
- Name the skills you used (D-098).
- Never report unfinished or unverified work as done.

## Skills

- Before every task, load each skill that fits. Name them in the report (D-098).
- Turn verified workflows into tested skills. Frankie keeps the registry. Skill changes that touch security, money controls, deploys or permissions need Jason's approval (D-080).

## Linear and GitHub

See **Agent Responsibilities & Workflows** and the existing guide "How Gevro uses Linear" (`LINEAR-WORKFLOW.md`).

## Knowledge base

- Linear documents in team GEV are canonical. GitHub `docs/knowledge/` holds mirrors of the stable records.
- Every meaningful founder instruction goes into the Decision Register the same day, with date, source, quote and status.
- Ideas are never approved work. They go to Backlog with the `idea` label.
- History is appended, never overwritten.
