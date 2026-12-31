# DSMM maintenance

DSMM is maintained as a standalone project. `src/`, `prompts/`, and `skills/` are
the authoritative source trees. Builds, tests, generators and package checks must
not read a parent or sibling repository.

## Toolchain

Use [package.json](../package.json) for the package manager, runtime requirements
and SDK pin. Follow the [Host version policy](roadmap.md#version-policy): validate
on the target runtime only and, for a new adaptation, run one regression on the
last runtime accepted in the previous adaptation. Terminal acceptance uses the
separate [TUI baseline](tui.md). Change the npm name `@dsmm/dsmm`, package version,
or DSH dependency line only within explicitly authorized release or compatibility work.

Common checks:

```powershell
pnpm run typecheck
pnpm run build
pnpm run test:list
pnpm run test:module -- <module> [module...]
pnpm run test:integration -- <group> [group...]
pnpm run check:frontend
pnpm run check:roles
pnpm pack --pack-destination <approved-output-directory>
```

`pnpm test` remains the convenient build-plus-fast-smoke command. CI and release
also use that smoke entry after build and typecheck, alongside frontend, generated
role and package checks. Development and final acceptance select only affected
module suites and interface integrations; the explicit full diagnostic is not a
default gate. See [testing](testing.md). Dependency installation and lockfile
maintenance are separate authorized operations.

## Generated role assets

`src/roles.ts`, `src/prompts.ts`, and `prompts/source/` supply the maintained role
and workflow content. After changing inputs that affect rendered presets or the
base Deepwork prompt, run `pnpm run generate:roles`. CI uses
`pnpm run check:roles` and fails if `agent-presets/` or `prompts/deepwork.md` is
stale. Generated assets are package resources, not an alternate source of truth.

### Orchestrator and the Host standard preset

The [dispatcher mirror](../src/roles.ts) lists `command-goal` and `tool-goal`. At dispatcher admission, [Goal composition](../src/preset-registry.ts) uses the current Host `goals` service. Host-wide command and tool registrations remain inherited. For Web, the native registry identifies the active Goal modules in `standard`, including modules in groups, and supplies their resolution bases. Each needs one unambiguous declaration with literal settings. Multiple retained `standard` revisions, duplicate declarations of the same Goal module, isolated or intercepted Goal realms, and expression-valued Goal settings cannot be matched to resolved configuration through the registry; DSMM leaves the affected capability unmounted. Existing roots keep their admission. The Host owns the Goal service and round driver. Use `test:integration -- native-goal` with the target Host to exercise session isolation, active child permissions and hosts with Goal disabled.

On Host target updates, compare the target Host's native `standard` preset (`presets/standard.patch.yml` in `@deepseek-ai/dsh-web-app`) with Orchestrator for new rows and changed settings, including time context, scheduling, presentation and Office. Preserve Host enablement, DSMM's permission-wrapped tools and admitted delegation. Use `standard` as the comparison base even when the selected default is Orchestrator.

### Prompt and skill composition

Active Deepwork uses one DSMM-maintained source for model-neutral execution guidance—including blast-radius defect triage and shell dialect adaptation—in `prompts/source/shared/working-principles.md`. [Prompt assembly](../src/prompts.ts) inserts it after `general` for ordinary presets, or after role activation and before `default` for DW roles. Both paths then select [family calibration](model-routing.md#model-family-prompt-calibration) from the current route. A nonempty `overrideSection` replaces the common section, leaving applicable family calibration intact. With Deepwork off, neither section is injected.

- **Ordinary native preset:** active Deepwork supplies [general guidance](../prompts/source/deepwork/general.md), shell safety, lazy skills and behavior guidance for the selected model. GPT and Codex share the selected behavioral calibration with DW roles: [Astra 6.3+](../prompts/source/deepwork/gpt-6-3-astra.md), [base Astra 6 and Astra/Sol 6.2](../prompts/source/deepwork/gpt-compact.md), or [general GPT](../prompts/source/deepwork/gpt.md). Opus 5.6 adds [scope and wait guidance](../prompts/source/deepwork/claude-opus-5-6.md) to the Claude summary. Keep role and workflow instructions outside these resources. The neutral opening omits the stock model announcement. The native persona, model, effort and delegation authority stay in place; activating Deepwork does not grant a DSMM role or its planner/critic tools.
- **Admitted DSMM role:** the explicit preset or trusted invocation supplies the persona and permissions. Deepwork adds the common workflow, then the selected model calibration layers (`prompts/source/deepwork/{glm,gemini}.md` supply concise additive behavioral calibrations on top of the shared workflow prompt). Planner uses its own base followed by applicable additives. A category keeps its own family guidance followed by the matching additive, without a base-agent Gemini, GLM or planner layer. Reviewer, Oracle, Oracle 2nd and Cleanup Auditor are read-only leaves (`allowedChildren: []`). The [cleanup workflow](../prompts/source/shared/cleanup-audit.md) is included in the root's delegation guidance only with active Deepwork and a callable `dsmm-cleanup-auditor`.

The runtime catalog determines tool and skill availability. The six development skills apply at their respective software engineering stages; other work uses applicable domain skills and native delegation. A later user request supersedes only conflicting earlier user instructions. A permission gate may use the Host's explicitly offered approval for the same operation; user refusal or final denial ends it. If independent review is required, self-review does not satisfy it.

Generalized model guidance draws on OMO `59b4ac1f67` and Senpi `2026.11.23`. The shared GPT resource includes the read-wide-once and independent-call batching improvements from Senpi `#5161/#5162`. Upstream MIT notices for the [Astra 6.3+ resource](../prompts/source/deepwork/gpt-6-3-astra.md) (Senpi `2026.12.12` at `35b6f67742514ebb2458ceae651fca555100e83c`) and the [K3.1+ resource](../prompts/source/deepwork/kimi-k3-1.md) (Senpi `2026.11.3-3`, `kimi-k3-1.ts` at `29eedcbe7c0cdf1c89eac7c94d4093b485925303`) are centralized in root [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md); prompt source files contain no HTML license headers.

Ordinary presets and DW roles share [Neon progress guidance](../prompts/source/deepwork/gemini-4-neon.md) and the [V4.1 Flash action loop](../prompts/source/deepwork/deepseek-v4-1-flash.md) adapted from Senpi `2026.12.29-5`. Neon extends Gemini 4; Flash replaces generic DeepSeek guidance. If the Host reports an undeliverable handoff, check completed actions before reassigning outstanding work.

Senpi `2026.12.25-6` informs the compact GPT calibration, Opus 5.6 guidance, and shared task tracking: update the plan alongside the work where supported and mark completion only on results. See [third-party notices](../THIRD_PARTY_NOTICES.md) for sources. The debugging skill adapts OMO `6af94fd05c` for DAP adapter arguments and runtime examples.

Locale guidance is registered in the exact Agent scope independently of Deepwork
mode, the Deepwork module and subagent tools. It uses that Agent's captured
settings; a parent's later changes do not rewrite an existing child's locale.
Explicit user language requests take precedence. The setting governs visible
output, not internal reasoning or the Host UI. Role identity overrides use the
native scoped `harness:identity` section; provider-side hidden system instructions
are outside this registration boundary.

The invocation projection in the system prompt omits provider/model identifiers.
Actual request routes and native UI observations retain their original metadata.
The shared [working principles](../prompts/source/shared/working-principles.md) give every active Deepwork agent the same coordination guidance: send a self-contained brief, use known identities and completion notifications, and skip `list_agents` for independent work. Report once at completion; send an interim message only for an immediate decision or a requested update. When a child agent exposes `send_message`, `dsmm:child-reporting` (registered after `dsmm:deepwork` for both DSMM roles and ordinary native children) explicitly forbids repeating or summarizing an already-sent result in the closing assistant reply, overriding deliverable and self-contained final-answer formatting rules.

Runtime lifecycle guidance observes native tree support and the available controls. Same-tree messaging preserves the sender; interruption
uses ancestor authority. Cold continuation keeps its durable creator identity and
persisted own-session restriction ceiling while the verified live root owns the
admission lifetime. Current selected-profile content and role routing apply at
cold activation; resident captures stay immutable and approvals are never restored
from DSMM records. Ordinary native members use explicit null role/level selectors
and keep native model ownership. Their depth records contain only evidenced
inherited or explicit DSMM limits; an omitted limit remains unbounded in that
record. Native tools retain their current per-invocation depth checks. The public
native descriptor and lifecycle do not expose a tool-instance depth cap for DSMM
to preserve across Host configuration changes.

`prompts/source/shared/native-teams.md` supplies Team-specific task guidance only
when the native service is enabled and the current ToolSet admits Team tools.
Team definitions remain in their original conditional registration; inspection
without a ToolSet captures inherited ceilings without turning disabled tools on.
Readonly members retain list/get only, including when assigned as task owners.
Root reassignment produces `in_progress` work, task mutations do not wake members,
and persistence-uncertain mutations require rereading rather than automatic replay.
Task ownership and advisory write scopes never enlarge permissions.

Direct expression applies to all authored natural language, including documentation,
comments, and interface copy. Use contrast when it changes meaning. Interface text
should help people decide, act, or recover; preserve necessary warnings, disclosures,
and accessible names. Quotations, translations, and creative work retain their source
meaning and requested voice.

Effective Deepwork activation includes a short brainstorming orientation. Full
brainstorming remains a native skill loaded only when material uncertainty calls
for discovery or design; explicit mode-off and native skill controls remain
authoritative. Standing role, authorization and workflow rules do not depend on
loading the full skill. Planning and execution reviews continue for concrete
blocker or evidence progress, not unchanged doubts or repeated same-cause failures.
Harness failures and unmet requirements remain explicit rather than being treated
as product failures or successful completion.

Frontend work follows brief → build → subtract → verify. Small edits preserve
existing styles and required content. The state-and-flow route writes a state table for
unknown, failed, empty, loaded, saving and save-failed states, plus request-target binding,
stale responses, cancellation, re-entry and keep/clear behavior. Visual QA uses comparable
real before/after states, separates defects from taste and discloses missing evidence,
including widescreen `1920px`/`2560px` desktop checks, declarative CSS/dynamic stress-test
verification rather than single-viewport-only sampling, real `wheel`/pointer/keyboard
inputs, and hover/focus layout stability (no border-width, padding, or font-weight shifts).
Held, failed, switch, twice and re-entry checks follow real user paths and record confirmed
interception, request counts and targets, persisted results, and keep/clear observations.
Source-only findings are TRACED; unobserved conditions are UNVERIFIED. Cleanup covers only
run-owned resources, and shell safety requires moving or writing requested deliverables to
their durable target path before removing temporary directories or disposable worktrees.
Research reporting loads the native `report-fidelity` skill on demand for source support,
units, derived calculations, quotations and translation meaning, without mandatory ledgers
or large-workflow requirements for simple questions; research and code/doc-search guidance
leads with conclusions and cites local file/line locations or authoritative/commit-pinned
external sources. These local adaptations preserve DSH ownership of tasks, lifecycle,
permissions and persistence.

Planner, plan-critic and reviewer guidance treats a confirmed state as usable until there is evidence of a change. The design and review skills keep database transactions short: no locks across long-running application work, precautionary rereads before writeback or broad integrity scans. Reviewers treat removing or weakening an existing concurrency or ordering guard without concrete evidence that the ordering invariant still holds as a blocking defect; debugging guidance requires deterministic interleaving regression tests for ordering/concurrency fixes without introducing tool-specific formal verifiers. GPT-family guidance protects the normal path from speculative defenses in both ordinary Deepwork and admitted role prompts.

Test guidance chooses checks by observable requirements, credible regressions,
and existing owner coverage, without test-only production interfaces. Report
fidelity compares extracted or converted numbers with originals, retains
chart/header/footnote context, and discloses partially applied edits. Interaction
guidance uses stable content slots and checks affected WCAG 2.2 A/AA criteria
with their exceptions; scoped evidence is not whole-product conformance. These
principles are independently expressed for the local workflow after comparison
with OMO shared-skills at `ed3693483e`; no mutation tool, research ledger, frontend
detection SDK, or third-party resource-pin update is included.

The `report-fidelity` skill follows native metadata discovery, lazy body loading,
and the normal skill setting. Historical child captures without that setting keep
it disabled; new captures retain their captured value independently of later
parent settings, without changing the child's authority ceiling.

The native `avoid-ai-slop` skill prevents concrete slop risks during authorized
code, test or documentation work; it is not an automatic `remove-ai-slops` cleanup.
Its short guide lives in `prompts/shared/avoid-ai-slop.md` and is assembled once in
the existing active Deepwork section for ordinary Agents, roles and categories,
including custom section overrides. It is absent when the skill or Deepwork is
disabled, never part of a permanent role persona, and never substitutes for the
native catalog's selected skill body or invocation policy. Full bodies stay lazy.
Historical v1/v2/v3 child captures without `avoid-ai-slop` restore it as disabled;
explicit booleans remain captured without a protocol version or authority change.

## Selective superpowers sources

The maintained [brainstorming](../skills/brainstorming/SKILL.md),
[writing-plans](../skills/writing-plans/SKILL.md),
[subagent-driven-development](../skills/subagent-driven-development/SKILL.md),
[requesting-code-review](../skills/requesting-code-review/SKILL.md), and
[using-git-worktrees](../skills/using-git-worktrees/SKILL.md) resources
selectively adapt their corresponding `obra/superpowers` v7.1.0 skills, while
[dispatching-parallel-agents](../skills/dispatching-parallel-agents/SKILL.md) and
[receiving-code-review](../skills/receiving-code-review/SKILL.md) adapt v6.2.0. The
planning decision/signature/assertion and path+symbol guidance comes from the v7.1.0
[writing-plans skill](https://github.com/obra/superpowers/blob/v7.1.0/skills/writing-plans/SKILL.md);
small-change fast-path, look-before-asking, user-vocabulary framing, decided-item/scope-limit separation, open-vs-option questioning, explicit-vs-autonomous brainstorm pacing, and brief text-sketch guidance comes from the v7.1.0
[brainstorming skill](https://github.com/obra/superpowers/blob/v7.1.0/skills/brainstorming/SKILL.md);
and implied-input, cadence-respecting review, plan closing checks, full commit-message committed-range reviews, and unjudged-evidence guidance comes from the v7.1.0
[reviewer template](https://github.com/obra/superpowers/blob/v7.1.0/skills/requesting-code-review/code-reviewer.md)
and related skill references. Upstream copyright and MIT notices for the adapted skills are centralized in root [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) without scattered per-skill `LICENSE` files or HTML attribution comments in `SKILL.md` bodies.

Maintained native skills carry one shared, version-free `## DSH resource and authority contract`
header covering native skill loading, `resourceBase` relative path resolution, exposed
tool/role ceilings, active language/shell rules, and explicit Git/external-action
authorization (`avoid-ai-slop` omits the header and `report-fidelity` keeps its own
compact contract). Conditional workflow guidance covers explicit-interview override and
on-the-fence clarification in `brainstorming`, light surrounding context mining in
`requesting-code-review`, and clean-context delta re-review harmonized with
`prompts/source/terminal/orchestrator.md`. Conditional detail is split only by
responsibility: brainstorming loads
`references/artifacts-and-evidence.md` when producing durable artifacts or test
guidance, and subagent-driven development loads
`references/worker-return-and-review.md` when workers return or implementation
review becomes relevant. These resources do not import upstream fixed design
approval, workspace ledgers, mandatory commits, universal TDD or per-task review,
or nested workflow controllers.

## Frontend resources and provenance

The full `skills/frontend/` runtime tree is maintained in this repository and shipped in
the npm package without upstream metadata or license files inside `skills/`.
`scripts/frontend-recipe.mjs`, fixed upstream commits,
`scripts/frontend-materialized.json`, and root `THIRD_PARTY_NOTICES.md` define its
provenance and license boundary, retaining the verified offline catalog (153 Layer B
brand and aesthetic-archetype `DESIGN.md` references — 152 from `open-design` plus
project-original `aside.md` — and 2 `taste-skill` v2.6.0 references: `taste-skill.md`
and `taste-copywriting.md`). The local
`references/perfection/state-and-flow.md`, `references/design/dribbble.md`, and
behavioral/QA adaptations in `skills/frontend/SKILL.md`,
`references/design/{README,_INDEX,clone-from-url,design-system-architecture,interaction-skill}.md`,
and `references/visual-qa.md` reference OMO `59b4ac1f67`, `dc44c97abc`, `317fd11bb2`,
`573e7885f6`, and `d6cd0295df` in `THIRD_PARTY_NOTICES.md`; they are not fixed-pin
materialization inputs and require no new inventory entries.

Ordinary build and `check:frontend` are offline. They require the complete local
resource set and never download or replace files. `pnpm run sync:frontend` is the
only network materialization command; use it only with explicit authorization. It
verifies each fetched source against its pinned Git blob before extracting the
model-facing reference. Keep upstream headers, hooks, source records, and credits
out of those excerpts. `blob` identifies the source; `referenceBlob` identifies
the local excerpt when different. Review and commit the resource and inventory
changes together.

## Utility skill boundaries (`ast-grep` and `coding-agent-sessions`)

- `skills/ast-grep/` installs the fallback binary into a per-user cache directory
  (`%LOCALAPPDATA%\dsmm-ast-grep\bin` on Windows; `${XDG_CACHE_HOME:-$HOME/.cache}/dsmm-ast-grep/bin`
  on Unix) while preserving `DSMM_AST_GREP_BIN_DIR`, `DSMM_AST_GREP_SG_PATH`,
  `~/.dsmm/runtime/ast-grep`, and legacy `<skill_root>/bin` fallbacks; its Python helper sets
  `sys.dont_write_bytecode = True` and examples use `python3 -B`.
- `skills/coding-agent-sessions/` retains its zero-dependency Python 3.11+ standard-library
  implementation (rather than adopting an external TypeScript SDK) with DSH boundaries,
  `~/.omo` discovery for `senpi`, intermediate `user_message` search matching across Codex transcript and index records,
  `sys.dont_write_bytecode = True` / `python3 -B`, and host-neutral subagent examples.
## LSP dependency boundary

DSMM retains only configuration and smoke-test integration for `ocmm-lsp mcp`.
The executable, native binaries, platform packages and their release lifecycle are
provided by the published `ocmm` npm package. Do not copy LSP source, native build
logic or platform publication into this repository. Dependency and lockfile
maintenance must ensure the published package and matching optional platform
package are available without relying on a sibling checkout.

## Release

Pull requests and branch pushes run `.github/workflows/ci.yml` and never publish.
Only an exact `v<package-version>` tag can enter `.github/workflows/release.yml`.
See [releasing](releasing.md) for immutable publication rules and npm Trusted
Publishing prerequisites.
