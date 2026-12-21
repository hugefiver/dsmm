---
name: subagent-driven-development
description: Use when delegating independent tasks from an approved software implementation plan to workers in the current session.
---

## DSH resource and authority contract

This is a DSMM-maintained native DSH skill; product names in examples, paths, and attribution remain descriptive, not a host switch.

- **Resources:** Load via the native skill tool only when triggered. Resolve relative references, scripts, and assets from the returned `resourceBase` directory, not from project cwd or a sibling checkout.
- **Tools and roles:** Use only exposed tools, schemas, and admitted native roles/categories; never invent APIs, legacy control fields, or synthetic suffix roles. Active role permissions, read-only ceilings, depth limits, and the terminal delegation contract override broader skill examples.
- **Language and shell:** Follow explicit user output-language requests or this Agent's captured locale (preserving code, identifiers, paths, commands, and quotes verbatim), and write commands in the active shell dialect.
- **Authorization and safety:** Installation, downloads, login/credential access, Git writes, and destructive actions require explicit authorization for that exact action. Read before editing, preserve unrelated work, keep browser/debug QA isolated, and report unverified surfaces honestly.

# Subagent-Driven Development

Use focused workers when delegation materially improves implementation of an approved plan. Coordinate toward the plan's goal and ideal end state, not toward ceremonial completion of every originally imagined step.

**Core principle:** Preserve the approved goal, constraints, permissions, and acceptance criteria; choose the smallest execution and evidence path that proves the outcome.

Delegation is optional. Direct execution is valid when a task is small, tightly coupled to controller context, or cheaper to complete than to brief and reconcile. When delegation helps, give each worker self-contained context rather than session history.

This skill begins at implementation. For complex implementation of product business logic or behavior, the orchestrator must first complete the `planner` → `plan-critic` sequence and resolve every substantive plan blocker. An exception applies only to a limited, simple, low-risk, clearly bounded change or an explicit user request. Non-product routine operations, docs, maintenance, and release preparation do not inherit that sequence: execute directly when resolvable, otherwise ask or delegate a bounded `complex`/specialist task. Explicit process requirements and concrete major safety verification still apply. Direct execution does not bypass required product planning.

**Continuous execution:** Do not pause between ordinary tasks merely to ask whether to continue. Stop for a decision that changes scope or acceptance, weakens security or data guarantees, changes a public API/protocol, expands permissions, requires an irreversible/destructive operation, triggers an external side effect requiring authorization, or leaves only pure guesses. Otherwise make a bounded ruling and continue.

**Bounded execution:** Resolve non-material plan defects or ambiguities from approved requirements and repository evidence. Carry only current constraints, necessary assumptions, unresolved risks, and evidence into coordination and reports. Don't create a ruling ledger or preserve decision history.

**Narration discipline:** Between tool calls, keep narration brief. Use prose for decisions, blockers, and questions rather than duplicating tool output.

## When to Use

- An approved plan or bounded task has work that benefits from isolated execution context.
- Task boundaries and file ownership are clear enough to avoid interference.
- The controller can supply goals, criteria, dependencies, interfaces, evidence expectations, and constraints without pasting session history.

For two or more independent tasks with no shared state or overlapping files, consider `dispatching-parallel-agents`. Keep dependent or shared-state work sequential. Do not delegate merely to satisfy a workflow label.

## Outcome-Oriented Process

1. Understand the goal, ideal end state, acceptance criteria, dependencies/interfaces, relevant evidence, and global constraints.
2. Scan planned file/interface overlaps, current constraints, and material risks.
3. Choose direct execution or a useful worker boundary for each task or wave.
4. After work returns, inspect the actual changes and evidence and resolve integration issues. Keep short-lived coordination in session; synchronize useful results at delivery or major phase boundaries, not every checklist update.
5. Request focused or whole-change review only when risk, uncertainty, change shape, or user instruction makes independent review useful.
6. Coordinate integrated/global verification, consolidating necessary heavy checks at task completion or important phase boundaries; report any unverified item.

The plan is guidance, not an immutable script. A worker may use a minimal evidence-based equivalent when repository reality makes a planned detail unnecessary or inferior, provided the approved goal, constraints, permissions, and acceptance criteria remain unchanged. Describe the resulting current implementation and any unresolved risk, not a deviation history. Decisions in the stop classes above return to the controller or user.

## Worker Briefs

Explain only what the worker needs to act safely toward the outcome; these are useful prompts, not required fields or an exhaustive inventory:

- the overall plan goal alongside the task/wave goal and ideal end state;
- acceptance criteria and useful evidence;
- relevant current state, dependencies, and interfaces;
- material scope and ownership boundaries;
- global constraints and permissions;
- current constraints, authorization boundaries, or known risks.

Workers may discover corresponding resources within the authorized scope; the brief need not name every file, revision, hash, or receipt. Discovery does not expand permissions or bypass ownership, irreversible-operation, or protocol-identity boundaries. Do not make a worker read an entire plan when a clear bounded brief is sufficient. Do not prescribe fixed report fields, a first-line status, test transcript, scenario count, commit, or reviewer approval. Ask for the resulting implementation, changed files, local verification evidence/results, and material risks or unverified coverage needed for integration.

### Recommended Executor Decision

Before dispatch, verify the profile is callable, no ownership conflict exists, dependencies are ready, and the task's security/runtime rigor fits the worker. A recommendation is evidence for this decision, not a command. Never expand a worker's permissions because a plan names a more powerful profile.

Use direct tools first. Workers may use only bounded utility leaves their effective policy permits; they do not spawn implementation, planning, coordination, Reviewer, or Oracle seats. Worker self-review is useful evidence but does not become a mandatory review receipt.

## Git Ownership and Authorization

Workers do not stage, commit, push, tag, rebase, release, or perform other Git writes unless the user specifically authorized that exact operation and the effective worker policy permits it. Normally they return changed files and evidence to the controller.

A clear user request can authorize the exact Git operation without a redundant confirmation, but its semantics do not expand:

- implement or fix does not mean commit;
- commit does not mean push, tag, rebase, or release;
- authorization for one repository, branch, range, or operation does not authorize another.

## Local Workflow Boundaries

No automatic workspace or ledger scripts, automatic cleanup, routine full review after each task or wave, or default worker Git write is permitted. Return worker reports in conversation, not workspace plan/report/evidence files unless explicitly requested as deliverables. Use session-level coordination for short-lived state without repeated stability/hash checks or completion writes before deleting disposable checklists; safe ownership cleanup and authorization remain binding. Product specs/plans describe only final product deliverables; other tasks never write to the superpowers directories.

## Plan and Integration Scan

Before work that spans tasks or waves:

- Check shared files and interfaces for incompatible assumptions.
- Check dependencies and ordering against the desired end state.
- Confirm planned evidence relates to observable acceptance criteria.
- Keep security, data-loss, protocol/API, compatibility, and irreversible-operation safeguards intact.

Resolve non-material conflicts from evidence and proceed with the resulting current constraints. Escalate when resolving a conflict would change scope, acceptance, safety, data guarantees, public interfaces/protocols, permissions, irreversible effects, or would be a pure guess.

## Batch Small Same-Shape Work

Several independent, low-judgment edits of the same kind may share one brief. State the shared outcome and material scope/ownership boundaries; workers can discover corresponding resources inside them without an exhaustive file list or per-item identity lock. Inspect actual changes against that scope. Keep separate work where judgment, dependencies, tests, or integration risk differ.

## Model Selection

Use the least costly currently available profile likely to complete the task reliably. Turn count and context handoff cost matter more than nominal token price. Scale capability to integration judgment, diff size, uncertainty, and risk; do not use a reviewer or Oracle as an implementation or architecture worker.

## Returns, Corrections, Verification, and Review

Before waiting on a worker, correcting returned work, evaluating completion evidence, constructing an independent review request, or handling findings, read `./references/worker-return-and-review.md` from this skill's resourceBase. That reference contains the conditional operating details; this entry remains authoritative for permission, ownership, workflow, and escalation boundaries.

Worker labels and acknowledgements are not evidence. Inspect actual changes and current evidence against the goal, interfaces, and acceptance criteria. Stop blind retries when the same failure recurs without a new diagnostic basis; distinguish product defects from harness/tool/environment gaps, keep dependent work incomplete, and continue only independent authorized work. Escalate rather than guess when a correction or finding would change scope or acceptance, weaken security or data guarantees, change a public API/protocol, expand permissions, require an irreversible action, or cross another stop class above.

Independent review is conditional on concrete value or an explicit requirement, never an automatic per-task gate. The orchestrator owns review dispatch and integration/global verification. Do not introduce a ledger, fixed packet or report format, scenario quota, universal RED/TDD gate, nested reviewer/controller, or Git write.

## Prompt Templates

- `./implementer-prompt.md` — focused worker brief
- `./spec-reviewer-prompt.md` — optional narrow requirements consultation
- `./code-quality-reviewer-prompt.md` — optional narrow quality consultation

## Integration

- **writing-plans** — captures outcomes, dependencies, risks, and useful evidence when durable coordination is warranted
- **requesting-code-review** — constructs a focused review request when review is useful
- **receiving-code-review** — evaluates and acts on findings with technical rigor
