---
name: receiving-code-review
description: Use when evaluating code review findings about an implemented software change, before deciding which corrections to make.
---

## DSH resource and authority contract

This is a DSMM-maintained native DSH skill; product names in examples, paths, and attribution remain descriptive, not a host switch.

- **Resources:** Load via the native skill tool only when triggered. Resolve relative references, scripts, and assets from the returned `resourceBase` directory, not from project cwd or a sibling checkout.
- **Tools and roles:** Use only exposed tools, schemas, and admitted native roles/categories; never invent APIs, legacy control fields, or synthetic suffix roles. Active role permissions, read-only ceilings, depth limits, and the terminal delegation contract override broader skill examples.
- **Language and shell:** Follow explicit user output-language requests or this Agent's captured locale (preserving code, identifiers, paths, commands, and quotes verbatim), and write commands in the active shell dialect.
- **Authorization and safety:** Installation, downloads, login/credential access, Git writes, and destructive actions require explicit authorization for that exact action. Read before editing, preserve unrelated work, keep browser/debug QA isolated, and report unverified surfaces honestly.

# Code Review Reception

## Overview

Code review requires technical evaluation, not emotional performance.

**Core principle:** Verify before implementing. Preserve the approved goal and constraints. Technical correctness over social comfort.

## Evaluate the Feedback

1. Read the complete substantive feedback.
2. Restate or clarify the technical requirement when needed.
3. Verify the claim against current code, requirements, and evidence.
4. Classify it as a product defect, harness/tool/environment failure, evidence gap, optional improvement, incorrect finding, or decision that changes approved intent.
5. Correct a verified defect or rebut an incorrect claim with evidence. A simplification suggestion may stand as advice without a fix, rebuttal, or further review.
6. If a correction changes behavior or the evidence for a required claim, revisit only the affected checks or review.

A reviewer status, verdict label, acknowledgement, or receipt-shaped response is informational. The cited code, reasoning, and evidence determine whether action is required. Reviewer approval is not a substitute for verification.

When feedback says state might have changed, look for the actual internal transition, external actor, or database writer. Without such evidence, do not add a pre-write reread of confirmed state or a costly integrity scan. Keep transactions short; do not hold database, table, or row locks through long-running application work to satisfy a speculative review finding.

## Clarification and Escalation

Clarify an item before implementing it when ambiguity would materially change the correction. Independent clear items may proceed while clarification is pending if doing so cannot create rework or violate shared assumptions.

Escalate instead of deciding when a proposed response changes scope or acceptance, weakens security or data guarantees, changes a public API/protocol, expands permissions, requires an irreversible action, conflicts with the user's approved direction, or would otherwise be a pure guess.

For a non-material ambiguity, choose a safe reversible interpretation from repository evidence. Keep only the resulting current constraint or unresolved verification limit, not a ruling history.

## Source-Specific Handling

### From the user

- Treat the direction as authoritative after understanding its scope.
- Ask only when ambiguity changes the deliverable or risk.
- Do not expand authorization beyond the request's semantics.
- Skip performative agreement; act or state the technical interpretation.

### From an external reviewer

Check whether the suggestion:

- is correct for this codebase and supported platforms;
- breaks committed contracts or final approved acceptance criteria;
- overlooks why the current implementation exists;
- adds unused or speculative functionality;
- conflicts with global constraints or user decisions.

Push back with code, requirements, test results, or protocol/platform evidence when it is wrong. If evidence is unavailable and the decision is material, state the gap and escalate rather than guessing.

Reject proposed re-reads or heavy content-integrity scans before writing back confirmed business state, and don't infer a change to internal, external, or database state without evidence. A valid correction keeps transactions short, holds no database, table, or row locks across slow processing or external waits, and uses the narrowest atomic operation for a real external constraint or concurrent-write contract. Do not remove or weaken an existing concurrency or ordering guard (lock, in-flight flag, epoch/generation check, retry deduplication, or serialization boundary) in response to a simplification comment without proving the ordering invariant still holds.

## Product Findings vs Evidence Findings

- **Product defect:** Correct the implementation with the smallest change that preserves approved intent.
- **Harness/tool/environment failure:** Repair the owned verification surface when authorized, or report the unavailable evidence; do not change product behavior or weaken a valid check to make it pass.
- **Evidence gap:** Add or rerun the evidence needed to establish the claim; do not rewrite product behavior unless investigation reveals a real defect.
- **Optional improvement:** Record or defer it according to scope and value; it does not block a proven result.
- **Intent-changing proposal:** Return it to the decision owner rather than silently broadening scope.

Keep real security, data-loss, protocol/API, compatibility, release, and irreversible-operation safeguards intact even when a finding is inconvenient.

## Implementing Valid Findings

Group related findings when one coherent correction and evidence path covers them. Use focused deterministic tests at real regression seams, or other useful evidence such as typechecks, builds, runtime probes, and inspection where those better prove the outcome. There is no universal RED transcript, scenario count, one-review-per-finding, or full-suite requirement.

Correction workers run lightweight checks for their substantive local changes and return changes, local evidence, and material risks. The orchestrator consolidates necessary global/heavy checks at task completion or important phase boundaries. Reuse still-applicable evidence by material relevance; supplement affected or missing coverage without waiving required safety, release, pre-commit, or user checks.

Deep workers and implementers may choose a minimal evidence-based equivalent correction when it preserves the approved goal, constraints, permissions, and acceptance criteria. Report the resulting correction, current constraints, evidence, and unresolved risks. Don't preserve decision or development history.

Judge tests against final valid requirements, functionality, and external interfaces. Don't require descriptive-text locks, decision-counterexample tests, or tests asserting that deleted components are absent. Update tests when requirements change and delete tests dedicated to removed components. Uncommitted intermediate behavior needn't be preserved; existing committed contracts and API/security/data/permission authorization remain binding.

## Follow-Up Review

Rerun only the review lanes affected by a newly identified or resolved blocker, substantive changes to code, new files, requirements, acceptance criteria or constraints, or relevant new evidence. Do not rerun review for formatting, narration, labels, repeated concerns, unchanged uncertainty, or unrelated changes. Stop and escalate rather than repeating the same no-progress review; unresolved required findings remain incomplete while independent authorized work may continue only when it does not depend on them.

An optional or redundant reviewer that times out, acknowledges without analysis, or adds no evidence does not block a result already established by sufficient current evidence. A review explicitly required by the user or governing process still must be completed, and substantive unresolved high-impact risks remain blockers.

## Git Boundary

Implementing a review fix does not authorize a commit. A commit request does not authorize push, tag, rebase, or release. A clear user request can authorize its exact Git operation without a redundant confirmation, but permissions never expand to another operation or repository.

## Communication

Avoid performative agreement such as "You're absolutely right" or "Great point." Prefer:

- `Fixed <specific issue> in <location>; <evidence>.`
- `Verified the finding against <source>; the minimal correction is <change>.`
- `This would conflict with <requirement/evidence>; I recommend no change because <reason>.`
- `I cannot verify <claim> without <missing evidence>; this is material because <impact>.`

If earlier pushback was wrong, correct it factually and proceed without a long apology.

## Common Mistakes

| Mistake | Better response |
|---|---|
| Performative agreement | State the technical interpretation or action |
| Blind implementation | Verify against current code and requirements |
| Treating a label as proof | Evaluate cited evidence and actual changes |
| Broadening scope | Preserve the approved goal and constraints |
| Repeating every review | Rerun only substantively affected review |
| Guessing through material risk | Escalate the decision |
| Treating optional review as a gate | Rely on sufficient current evidence unless review is required |
