# Model routing

Providers, accounts and credentials remain native DSH configuration, never named-profile contents.

DSMM supports the Host range declared in [compatibility](compatibility.md), including DSH `0.2.1-rc.2` and `0.2.2-rc.1`. Standard calls use native prepared calls. The public Pi-AI completions seam supports self-contained literal and explicit model-mapping raw configurations; unsupported catalog-backed raw combinations are rejected without affecting standard calls.

## Root policy and child defaults

`rootModelPolicy` is a deployment setting with two values:

- **`native` (default):** roots retain native assembled provider/model/effort, including implicit defaults before the first `model/selection` event. Activating Deepwork, choosing a preset, saving/selecting a profile or refreshing a cold admission does not implicitly apply a root primary. **Use profile model** is the explicit native selection action against admitted configuration; later manual choices remain authoritative. Root retry preserves the native downstream configuration and does not automatically select a profile fallback channel.
- **`configured`:** eligible roots with Deepwork enabled and an effective DSMM role can start on that role's configured primary and ordered fallback routes. Without an explicit primary, the initial route inherits the native baseline. Ordinary sessions with Deepwork mode off and no effective DSMM role retain native routing. Configuration does not grant a role, enable a disabled module or bypass native capability checks.

Global and native-profile configuration may set this policy; named profiles cannot override it. Clearing a native-profile override restores inheritance from Global. The policy applies to the deployment, not to a detected client: a Web session in the same configured deployment follows it too. A separate Desktop deployment retains the default `native` behavior. Saving desired configuration does not replace an existing Agent's immutable admission; use the existing admission lifecycle to adopt changes.

Both policies respect subsequent native model and effort choices. Applying a profile to the current session or clearing its override preserves the effective model. To switch to the profile's primary, explicitly choose **Use profile model**. This selects it once; later turns follow the native picker. Selecting a future default leaves the current session unchanged.

On DSH 0.2.1, a configured initial route can differ from the native picker. On DSH 0.2.2 the initial route is visible through `agent.model.current()`. A step already in progress keeps its captured selection. On resume, a new selection supplied by the Host takes precedence over the saved session model. Status distinguishes a fresh native selection or the most recent request route from the profile's declared model.

Selection/proposal effort is distinct from the effective adapter default. With passthrough OFF, a configured effort does not override defaults: the proposal can omit effort while `prepareCall` resolves the adapter's default for HTTP. Explicit native effort remains explicit. DSMM's plugin metadata associates only its own newly appended selection events with their exact routes; it is not admission or delegation authority.

`roleRouting` is keyed by canonical IDs such as `dsmm-reviewer`, not tool names or labels. Each entry accepts `primary`, ordered `fallbackRoutes`, `strategy`, bounded `rateLimit`, and `levels`. Omitted primary inherits the native parent route for a child. Explicit host options on new delegation retain their priority. Historical descriptor options are reconstruction defaults, not a new override of current DSMM routing. A cold child resolves its invocation again, taking its own explicit native selection before configured-route preparation; a configured model that will not be used is not a preflight dependency. Ancestor selections, labels and old request defaults are not child selection intent.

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

The native Root model-selection API remains its separate provider/model/effort contract. Its capability and manual-intent checks are independent of unavailable live overlay Apply; it doesn't write a profile selection pointer.

## Native dynamic request headers

On DSH `0.2.2-rc.1`, DSMM-owned standard and raw Pi-AI adapters preserve the native synchronous `llm-pi-ai/request-headers` hook. Borrowed raw adapters use the original provider registration scope; borrowed standard adapters keep their native hook without a duplicate invocation. Configuration and ownership checks use rc.1's public effective configuration and canonical live Fiber, while rc.2 retains its effective `fiber.config` source. Configuration changes and retired registrations invalidate prepared raw calls.

Each inference dispatch receives fresh headers and native frozen request metadata (`provider`, `model`, `sessionId`, `purpose`, `baseURL`). Native attribution remains authoritative after the waterfall. A hook exception follows the native `REQUEST_HEADERS` error path before inference I/O; cancellation and adapter retirement still prevent submission. Model discovery does not acquire an inference-header hook.

DSMM adds no business headers or header configuration. Credentials remain native-owned, and route JSON cannot supply headers or authentication fields. DSH `0.2.1-rc.2` retains its existing adapter behavior without a synthetic replacement hook.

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

`startup-lock` keeps the admitted route across turns and bounded positively no-output-safe `RATE_LIMIT` retries. `rate-limit-fallback` may advance the ordered chain after the configured threshold, within finite switch/delay limits. Counters and locks aren't shared between roles or sessions; duplicate errors don't count twice, success resets consecutive counts, and exhausted chains don't wrap.

Only provider absence established through the public registration directory, or adapter-proven `UNKNOWN_MODEL`, can advance a remaining startup candidate before accepted output/tool fragments. A generic `NO_ADAPTER` from preparation, middleware or an unready registered adapter is not absence proof. Transport, authorization, quota, payment, context and cancelled failures don't authorize model hopping. Partial text, reasoning or tool output forbids automatic retry, including same-route retry. Roots using `native` remain on their native route; eligible `configured` roots use the same bounded fallback rules as configured role routing. See [runtime recovery](runtime-recovery.md).

Resident Agents and freshly delegated children use immutable admitted policy, not a later draft or desired deployment. Cold continuation obtains current policy at its new activation. Child initial routes don't override later accepted native manual intent or valid fallback every turn. Omitted effort clears stale explicit effort. Profile storage, native persistence and execution ownership remain separate; see [profiles](profiles.md#storage-and-lifetime) and [compatibility](compatibility.md).

Native cold restoration establishes a new exact-Agent admission from current configuration and verified native ownership, not from serialized runtime authority. Old capture metadata may supply profile ID and explicit level intent only. A missing capture does not block a native DSMM descriptor. New epochs isolate historical route locks and retry counters. The existing DSMM owner performs admission → recovery preparation → role routing → parameter/model validation → final snapshot/capture → native `prepareCall`; stock-only integrations use the same preparation body once. Exact proposal, Agent, scope, signal and single-consumption checks remain mandatory.

## Observed route versus declared route

The child report compares initial route from real `invocation-capture` with live route from that child's `own-native-request-header`. Neither substitutes for the other. Missing capture is `missing-invocation-capture`; live unknown reasons include `no-own-request-header`, `invalid-own-request-header` and `not-observed`. A root header, inherited history prefix or configured primary isn't proof of the child's own executed route. Compatibility invocation projections are labeled as such, not presented as this comparison.

Foreground tool cards subscribe through the native read-only Gateway stream before the result arrives. Observation carries only provider/model/effort, role/level and exact call/lifetime identity; additional execution parameters remain outside this DTO. Actual effort that the header does not report is shown as unreported. Disconnects or terminal authorization failures invalidate active actual evidence; settled observations stay frozen.

Provider call IDs can repeat across requests. Reuse never blocks delegation: ambiguous live card correlation is removed, while each final result retains its own child/run-bound comparison. Watching a child session requires verified live lineage and grants no additional prompt or interrupt authority. Closing observation leaves native execution and delivery ownership unchanged.

## Model-family prompt calibration

With Deepwork active, [prompt assembly](../src/prompts.ts) selects guidance from the first recognized model identity in the current route. A provider name or later model name cannot supply its family or version. Ordinary presets and admitted DW roles share the same workflow-independent GPT/Codex calibration. For other recognized families, ordinary presets use a short behavior summary and DW roles use the resources below. Selection changes prompt text, not native capabilities, reasoning effort or fallback routes.

| Recognized model | DW calibration |
| --- | --- |
| Astra series at version 6.3 or later | `gpt-6-3-astra` calibration replaces the shared `gpt` layer. This includes familyless forms such as `6.3-astra` and composite `gpt-6.3-astra-codex`; the latter also retains the Codex compatibility base. Other 6.3 series and bare `gpt-6.3` do not qualify. |
| All other GPT or Codex identities | Shared `gpt` execution guidance; Codex models also use the native tool-compatibility base where a model base applies. |
| Claude, any generation (including Opus, Fable and Mythos) | One `claude` additive across roles and categories. |
| Grok or DeepSeek | `grok` or `deepseek` additive across roles and categories. Grok prompt recognition leaves its reasoning family unknown. |
| Gemini | `gemini` where a model base applies; major 4 and later also receive `gemini-4`. `gemini-4.x-pro` qualifies; bare `4.x` does not identify Gemini. |
| GLM | `glm` where a model base applies. |
| Kimi | K3.1 and later (including `k3p1`, K3.2 and K4) use `kimi-k3-1`; older and unversioned identities use `kimi`. `kimi-k27` denotes K2.7. |
| SWE | `swe-2` for major 2 and later; neither `swe-1` nor `swe-latest` qualifies. |

Numeric thresholds apply to the recognized model's own version. Planner and category composition, source attribution and generated assets are described in [maintenance](maintenance.md#generated-role-assets).

## Generic model parameters

All providers use the same native capabilities, `modelParameters`, role primary/fallback/level settings and explicit invocation controls. Omitted effort remains native-owned; DSMM introduces no brand default or advertised-effort fallback. `deepseekV4ProCalibration`, `deepseekV4ProDefaultReasoningEffort`, `deepseekFlashCalibration`, `deepseekFlashDefaultReasoningEffort` and the retired MaxReasoningPresets fields reject configuration input with `deprecated-field`. Operators edit invalid configuration explicitly; historical child evidence is not rewritten.

## Non-role native subagent model routing

DSMM provides an optional, non-role subagent model selection system built directly on DSH's native `subagent` model-selection feature (`modelSelectionSettings` and session `subagent/model-selection-policy`) rather than DSMM-injected role tools. It is controlled by deployment settings `subagents.nativeModelRouting.enabled`, `subagents.nativeModelRouting.orchestratorEnabled` and `subagents.nativeModelRouting.encourageSubagent` (all default `false`) and configured through independent profiles under **Settings → Subagent Routing** (`<resolvedDshHome>/plugins/dsmm/subagent-routing-profiles/`).

- **Profile document:** A profile holds 1–32 categories. Each category has a required `description`, an optional `label`, an ordered `chain` of up to 32 routes, optional `low` / `medium` / `high` difficulty overrides, and an optional `starred` flag that marks the category as a priority delegation candidate in the prompt guidance (rendered with ★). A profile may also set `encourageSubagent` to override the global encouragement default for its own guidance.
- **Route entries and aliases:** A route entry is either a direct `{provider, model, reasoningEffort?}` route or an alias reference `{alias, reasoningEffort?}`; both forms mix freely in one chain. An alias may not be combined with `provider`/`model`, and an alias resolves to a direct route, so aliases cannot nest. A profile defines at most 32 `aliases`, each mapping an alias ID to one direct route; alias IDs use `/^[a-z0-9][a-z0-9_-]{0,31}$/`. An alias reference resolves to its target before session filtering, and its own `reasoningEffort` overrides the alias default, which is kept when the reference omits it.
- **Difficulty overrides:** A `low`, `medium` or `high` override is a complete direct route, an alias route, or an effort-only `{reasoningEffort}` entry. Effort-only overrides adjust the effort on top of the selected permitted chain route.
- **Runtime gating and filtering:** DSMM injects the `dsmm:subagent-model-routing` prompt section only when routing is enabled for the session, a routing profile is captured for the session, the session exposes a native `subagent` tool accepting `provider`, `model`, and `reasoning_effort`, and the session's captured DSH `allowedModels` policy is active (using DSH's first-policy-wins projection/event semantics). Resolved category chains and overrides are filtered against `allowedModels` without mutating the Host allowlist; effort-only difficulty overrides apply only when the category has an allowed base route, and guidance warns against bare `reasoning_effort` outside `allowedModels` while instructing omission of all three fields to use DSH's native default.
- **Session scope and lifetime:** The deployment switches are defaults, not a session lock. The Conversation header menu carries an independent routing group: the session switch (on, off, or restore the global default, so a session can enable guidance while the global default is off) and the session profile scope — `inherit` (the current global future default), `none` (no profile), or `selected` (one saved profile). The choice is appended to the session log as the `plugin:dsmm/subagent-routing` plugin record, version 1 with `enabled`, `profileScope` and `profileId`. A cold restoration re-reads that record and hydrates the selected profile from its latest saved content; a session without its own record inherits its parent's or owner's captured scope, and a root falls back to the global default. Changing the record requires an idle session under the operator's current authority; the client menu additionally requires an exact live ordinary root owned by the local writable operator and reports a busy or not-owned session with that reason. `dsmmSubagentRouting/describeSession` and `updateSession` use a strict codec and revision CAS, so a stale revision is refused rather than overwritten.
- **Prompt lifetime:** Before the session's first `system/message` the prompt section carries the current guidance, so an early change is simply reflected there. After that message exists the `<dsmm-subagent-model-routing>` block in the system prompt is frozen. A later switch, scope or profile change is delivered on the next `agent/pre-step` as a `<system-reminder>` in that step's user message: the complete replacement guidance, or an explicit disable notice when guidance no longer applies. Unchanged guidance is not repeated, and DSMM never rewrites an existing system prompt.
- **Orchestrator and DSMM role interaction:** When routing is enabled for the session (the session override or the deployment default) and `subagents.nativeModelRouting.orchestratorEnabled` is `true`, an admitted `dsmm-orchestrator` root with an active native model-selectable `subagent` tool backed by a local continuable provider receives the routing guidance and is permitted to dispatch native `subagent` calls alongside DSMM role tools. Ordinary inherited children created by Orchestrator through native `subagent` inherit parent tool ceilings and have the `dsmm-orchestrator` persona stripped so they act as general subagents; external non-continuable backends remain denied. When DSMM role delegation tools also expose a `route` parameter (deployment `routeOverride`), the guidance notes that models may adjust DSMM role subagent models when permitted. Other DSMM roles do not receive native subagent routing guidance or native `subagent` dispatch access.

*Author's note: For an operator assigning child models; configure exact resources and verify the child's own request route rather than treating role names as model proof.*
