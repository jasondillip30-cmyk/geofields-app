# Gevro knowledge base: two homes, one owner

Owner: **Frankie**, who reviews every change. Started 7 Dec 2026 (GEV-74) at Jason's request. Linear index: [Gevro Knowledge Base - Home](https://linear.app/gevro/document/gevro-knowledge-base-home-d22e8e616319).

Each fact has **one canonical home**. The other side links to it and may carry a short summary, never a second full copy.

| Subject | Canonical home | Where |
|---|---|---|
| Decisions, rules from Jason, approvals, pending questions | Linear | Founder Decision Register, Pending Founder Approvals |
| GitHub mirror of the decision register (added 7 Dec 2026 11:55 PM CST, GEV-92) | Linear stays canonical | [founder-decision-register.md](founder-decision-register.md) |
| Tasks, priorities, status, bugs, evidence on issues | Linear | GEV issues and projects |
| Product vision, requirements, ideas | Linear | Vision, Requirements, Future Ideas |
| Business, pricing, finance, legal | Linear | Business & Financial Strategy (Atlas) |
| Company rules and operating handbook | GitHub | [handbook.md](handbook.md) |
| Architecture and environments | GitHub | [architecture.md](architecture.md) |
| Agent roles, context-recovery protocol, workflows | GitHub | [agent-workflows.md](agent-workflows.md) |
| Development and testing standards | GitHub | [dev-standards.md](dev-standards.md) |
| Lessons, mistakes, fixes, recurring patterns | GitHub | [lessons-learned.md](lessons-learned.md) |

Linear documents 02, 06, 07 and 09 are short pointers with a summary of the GitHub files above. If a pointer and its file disagree, the GitHub file wins for technical content and the Decision Register wins for decisions. `JASON-RULES.md` is the quick checklist; the register wins over it.

## Evidence labels

Every decision, requirement, number and date states how sure we are:

- **Confirmed (quote):** Jason's own words, quoted, dated and sourced.
- **Confirmed (recorded):** Jason's decision recorded at the time in `DECISIONS.md` or `JASON-RULES.md`; his exact words were not kept.
- **Verified (system):** checked read-only against git, Vercel, Neon or Linear, with the date and how.
- **Estimate:** an agent's calculation or plan date. Not a commitment.
- **Proposal:** an agent's recommendation waiting for Jason. Not approved.
- **Agent-reported / unverified:** relayed by an agent or from memory and not checked against Jason's words or the system.

An idea is never approved work.

## Who updates what

- The agent working in an area documents it: Forge for code and architecture, Scout for QA lessons and test rules, Sentinel for security and release gates, Bore for specs and requirements, Atlas for business and finance.
- Frankie owns the whole base: writes founder decisions into the register with Jason's words, reviews every knowledge change, resolves conflicts, and runs the audits.
- Nobody else edits another area's record; send the fact to its owner.

## When to update

1. **With the change.** Any change to a decision, procedure or architecture is documented in the same PR or the same issue as the change. A PR that changes behaviour and not the docs is incomplete.
2. **Daily.** Frankie captures the day's founder decisions, instructions, lessons and answered approvals in the evening wrap-up.
3. **Weekly (Sunday review).** Frankie compares Linear with this folder for drift: the same fact with different wording or values, outdated pointers, items marked approved that are ideas, decisions with no register entry.
4. **Monthly (first Sunday review).** Full review of every record for accuracy, relevance and organisation.
5. **Before every assignment.** Agents read the records that apply (see the context-recovery protocol in [agent-workflows.md](agent-workflows.md)) and never ask Jason what is already written.

## How to supersede, not overwrite

- Never edit or delete the old wording of a decision, rule or lesson. Add a new entry with a new id and mark the old one `superseded by <id>` (or `partly superseded`).
- In Linear, add a Decision Register entry (next free `D-` id) with date, time, Jason's words, source and what it supersedes.
- In these files, add a new row or section dated that day and mark the old one `superseded`. Use `resolved` for lessons whose problem is fixed.
- A verified fact that corrects an earlier claim goes in the register's Evidence checks table with the date and the check used.

## Never store secrets

No passwords, API keys, tokens, connection strings, authentication secrets, private files or customer-sensitive data in any knowledge record, issue or commit. Name environment variables, never their values. Scan before every merge (`grep` for key, token and connection-string patterns) and report a finding without echoing it.
