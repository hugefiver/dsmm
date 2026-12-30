# Model routing

Providers, accounts and credentials remain native DSH configuration, never named-profile contents.

See [Host compatibility](compatibility.md) for the supported range and current acceptance target. Standard calls use native prepared calls. The public Pi-AI completions seam supports self-contained literal and explicit model-mapping raw configurations; unsupported catalog-backed raw combinations are rejected without affecting standard calls.

## Root policy and child defaults

`rootModelPolicy` is a deployment setting with two values:

- **`native` (default):** roots retain native assembled provider/model/effort, including implicit defaults before the first `model/selection` event. Activating Deepwork, choosing a preset, saving/selecting a profile or refreshing a cold admission does not implicitly apply a root primary. **Use profile model** is the explicit native selection action against admitted configuration; later manual choices remain authoritative. Root retry preserves the native downstream configuration and does not automatically select a profile fallback channel.
- **`configured`:** eligible roots with Deepwork enabled and an effective DSMM role can start on that role's configured primary and ordered fallback routes. Without an explicit primary, the initial route inherits the native baseline. Ordinary sessions with Deepwork mode off and no effective DSMM role retain native routing. Configuration does not grant a role, enable a disabled module or bypass native capability checks.

Global and native-profile configuration may set this policy; named profiles cannot override it. Clearing a native-profile override restores inheritance from Global. The policy applies to the deployment, not to a detected client: a Web session in the same configured deployment follows it too. A separate Desktop deployment retains the default `native` behavior. Saving desired configuration does not replace an existing Agent's immutable admission; use the existing admission lifecycle to adopt changes.

Both policies respect subsequent native model and effort choices. Applying a profile to the current session or clearing its override preserves the effective model. To switch to the profile's primary, explicitly choose **Use profile model**. This selects it once; later turns follow the native picker. Selecting a future default leaves the current session unchanged.

On DSH 0.3.0-rc.1 the initial route is visible through `agent.model.current()`. A step already in progress keeps its captured selection. On resume, a new selection supplied by the Host takes precedence over the saved session model. Status distinguishes a fresh native selection or the most recent request route from the profile's declared model.

Selection/proposal effort is distinct from the effective adapter default. With passthrough OFF, a configured effort does not override defaults: the proposal can omit effort while `prepareCall` resolves the adapter's default for HTTP. Explicit native effort remains explicit. DSMM's plugin metadata associates only its own newly appended selection events with their exact routes; it is not admission or delegation authority.

`roleRouting` is keyed by canonical IDs such as `dsmm-reviewer`, not tool names or labels. Each entry accepts `primary`, ordered `fallbackRoutes`, `strategy`, bounded `rateLimit`, and `levels`. Omitted primary normally inherits the native parent route for a child. Explicit host options on new delegation retain their priority. Historical descriptor options are reconstruction defaults, not a new override of current DSMM routing. A cold child resolves its invocation again, taking its own explicit native selection before configured-route preparation; a configured model that will not be used is not a preflight dependency. Ancestor selections, labels and old request defaults are not child selection intent.

An enabled [Cleanup Auditor](agent-presets.md#cleanup-audit) without its own `primary` uses the active profile's `dsmm-oracle.primary` when Oracle is enabled and has a primary. Otherwise it inherits the parent route. This default is resolved at runtime; the auditor keeps its own levels, fallback routes, strategy and rate limits.

```jsonc
{
  "roleRouting": {
    "dsmm-reviewer": {
      "primary": { "provider": "my-provider", "model": "review-model" },
      "levels": {
        "low": { "reasoningEffort": "low" },
        "high": { "reasoningEffort": "high" },
        "max": { "provider": "my-provider", "model": "large-review-model", "reasoningEffort": "max" }
      },
      "fallbackRoutes": [],
      "strategy": "startup-lock"
    }
  }
}
```

These identifiers are placeholders for resolvable routes. Native model selection and standard requests retain the owning adapter's exact effort validation and encoding. Raw support doesn't authorize rewriting advertised capabilities, weakening manual-choice validation or changing standard effort encoding.

## Native prepared calls and raw parameters

`modelParameters.passthrough` is an ordinary Core setting, defaulting to `true`, resolved through Global, explicit native profile and admitted named overlays. It's independent of Deepwork enablement and doesn't prove that a raw executor is installed. Save and future-default selection preserve the original JSON; each admitted Agent keeps its immutable policy.

With passthrough **ON**, applicable routes retain bounded opaque JSON for a supported raw adapter. With **OFF**, opaque/custom parameters remain stored but aren't sent, and configured effort doesn't override native defaults. Native-root model/effort choices and child selection retain their existing authority; `rootModelPolicy: "configured"` explicitly selects configuration-led root routing instead. OFF doesn't erase configuration or force replacement effort.

Standard requests that the native adapter can fully express and consume use native `LlmRuntime.prepareCall`: route, defaults, validation, adapter generation and single dispatch remain native-owned. A synchronous configure callback can't change the captured route. An earlier `resolveCallConfig` query isn't a generation credential for later execution. Native catalog/model APIs remain the directory; DSMM doesn't add another model registry or scheduler.

rc.2's `LlmCallConfig` doesn't carry arbitrary provider JSON, and its Pi-AI stream doesn't consume `stop`. Such custom or stop-only requests use the minimal public Pi-AI `openai-completions` adapter/payload seam. It supports self-contained literal and explicit model-mapping configurations. Catalog-backed raw combinations that can't be reliably reproduced are rejected regardless of whether the parameter source is native selection or DSMM configuration. The loop request stays frozen and isn't patched through `llm/stream`. Standard Coding remains available. Responses and other APIs aren't covered by this raw seam.

The raw seam captures the actual registered adapter fiber, provider configuration and credential-reference generation, with native `LlmAdapter.prepareCall` model/capability checks and single dispatch. Admission, cancellation and owner generations are rechecked after awaits and before submission. Native attribution, attachments, system prompts, tool updates and error classification are preserved. Credentials aren't copied into profiles or resolved through an ambient fallback. Standard native effort encoding remains unchanged; a raw payload hook can't mutate a captured native route or widen its authority.

Saving or selecting a future default preserves route JSON without sending a completion. Actual invocation/preparation checks provider/model support. Existing Agents use admitted parameter policy, while native reactivation resolves current configuration. **Use profile model** is a separate native selection action, not raw execution authorization.

```jsonc
{
  "roleRouting": {
    "dsmm-doc-search": {
      "primary": {
        "provider": "my-provider", "model": "search-model", "reasoningEffort": "medium",
        "temperature": 0, "full": false, "count": 0, "optional_value": null,
        "customParameters": { "rows": [false, 0, null, [], {}] }
      },
      "fallbackRoutes": [
        { "provider": "my-provider", "model": "fallback-model-a", "reasoningEffort": "high", "fallback_kind": "a" },
        { "provider": "my-provider", "model": "fallback-model-b", "reasoningEffort": "high", "fallback_kind": "b" }
      ]
    }
  }
}
```

Additional route properties are bounded plain JSON. Their names, values and presence are preserved, including an ordinary property named `customParameters`. In the supported completions seam, `reasoningEffort` and raw `reasoning_effort` are mutually exclusive. So are `maxTokens`, `max_tokens`, `max_completion_tokens` and `max_output_tokens`. A raw token field must match the actual API/model field and native context budget; conflicts refuse before HTTP rather than rewriting values or selecting a fallback. Raw JSON can't override provider/model, messages, tools, authentication, endpoint, headers, signals, callbacks or authority fields. Native attribution remains authoritative.

The initial matching candidate preserves downstream-only request controls, while its explicitly configured fields take precedence. Same-route retries retain the failed request's complete explicit parameters. Every fallback owns its full parameter set across later steps and turns; primary-only properties never flow into it. Complete JSON values distinguish parameter-only changes at the same provider/model, while key order doesn't. Missing admission or an unsupported raw adapter must not silently fall through to native dispatch with parameters removed.

The native root model-selection API has a separate provider/model/effort contract. Its capability and manual-intent checks are independent of live overlay Apply; it doesn't write a profile selection pointer.

## Native dynamic request headers

On supported DSH 0.3 and 0.4 Hosts, DSMM-owned standard and raw Pi-AI adapters preserve the native synchronous `llm-pi-ai/request-headers` hook. Borrowed raw adapters use the original provider registration scope; borrowed standard adapters keep their native hook without a duplicate invocation. A borrowed raw call requires the adapter's own dictionary entry to be the effective provider. A later provider row overriding that entry invalidates pending raw calls. Standard calls follow the native selection.

Each inference dispatch receives fresh headers and native frozen request metadata (`provider`, `model`, `sessionId`, `purpose`, `baseURL`). Native attribution remains authoritative after the waterfall. A hook exception follows the native `REQUEST_HEADERS` error path before inference I/O; cancellation and adapter retirement still prevent submission. Model discovery does not acquire an inference-header hook.

DSMM adds no business headers or header configuration. Credentials remain native-owned, and route JSON cannot supply headers or authentication fields.

## Invocation selection

Calls default to `level:"normal"`, meaning primary or inherited routing. There is no `levels.normal` setting. `low`, `high` and `max` must be configured for that exact target; an unconfigured requested level refuses before a model request. Orchestrator isn't a child delegation target and doesn't accept level configuration. Levels don't synthesize suffixed personas or change workflow ownership.

A level override is either `{reasoningEffort}` or a complete route with `provider`, `model` and optional effort/JSON parameters. Effort-only selection keeps the resolved model and applies the exact effort to candidate preparation. A complete route replaces the route parameters together; omitted effort isn't borrowed from the old route. Native host options are then honored, and an admitted invocation `route` has final override precedence.

Model-facing `route` is absent by default. Explicit deployment `subagents.allowRouteOverride:true` makes it available with the same effort-only/complete-route grammar; a named overlay can't grant this permission. A complete invocation route fixes initial preparation to that route and removes fallback routes. Effort-only overrides retain configured candidates with the requested effort. All paths still require native preflight and role/depth/filter admission. `modelSelectionSettings:false` remains in native child options.

Invocation metadata reports role, label, effective level, route source (`inherited`, `primary`, `level`, or `invocation-route`), mode and actual IDs when available. Raw call arguments aren't evidence that a route executed.

## Tool topology and target filters

`subagents.toolTopology:"per-role"` exposes individual base-role tools such as `dsmm_builder`, `dsmm_plan_critic` and `dsmm_oracle_2nd`, plus `dsmm_category` for category targets. `"parameterized"` exposes `dsmm_role` with a required `role` parameter and `dsmm_category` with a required `category` parameter. Both parameters use canonical `dsmm-*` IDs, and empty groups have no entry. Native provider aliases remain `dsmm-role-<source-name>`.

Entries contain only currently admitted targets of the correct kind. Exact caller definition, provider identity, role matrix, enablement and native depth capability are checked again at execution. The merged entry name doesn't broaden authority: inherited allow/deny filters still constrain individual targets by canonical per-role tool names. Disabled or cross-kind targets refuse. See [Agent authority](agent-presets.md#delegation-authority).

## Locks, fallback and capture

Child preparation and eligible configured-root preparation select the primary or first resolvable configured candidate in order without a sacrificial request. No admissible candidate produces a visible no-request refusal, not silent baseline routing. Explicit `fallbackRoutes:[]` disables inheritance of a fallback chain. Omitted role strategy/retry fields inherit `runtimePolicy`; `startup-lock` is the default.

Supported DSH 0.3 and 0.4 Hosts fix the provider, model and effort before each step. Both `startup-lock` and `rate-limit-fallback` permit only bounded same-route `RATE_LIMIT` retries with positive evidence that no output was accepted. Counters and locks aren't shared between roles or sessions; duplicate errors don't count twice, success resets consecutive counts, and exhausted chains don't wrap.

Only provider absence established through the public registration directory, or adapter-proven `UNKNOWN_MODEL`, can advance a remaining startup candidate before accepted output/tool fragments. A generic `NO_ADAPTER` from preparation, middleware or an unready registered adapter is not absence proof. Transport, authorization, quota, payment, context and cancelled failures don't authorize model hopping. Partial text, reasoning or tool output forbids automatic retry, including same-route retry. Roots using `native` remain on their native route; eligible `configured` roots use the same bounded fallback rules as configured role routing. See [runtime recovery](runtime-recovery.md).

Resident Agents and freshly delegated children use immutable admitted policy, not a later draft or desired deployment. Cold continuation obtains current policy at its new activation. Child initial routes don't override later accepted native manual intent or valid fallback every turn. Omitted effort clears stale explicit effort. Profile storage, native persistence and execution ownership remain separate; see [profiles](profiles.md#storage-and-lifetime) and [compatibility](compatibility.md).

On cold restoration the root's manual profile or baseline supersedes the child's earlier profile ID. A historical invocation level still configured for the role applies; if retired, the child uses the current normal route. Its own explicit native model selection takes precedence. New requests must still use an available level. New epochs isolate historical route locks and retry counters. The existing DSMM owner performs admission → recovery preparation → role routing → parameter/model validation → final snapshot/capture → native `prepareCall`; stock-only integrations use the same preparation body once. Exact proposal, Agent, scope, signal and single-consumption checks remain mandatory.

## Observed route versus declared route

The child report compares initial route from real `invocation-capture` with live route from that child's `own-native-request-header`. Neither substitutes for the other. Missing capture is `missing-invocation-capture`; live unknown reasons include `no-own-request-header`, `invalid-own-request-header` and `not-observed`. A root header, inherited history prefix or configured primary isn't proof of the child's own executed route. Compatibility invocation projections are labeled as such, not presented as this comparison.

Foreground tool cards subscribe through the native read-only Gateway stream before the result arrives. Observation carries only provider/model/effort, role/level and exact call/lifetime identity; additional execution parameters remain outside this DTO. Actual effort that the header does not report is shown as unreported. Disconnects or terminal authorization failures invalidate active actual evidence; settled observations stay frozen.

Provider call IDs can repeat across requests. Reuse never blocks delegation: ambiguous live card correlation is removed, while each final result retains its own child/run-bound comparison. Watching a child session requires verified live lineage and grants no additional prompt or interrupt authority. Closing observation leaves native execution and delivery ownership unchanged.

## Model-family prompt calibration

With Deepwork active, [prompt assembly](../src/prompts.ts) selects guidance from the first recognized model identity in the current route. A provider name or later model name cannot supply its family or version. Ordinary presets and admitted DW roles share the same workflow-independent GPT/Codex calibration. For other recognized families, ordinary presets use a short behavior summary and DW roles use the resources below. Selection changes prompt text, not native capabilities, reasoning effort or fallback routes.

| Recognized model | DW calibration |
| --- | --- |
| Astra series at version 6.3 or later | `gpt-6-3-astra` calibration replaces the shared `gpt` layer. This includes familyless forms such as `6.3-astra` and composite `gpt-6.3-astra-codex`; the latter also retains the Codex compatibility base. Other 6.3 series and bare `gpt-6.3` do not qualify. |
| GPT-6 base Astra, GPT-6.2 Astra or Sol | `gpt-compact` replaces `gpt` across ordinary presets, roles and categories. Codex aliases retain the compatibility base where applicable. |
| All other GPT or Codex identities | Shared `gpt` execution guidance; Codex models also use the native tool-compatibility base where a model base applies. |
| Claude, any generation (including Opus, Fable and Mythos) | `claude` across roles and categories. Only Opus 5.6 adds `claude-opus-5-6` for requested scope, counts, methods and external waits. Ordinary presets add the same guidance to the Claude summary. |
| Grok | `grok` additive across roles and categories. Grok prompt recognition leaves its reasoning family unknown. |
| DeepSeek | `deepseek-flash` and V4.1 Flash (`v4.1`, `v4-1`, `v4p1`) use `deepseek-v4-1-flash` instead of the generic DeepSeek layer or summary. V4 Flash and Pro keep generic guidance. |
| Gemini | `gemini` where a model base applies; major 4 and later also receive `gemini-4`. `gemini-4.x-pro` qualifies; bare `4.x` does not identify Gemini. `gemini-4-neon` and `gemini-neon-latest` add `gemini-4-neon` after Gemini 4 guidance, including the ordinary preset's short summary. |
| GLM | `glm` where a model base applies. |
| Kimi | K3.1 and later (including `k3p1`, K3.2 and K4) use `kimi-k3-1`; older and unversioned identities use `kimi`. `kimi-k27` denotes K2.7. |
| SWE | `swe-2` for major 2 and later; neither `swe-1` nor `swe-latest` qualifies. |

Numeric thresholds apply to the recognized model's own version. Planner and category composition, source attribution and generated assets are described in [maintenance](maintenance.md#generated-role-assets).

## Generic model parameters

All providers use the same native capabilities, `modelParameters`, role primary/fallback/level settings and explicit invocation controls. Omitted effort remains native-owned; DSMM introduces no brand default or advertised-effort fallback. `deepseekV4ProCalibration`, `deepseekV4ProDefaultReasoningEffort`, `deepseekFlashCalibration`, `deepseekFlashDefaultReasoningEffort` and the retired MaxReasoningPresets fields reject configuration input with `deprecated-field`. Operators edit invalid configuration explicitly; historical child evidence is not rewritten.

## Non-role native subagent model routing

DSMM uses DSH's native `subagent` model-selection service (`ctx.subagentModelSelection.allowedRoutes()`) for non-role routing. Under `subagents.nativeModelRouting`, `enabled` and `orchestratorEnabled` default to `false`. Configure independent profiles under **Settings → Subagent Routing** (`<resolvedDshHome>/plugins/dsmm/subagent-routing-profiles/`).

- **Profile document:** A profile holds 1–32 categories. Each category has a required `description`, an optional `label`, an ordered `chain` of up to 32 routes, optional `low` / `medium` / `high` difficulty overrides, and an optional `starred` flag (★).
- **Delegation guidance:** `encouragementPolicy` accepts `"standard" | "all" | "starred-only"`. `standard` (default) prioritizes matching ★ work without restricting other categories. `all` encourages proactive delegation of suitable bounded work across categories. `starred-only` encourages only ★ work; an unstarred category requires an explicit user request for that category, not a general request to use subagents. With no stars, the main agent handles work by default. This is prompt guidance, not a permission grant. A session override takes precedence over the routing profile, then deployment settings. Within the profile or deployment settings, an explicit policy wins over legacy `encourageSubagent` (`true` → `all`, `false` → `standard`).
- **Route entries and aliases:** A route entry is either a direct `{provider, model, reasoningEffort?}` route or an alias reference `{alias, reasoningEffort?}`; both forms mix freely in one chain. An alias may not be combined with `provider`/`model`, and an alias resolves to a direct route, so aliases cannot nest. A profile defines at most 32 `aliases`, each mapping an alias ID to one direct route; alias IDs use `/^[a-z0-9][a-z0-9_-]{0,31}$/`. An alias reference resolves to its target before session filtering, and its own `reasoningEffort` overrides the alias default, which is kept when the reference omits it.
- **Difficulty overrides:** A `low`, `medium` or `high` override is a complete direct route, an alias route, or an effort-only `{reasoningEffort}` entry. Effort-only overrides adjust the effort on top of the selected permitted chain route.
- **Runtime gating and filtering:** The `dsmm:subagent-model-routing` section requires an enabled session, a selected routing profile and a visible native `subagent` tool accepting `provider`, `model` and `reasoning_effort`. DSMM filters category chains and overrides against the current `ctx.subagentModelSelection.allowedRoutes()` result. If the service is unavailable or the list is empty, a historical session record cannot restore permission. Effort-only overrides require an allowed base route. Omit all three fields to use the Host default.
- **Session scope and lifetime:** The DSMM composer menu (or header fallback) lets the local writable operator change the exact live ordinary root's routing switch (on, off, inherit), profile scope (`inherit` the future default, `none`, or `selected`) and delegation policy (override or inherit) independently, even during a turn. Named Deepwork profile changes still require an idle subtree. `dsmmSubagentRouting/describeSession` and `updateSession` use a strict codec and revision CAS to reject stale edits. The version-1 `plugin:dsmm/subagent-routing` session record stores `enabled`, `profileScope`, `profileId` and optional `encouragementPolicy` (absent or null means inherit). Cold restoration reads the record and loads the latest saved profile content. A session without a record inherits its parent's or owner's captured scope; a root falls back to deployment defaults.
- **Prompt lifetime:** Changes take effect on the next step, including within the same turn. Before compaction, DSH appends only changed guidance or a withdrawal notice, preserving the system-prompt head and its cached prefix. Unchanged guidance is not repeated. After compaction, DSH rebuilds the system-prompt head with the latest effective guidance. An unreadable or invalid profile leaves the session usable without this section.
- **Orchestrator and DSMM role interaction:** When routing is enabled for the session (the session override or the deployment default) and `subagents.nativeModelRouting.orchestratorEnabled` is `true`, an admitted `dsmm-orchestrator` root with an active native model-selectable `subagent` tool backed by a local continuable provider receives the routing guidance and is permitted to dispatch native `subagent` calls alongside DSMM role tools. Ordinary inherited children created by Orchestrator through native `subagent` inherit parent tool ceilings and have the `dsmm-orchestrator` persona stripped so they act as general subagents; external non-continuable backends remain denied. When DSMM role delegation tools also expose a `route` parameter (deployment `routeOverride`), the guidance notes that models may adjust DSMM role subagent models when permitted. Other DSMM roles do not receive native subagent routing guidance or native `subagent` dispatch access.

*Author's note: For an operator assigning child models; configure exact resources and verify the child's own request route rather than treating role names as model proof.*
