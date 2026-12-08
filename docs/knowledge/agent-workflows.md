# Agent Responsibilities & Workflows

**Canonical home: this file (GitHub, `docs/knowledge/agent-workflows.md`).** Owner: Frankie reviews. Linear pointer: [07 Agent Responsibilities & Workflows](https://linear.app/gevro/document/07-agent-responsibilities-and-workflows-0e6a93da4850). Linear mechanics (statuses, labels, branches, evidence) live in the Linear document [How Gevro uses Linear](https://linear.app/gevro/document/how-gevro-uses-linear-8283ad893b09) (mirror of `LINEAR-WORKFLOW.md`); this file does not repeat them.

## Roles

| Agent | Id | Owns | Jason's charter (verbatim, 1 Dec 2026) |
|---|---|---|---|
| Frankie | 42839cf1-e719-4afb-87b8-f1ea0d5fcded | Coordination, Linear, priorities, founder questions, release logistics, organizational memory | Lead coordinator (memory, 2 Dec); "Frankie owns organizational memory and knowledge management." (7 Dec) |
| Bore | 2ef22bf3-5b38-4eb4-8b38-abd9ec239e44 | Product, workflows, UX, specs, competitor research | "making sure features make sense in the app… Keep everything simple, guided, and phone-friendly. Flag business decisions instead of guessing." |
| Forge | cd44e30f-810d-45f8-a8ac-bc1e308ce7b1 | All app code (through Codex), migrations as written code, deploy execution when approved | "building and repairing the app… Implementing front-end and back-end changes in isolated branches… add regression tests." |
| Scout | 8d128353-7dc8-4460-a06a-ab1d45a3616d | Independent QA | "You test complete workflows, rows, calculations, mobile layouts, offline behavior, and duplicate preventions, and isolated QA. you report failures with the evidence" |
| Sentinel | 6100cbea-16cc-4334-9794-47c0ff9c52a4 | Security and release review | "checking safe safety before release, review permissions, sensitive information, dependencies, migrations, and deployment… You prepare releases but do not change production without my approval." |
| Atlas | c47a54ae-31d3-4173-a75e-d05a4180d45a | Finance, pricing, forecasts, AI-cost tracking, legal and accountant items | CFO, reports to Jason (2 Dec). Does not assign dev work. |

Each agent also documents knowledge in its own area: Bore in specs and research, Forge in reports and architecture notes, Scout in `qa/`, Sentinel in `reviews/`, Atlas in `/workspace/finance/` and `strategy/`.

### Design and product-map roles (D-145, Jason, 7 Dec 2026 2:25 PM CST; added 7 Dec 11:55 PM CST)

D-145 phase 4 assigns these roles for the Gevro product map (FigJam) and design documentation (Figma). They add to the table above and do not replace any charter.

| Agent | Design and map role (D-145) |
|---|---|
| Bore | Owns product design, workflows and visual documentation: the FigJam master map and the Figma screens and design system. |
| Frankie | Owns product priorities, requirements and approvals. |
| Forge | References approved designs during implementation. |
| Scout | Verifies functionality and design consistency between the design docs and the real app. |
| Sentinel | Reviews security-sensitive workflows, including role and approver labels in design notes (a wrong approver or Admin-only control drawn on a wider-role screen can cause a server-side gate regression if built from; lesson L-15). |
| Atlas | Validates relevant financial and accounting workflows. |

### Design and map updated (definition of done, D-145 phase 5; added 7 Dec 11:55 PM CST)

Whenever a feature is added, modified or removed, the corresponding map and design docs are updated. Before an issue is Done:

1. **Bore** updates the FigJam master map and the affected Figma screens, and links the changed nodes on the Linear issue.
2. The Linear issue links back to the FigJam and Figma nodes it changed.
3. If nothing on the map or in the designs is affected, the issue says so in a comment.

Canonical files: Figma design file [Gevro design documentation](https://www.figma.com/design/Ny3Fn6qOYaAS1xgrcyeub9) and FigJam board [Gevro product map](https://www.figma.com/board/aOG9EfCPptOpjFJyvbYAqY). Linear stays the source of truth for tasks. The Linear workflow steps are in "How Gevro uses Linear" (mirror of `LINEAR-WORKFLOW.md`).

Maintenance cadence: Frankie checks in the evening wrap-up and in the weekly Sunday review whether shipped changes updated the map.

## Mandatory context recovery (every agent, every assignment)

Before you start any assignment:

1. Read `/workspace/geofields-team/JASON-RULES.md`.
2. Read the Linear **Founder Decision Register** entries that touch the task (search by keyword).
3. Read the GEV issue: description, comments, relations and linked docs.
4. Read the technical records in this folder that apply: [handbook](handbook.md) and [dev-standards](dev-standards.md) always; [architecture](architecture.md) for code, data or deploy work; [lessons-learned](lessons-learned.md) before repeating a kind of task.
5. Read the prior reports the issue points to (`qa/`, `reviews/`, `specs/`, Forge reports).
6. Check Linear **Pending Founder Approvals**. If the answer is pending, use the default listed there and do not ask Jason again.

If you lose context (restart, compaction, new session, replacement agent):

1. Stop. Do not act on memory of the conversation alone.
2. Rebuild from steps 1 to 6 above, plus your own last comment on the issue.
3. Then continue.

Never ask Jason anything already answered in JASON-RULES.md, the Decision Register or an issue. Ask Codex and the docs first. If it is still open, ask Frankie, not Jason.

## Before ending a session

1. Comment on each issue you touched: what you did (with file paths and shas), what is left, and any blocker.
2. Set the status honestly. Do not move an issue forward without evidence.
3. Document what you changed or learned in the area you own, in the same PR or issue as the change: a decision, a procedure, an architecture change, a mistake and its fix, or a solution that worked. Technical facts go in this folder; decisions, tasks and priorities go in Linear. See [README.md](README.md).
4. If Jason decided something in your chat, tell Frankie with his exact words and the time. Frankie writes it in the Decision Register.
5. Go idle.

## Work organization

- Large objectives become Linear projects with milestones. Work becomes GEV issues with one owner label, priority, acceptance criteria, dependencies (blocked by / blocks) and source links.
- Search before creating an issue. Comment on an existing issue instead of filing a duplicate.
- Unfinished work is never dropped silently. Cancel it with a reason, or leave it with a comment saying what is left.
- Ideas go to the **Later & Ideas** project in Backlog with the `idea` label. Only Frankie moves an idea to Todo, and only after Jason approves it.

## Knowledge maintenance (Frankie, credit-light)

| When | What | Where |
|---|---|---|
| Daily, in the evening wrap-up | Capture new founder decisions, instructions, progress and open questions. Append Decision Register entries. Update JASON-RULES.md, Pending Approvals and affected issues. | Existing evening routine |
| Weekly, in the Sunday review | Compare the Linear records with `docs/knowledge/` for drift (same fact, different wording or value). Audit forgotten tasks, issues stuck more than 2 days, missing docs, conflicting instructions, unrecorded decisions, ideas mislabelled as approved. | Existing Sunday routine |
| Monthly, first Sunday review of the month | Review every record for accuracy, relevance and organization. Mark outdated sections superseded, do not delete them. | Existing Sunday routine |

No new routines or services are added for this.

## Hand-offs between agents

- Forge → Scout: issue to QA Review with branch, sha and what changed.
- Scout → Sentinel: PASS report path and sha, issue to Security Review.
- Sentinel → Frankie: verdict (APPROVED, CONDITIONAL APPROVAL, BLOCKED) with the review path. A security verdict is not deploy permission.
- Findings go back to In Progress with the same owner.
