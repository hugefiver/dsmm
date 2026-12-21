---
name: requesting-code-review
description: Use to request independent code review of an implemented software change when review is required or a concrete implementation risk warrants it.
---

## DSH resource and authority contract

This is a DSMM-maintained native DSH skill; product names in examples, paths, and attribution remain descriptive, not a host switch.

- **Resources:** Load via the native skill tool only when triggered. Resolve relative references, scripts, and assets from the returned `resourceBase` directory, not from project cwd or a sibling checkout.
- **Tools and roles:** Use only exposed tools, schemas, and admitted native roles/categories; never invent APIs, legacy control fields, or synthetic suffix roles. Active role permissions, read-only ceilings, depth limits, and the terminal delegation contract override broader skill examples.
- **Language and shell:** Follow explicit user output-language requests or this Agent's captured locale (preserving code, identifiers, paths, commands, and quotes verbatim), and write commands in the active shell dialect.
- **Authorization and safety:** Installation, downloads, login/credential access, Git writes, and destructive actions require explicit authorization for that exact action. Read before editing, preserve unrelated work, keep browser/debug QA isolated, and report unverified surfaces honestly.

# Requesting Code Review

Request independent code review when it provides useful evidence about an implemented change. Give the reviewer the current work product, requirements, constraints, and evidence, not a decision history or session transcript.

**Core principle:** Review current implemented code against the approved outcome. Reviewer and Oracle profiles are not research, ideation, architecture-design, root-cause debugging, plan review, or implementation workers.

## When Review Is Useful

Consider review when one or more applies:

- The change is complex, cross-module, difficult to inspect, or carries meaningful integration risk.
- Security, data loss, performance, compatibility, protocol/API, migration, release, or irreversible behavior deserves independent scrutiny.
- Local verification leaves material uncertainty about a complex fix.
- The user or a governing project/release process requires review.
- A focused concern would benefit from a second model perspective.

When executing an approved plan, follow the plan's verification steps instead of repeating redundant per-task review passes, and retain a final whole-branch or whole-change review when risk or policy warrants it. A small, low-risk result with sufficient current evidence does not require review merely as ceremony. Reviewer approval is not unconditional, and an optional or redundant reviewer does not become a completion gate.

## Construct the Review Request

Provide the reviewer, in whatever order is clearest:

- the goal and ideal end state;
- acceptance criteria;
- the current working-tree diff or committed range, including newly created files (for a committed range, include full commit messages such as `git log`, not only one-line subjects);
- relevant verification evidence and any intentionally unverified item;
- current global constraints and permissions;
- focused dependency/interface or risk context needed to evaluate the change. For a state race, name the actual writer and conflicting operation. Do not ask reviewers to assume internal, external, or database changes, to re-read confirmed state before writeback, or to require a broad integrity scan. Check that long-running application work sits outside database locks.

Use the actual current diff or range rather than a prose-only summary. If output is large or sensitive, provide a safe reviewable artifact or focused slices plus a complete file manifest, without omitting changes material to the criteria.

When history, latent caveats, or cross-module impact matter for the diff, inspect light surrounding context directly—such as recent `git log` on touched files, adjacent `TODO`/`FIXME`/`HACK` notes, and direct importers or docs—rather than reviewing the diff in isolation or running broad repo-wide archaeology.

Do not require a fixed packet schema, first-line verdict, receipt, or transcript. Do not paste accumulated conversation history. Do not tell the reviewer what conclusion to reach or add open-ended directions unrelated to the change.

The reviewer evaluates supplied evidence by material relevance and requests missing or affected coverage, not blanket reruns for unrelated code, dependency, or environment changes. The orchestrator coordinates consolidated global/heavy checks; reviewers do not duplicate them or dispatch other reviewers, workers, or evidence-gathering subagents. Required safety, release, pre-commit, and user checks remain binding.

The approved requirements define the outcome but may not enumerate every valid input class, environment, or failure condition. Review reasonable behavior implied by that outcome and the surrounding committed contracts when a concrete user impact or regression risk supports it; specification silence is not permission to break expected behavior. This does not authorize new features, preferences, or speculative scope. If an important behavior was considered but cannot be judged from the supplied change and evidence, name it, explain why it remains unjudged, and identify the missing evidence. No fixed heading, list, or item count is required.

## Reviewer Selection

Select only the lanes that add useful independent evidence. Available profiles do not cause automatic fan-out.

- `reviewer` is the primary-model or primary-lane self-review profile.
- Oracle roles are cross-check choices in order: dsmm-oracle, then dsmm-oracle-2nd only when enabled, permitted and useful. Verify different actual native routes before claiming external-model independence; this inventory supplies no later slots.
- Later Oracle slots indicate selection order, not greater capability.
- Keep one canonical native role identity. Omitted/normal preserves its default route; low/high/max can be selected only when listed in the actual target's configured roleRouting levels and exposed schema. Levels are complete routes or exact supported effort-only choices, never suffix tools or guaranteed model effort. Arbitrary route overrides need deployment opt-in, exposed parameters and exact preflight. All levels retain review rigor and authority ceilings.
- Explicit user model configuration and effective routing policy remain authoritative.

Typical choices:

- Focused, moderate-risk review: one suitable Reviewer or Oracle lane.
- Complex or high-impact change: primary review plus an intentionally chosen independent cross-check when the extra evidence is worth its cost.
- Additional lanes: only for an explicit evidence need, not because profiles happen to exist.

Review roles inspect implementation; they do not approve plans or decide unapproved product scope.

Review against final valid requirements and committed contracts, not uncommitted intermediate behavior. Documents, code/comments, tests, and commit messages state only the concise final design and behavior. Tests must protect functionality and external interfaces, not lock descriptive documentation, commit messages, package information, or non-contractual error/log wording through strings, regex, snapshots, or parsed content. Don't require decision-counterexample or removed-component absence tests. Changed requirements update tests; removed components lose their dedicated tests. API, security, data, permission, and irreversible-operation authorization still applies.

For a diff that writes business state, ask reviewers to trace the transaction and lock scopes. Check for short transactions, no database, table, or row locks across slow processing or external waits, and no extra database read or heavy content-integrity scan before writing back confirmed state. Findings about a change to internal, external, or database state need evidence. A real external constraint or concurrent-write contract needs only the narrowest atomic operation that satisfies it. Removing or weakening an existing concurrency or ordering guard (lock, in-flight flag, epoch/generation check, retry deduplication, or serialization boundary) without concrete evidence that the ordering invariant still holds is a blocking defect.

## Interpret the Result

Read the reviewer's analysis, cited code, and evidence. A status label, acknowledgement, dispatch success, or unsupported approval/rejection is informational rather than proof.

- Fix validated Critical or Important product defects before relying on the result.
- Supply missing required evidence when the implementation may be sound but proof is insufficient.
- Treat a simpler design or optional hardening as non-blocking advice. For a proposed safeguard to block delivery, identify the unmet requirement or the concrete risk to the supported use case.
- Push back with requirements, code, or evidence when a finding is wrong.
- Preserve real security, data-loss, protocol/API, compatibility, release, and irreversible-operation safeguards.

An optional or redundant review child that is unavailable, times out, or returns no substantive analysis does not block a result already established by sufficient evidence. This does not waive a review explicitly required by the user or governing process, nor a real unresolved high-impact risk.

## Rerunning Review

Rerun only reviews affected by a newly identified or resolved blocker, substantive changes to code, new files, requirements, acceptance criteria or constraints, or relevant new evidence. Do not rerun because formatting, narration, status wording, repeated doubts, unchanged uncertainty, or unrelated files changed. A validated unresolved blocker still prevents dependent completion; repeated review does not clear it.

When a substantive fix changes the reviewed area, send the delta diff or updated range, the cited blockers being addressed, and updated verification evidence—not accumulated conversation history or untouched files. Prefer a fresh clean-context delta review when independent re-verification matters; continue an active continuable reviewer child within the same stage only when its target and context remain valid (matching the orchestrator review-session efficiency policy).

## Git Boundary

Review does not require a commit. A working-tree diff plus new files is valid review input. Do not stage, commit, push, tag, rebase, or release merely to manufacture a review boundary.

Git writes require authorization for the specific operation. A clear user request can authorize that exact operation without re-asking, but implement/fix does not mean commit, and commit does not mean push, tag, rebase, or release. Authorization never expands to a different operation or repository.

See template at: `./code-reviewer.md`
