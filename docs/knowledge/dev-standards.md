# Development Standards

**Canonical home: this file (GitHub, `docs/knowledge/dev-standards.md`).** Owner: Frankie reviews; Forge, Scout and Sentinel document their areas. Every rule below is copied from an existing decision or the team files; nothing here is new policy. D-ids refer to the [Founder Decision Register](https://linear.app/gevro/document/01-founder-decision-register-8fa5307e7e87) in Linear. If a rule changes, update it in the same PR or issue.

## Writing code

- Codex writes the code (D-020, D-088). Forge runs `codex exec` in its own worktree, then reviews, tests and commits. Hand-code only when Codex is out or has failed, and say so in the commit or report. Codex gets no push, secrets, production environment or real migrations.
- Use the cheapest Codex model that does the job (D-023): `gpt-6-luna` low for lookups, `gpt-6.2-sol` medium for normal coding, `gpt-6.2-astra` high only for risky, auth, migration or security work, with the reason stated. No xhigh, max or ultra without Frankie's OK.
- Only Forge edits app code (D-022). Scout and Sentinel read and test; Bore writes specs.
- No new dependencies, no `npm audit fix`, no broad upgrades without regression testing and an explicit task (D-005, `JASON-RULES.md` section 2).
- Commits go on top of the branch: no reset, rebase, amend or force push on shared work. Never overwrite another agent's changes or blindly merge old patch branches.

## Branches, commits and issues

- Every piece of work is a GEV issue with one owner label (`agent:<name>`). Search before creating one; no duplicates (Linear rule of 7 Dec, D-102).
- Branch names: `gev-123-short-name`. Every commit message includes the GEV id so GitHub and Linear link.
- Statuses: Backlog, Todo, In Progress, QA Review, Security Review, Ready for Release, Done, Canceled, Duplicate. Do not use "In Review".
- Evidence rule: when an agent changes an issue's status it posts a one-line comment with evidence links (report path, sha, output). Do not move an issue forward without evidence.
- Ready for Release needs a linked Scout PASS report and a Sentinel approval on the same sha. Items marked `needs-founder-approval` also need Jason's own words.
- Details of the Linear mechanics: [How Gevro uses Linear](https://linear.app/gevro/document/how-gevro-uses-linear-8283ad893b09).

## Testing

- Write tests run only on a throwaway database with synthetic records; never against production or Preview data (D-005).
- Re-test only what changed. Follow the QA rules in [handbook.md](handbook.md) and the harness lessons Q-01 to Q-09 in [lessons-learned.md](lessons-learned.md).
- Money-leak and visibility checks walk JSON keys; money that is hidden or unknown is omitted, never shown as `$0`.
- Each commit should build on its own (Q-03).

## Database migrations

- One migration, one purpose; contract (breaking) migrations run as a separate post-deploy step (T-04).
- Rollback SQL must be re-runnable and every down migration is tested twice (T-15).
- A migration that adds a unique rule fails loudly if duplicates exist and never deletes data. Re-run the read-only duplicate count right before applying.
- Applying to any real database (production or Preview) needs Jason's specific OK each time. Before it: a Neon restore branch and a recount. The box cannot reach Postgres on port 5432, so apply through the Neon connector's `run_sql_transaction`: the check, the migration SQL and the `_prisma_migrations` row (sha256 checksum) in one transaction (T-17). Post the backup id, recount and output on the issue. Delete the restore branch after a week.
- Databases that receive migrations must be built with `prisma migrate`, not `db push` (T-13).

## Releasing

- `main` auto-deploys production. Never push docs experiments or unreviewed work to `main`. GitHub `main` is not necessarily what is live; compare the real deployment first (T-02).
- Publish rule (D-081, D-106): a code-only change with a Scout PASS and a Sentinel approval on the same sha may deploy as soon as it is done and safe; Frankie tells Jason afterwards. Migrations, snapshots, restores, flag-ons, secrets, spending and the launch stack need his specific OK.
- After a production deploy, check the deployment reaches READY and run the smoke checks; roll back to the previous READY production deployment if they fail.
- Documentation-only changes live under `docs/` or are `*.md` files. A separate pull request proposes skipping production builds for them (GEV-74); until that is merged and approved, a merge still deploys once.

## Secrets and data

- Never put passwords, API keys, connection strings, authentication secrets, tokens, private receipt files or customer-sensitive data in code, docs, Linear, GitHub or chat (D-005). Name environment variables; never give their values.
- Never read `/workspace/geofields-notes/codex`. Never give another agent broad production credentials.

## Documenting

- Document in the same PR or issue as the change. Sync rules and the evidence labels: [README.md](README.md).
