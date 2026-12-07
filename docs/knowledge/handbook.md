# Company Rules & Operating Handbook

**Canonical home: this file (GitHub, `docs/knowledge/handbook.md`).** Owner: Frankie, who reviews every change. Linear pointer: [02 Company Rules & Operating Handbook](https://linear.app/gevro/document/02-company-rules-and-operating-handbook-9fd5160bd976). Quick checklist: `JASON-RULES.md`. D-ids refer to the [Founder Decision Register](https://linear.app/gevro/document/01-founder-decision-register-8fa5307e7e87) in Linear, which stays canonical for decisions.

This is the reference for how Gevro works. If this file and the Decision Register disagree, the newest register entry wins; fix this file in the same PR or the same day.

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
- Frankie's older skill text said production deploys need founder approval. Resolved 7 Dec: the publish rule is the later decision, and the latest decision wins (D-104). Frankie's skill text must follow it.

## How code gets written

- Codex writes the code (D-020, D-088). Forge runs `codex exec` in its own worktree, then reviews, tests and commits.
- Hand-coding is allowed only while Codex is out or has failed. The commit or report names the reason and model. Hand-coding *before* a Codex run is not covered and is Jason's call. Exception, this once only (D-109): commits `d729496` and `5d15307` were accepted; the Codex rule still stands. The import-route commits (P-10(b)) stay open.
- P-10(b) closed (7 Dec 2026 1:50 PM CST, D-140): Frankie's ruling under the standing rule; Jason may override. The 13 import-route commits `3cd993c`..`89c1e5c` are within the standing Codex rule (D-020, D-088), same basis as D-135, not a one-time exception like D-109. Codex was out (logged limit 8:48–11:17 PM CST on 6 Dec), the hand-coding was disclosed, and Scout and Sentinel reviewed the work. Correction: `3cd993c` was Codex-written (gpt-6.2-astra/high) with a 2-line hand fix, so 12 of the 13 were hand-coded. This approves no push, deploy, flag or migration; Sentinel's release BLOCKED stands. Canonical record: Linear Decision Register, D-140.
- `2c60d09` one-time acceptance (7 Dec 2026 1:53 PM CST, D-141, widget t668s2972 "Accept them this once"): Jason accepted Forge's hand-written GEV-6 fixes in `2c60d09` this once only. `2c60d09` was hand-coded at 4:46 AM, after Codex came back at 4:25 AM, with Codex used only read-only for the review. One-time exception like D-109, not the standing rule; second hand-coding breach. D-135 covers `195e4bf` only.
- Codex rule restated (7 Dec 2026 1:55 PM CST, D-142, t669u): Codex is the priority; if Codex runs out, agents may continue by hand without asking Jason. Confirms D-020, D-088. Each hand-coded commit still needs its own recorded basis (L-13, L-14).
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

## QA and testing rules

From Jason's charter for Scout (D-003) and the rules that followed. Evidence: Scout's recovery file, `history-recovery/scout.md`, section B.

- Scout checks that the app works: complete workflows, rows, calculations, mobile layouts, offline behaviour and duplicate prevention, in an isolated environment. Every failure is reported with evidence: steps to reproduce, expected versus actual, and a screenshot or output.
- Scout writes only QA reports and test evidence. Forge is the only code editor. Do not assume a feature works because its developer says so.
- Write tests run only on a throwaway database with synthetic records (D-005). Never use Forge's worktrees, databases or ports; check which ports are in use and pick your own. Kill only your own processes.
- Preview, production and real environment files are off limits for tests. Never read `.secrets-launch`, private credential paths or `/workspace/geofields-notes/codex`.
- Re-test only what changed. A narrow check is not a full retest. A CONDITIONAL PASS lists its open conditions.
- A Scout PASS is not a deploy and not Jason's approval. Sentinel must also approve. Linear "Done" is not independent verification.
- Test harness pitfalls: flush the browser session before a hard kill (about 45 seconds, or log in for real earlier); confirm a failing interaction test is not a fixture or port problem before filing; money-leak checks walk JSON keys or use bounded patterns, never loose numbers over a whole body; never point an official script at another agent's database to make it pass.

## Knowledge base: who owns what

The split, the sync process and the evidence labels are in [README.md](README.md). In short: Linear owns decisions, tasks, priorities and business records; this folder owns technical documents, permanent agent instructions and development standards. Each fact has one home and the other side links to it.
