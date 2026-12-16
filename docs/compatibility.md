# DSMM compatibility and upgrade boundaries

The declared `engines.dsh` range is `>=0.3.0-rc.1`. Node.js must satisfy `^24.22.3 || >=26.13.1`. The development SDK and Host acceptance target are DSH `0.3.0-rc.2`; RC1 remains the minimum compatible Host and is checked once for compatibility when the target changes. The TUI target is `@deepseek-harness-tui/dsh-tui` `0.21.3`, whose DSH peer ranges include RC2. See the [TUI guide](tui.md) for terminal acceptance and the [version policy](roadmap.md#version-policy) for upgrades.

Install DSMM into a DSH profile. The CLI's profile resolver supplies DSH, Cordis, Schemastery and Pi SDK modules from the running DSH installation. The release tarball declares no host SDK dependencies or peers, so package managers neither install them for DSMM nor keep the previous version's SDKs to satisfy DSMM peer references. A linked development checkout retains its host peer declarations.

When upgrading from DSMM 0.3.30 or earlier, let the profile package manager update the lockfile, restart DSH once and reopen the original conversation. Subsequent replacements between Cores that support resident root handoff can continue the same open root conversation without a Host restart; changes to other startup-only Host services may still require one. An explicitly installed or independently required profile-local DSH package can still shadow the host; review its owner before removing it. Do not force-enable an incompatible provider or change the native HTTP selection to work around a version mismatch.

## Supported integration

DSH owns execution and storage through its native AgentRegistry, SubagentRuntime and JSONL or SQLite persistence service. Basic role delegation uses native activation results and cancellation. There is no DSMM Registry/Runtime owner to select, manual-runtime overlay to install or persistence companion to configure. Keep the native storage root, compression and unrelated Loader entries unchanged.

Native Web surfaces are Plugins bundle configuration, Settings Profiles, the compact Conversation menu and delegation call views. CLI/headless use native deployment and tools; headless doesn't select Agent presets. TUI and Desktop retain their own carriers and exposed UI capabilities; Web controls aren't necessarily exposed in TUI.

`preset-skills` is internal Agent-scoped installation, not a public Loader plugin. The optional `dsmm-lsp` Plugins entry defaults to disabled. On upgrade, enable it once to reuse a previously enabled bridge's connection settings. Only legacy compositions without the entry use `lsp.enabled` at startup. Native DSH LSP and independently configured MCP remain separate. See [LSP boundary](lsp.md).

### Conversation process summaries

DSH `0.2.1-rc.2` classifies message-level process summaries by tool name: only `subagent` and `subagent_*` enter its subagent category. DSMM delegation tools therefore appear under the generic tools summary even when their individual call cards display the native subagent icon. The separate turn-level delegation classifier has the same name restriction.

The public tool-view slot controls individual call cards, not these summary classifiers. This Host version exposes no dedicated classification contribution or process-group header extension; DSMM retains the native summary behavior. Correct subagent grouping requires a public tool-category contribution consumed by both classifiers, or native recognition of DSMM delegation tools. Recheck in-progress and completed summaries during an authorized DSH upgrade; card appearance alone is not evidence of correct grouping.

## Configuration and actions

Core configuration and native permissions work without a session or active Deepwork. Resolution is defaults → sparse Global → explicit native entry/profile → admitted immutable named overlay. Objects merge, arrays replace, and false/empty/same-default pins remain explicit. Unset only removes the edited layer.

Global and exact native-profile saves are independent. Native form identity/revision and base/user provenance are required; no fallback Global write or cross-layer transaction is implied. Named documents, future-default pointers and actual admission remain separate. Desired saves don't change mounted capability or a running Agent's policy. Without a session, actual admission is unknown.

Save and future-default selection remain available under their own authority. Native **Use profile model** and **Deepwork mode** have independent capabilities. Use profile model consumes the admitted configuration and respects newer native manual model/effort intent, including same-value reselection. With the default `rootModelPolicy: "native"`, root requests retain native assembled selection/defaults; refreshing an admission does not implicitly apply its profile primary or authorize a root fallback channel. Explicit deployment policy `configured` gives eligible roots an initial primary/fallback route until the user selects a model. It applies equally to Web and TUI roots in that deployment, not by detecting a client; named profiles cannot override the policy. See [model routing](model-routing.md), [Profiles](profiles.md) and [settings/status](settings-status.md).

Stores use separate CAS and atomic-write boundaries. Committed saves aren't rolled back in the response because observation/notification failed: report refresh-required or unsynchronized status. An unconfirmed native mutation requires authoritative reread before retry. Operator, connection and owner lifetime remain valid through precommit; client claims or loopback-looking URLs don't authorize writes.

## Execution and recovery

### DSH 0.3.0-rc.1

The Host fixes the model before each step. Configured fallback candidates can be selected during preflight; an in-step retry stays on the same route. Native subagent guidance follows the current allowed routes and the Host replaces or retires its prompt section as settings change.

Native tools are checked against their exact execution definitions. A PTC program’s `run_code` entry does not grant its inner tools to a child. DSMM only transfers capabilities it can verify against the parent’s scoped bindings. Use the native tool registry for read-only roles that need direct filesystem access; DSMM does not grant arbitrary program execution to those roles.

When a cold child’s previous model is unavailable, select a replacement through the native model picker. Saving the new selection does not run the child. Its next turn uses the new model subject to the current role and permission checks.

### PTC delegation

For a deployment that already uses PTC, replace the active `@deepseek-ai/dsh-tool-registry-ptc` entry in the parent’s scope with the following entry. Keep its existing configuration and PTC runtime, then restart the Host. Do not mount both registries in the same scope.

```yaml
- id: tool-registry-ptc
  name: '@dsmm/dsmm/ptc'
```

This optional entry mounts the native PTC registry and lets DSMM check the parent’s scoped bindings when a child inherits tools. The child still needs its own tool and role permission. With the stock PTC entry DSMM cannot verify arbitrary native bindings, so a delegated Coding agent can be denied `read` even when its parent can call `tools.read`. Ordinary native deployments need no change.

### Historical DSH 0.2.2 Host differences

DSMM 0.3.x ran identically on 0.2.1 and 0.2.2 Hosts except where 0.2.2 changed public contracts. DSMM 0.4.0 targets DSH 0.3.0 and no longer promises 0.2.x compatibility; the notes below record the 0.2.x behavior differences. Runtime capability detection (`agent.model.select` presence, provider-constructor shape) routes each surface; version strings are never consulted.

- **Model selection is fixed before step preparation.** A configured root can start on its profile primary. Applying another profile keeps the effective model, and a later native picker choice takes effect on the next step under either policy. A request that conflicts with its step's fixed provider/model/effort is rejected before dispatch, without scheduling another selection or dropping parameters. A picker change racing a running step can therefore produce a refusal; change models while idle for the next-turn boundary. Plugin metadata associates DSMM-written selections and child setup selections observed between native Session and Agent announcements with their exact events. These remain distinguishable on cold activation without treating setup as new manual intent. The records convey no authority, and same-value selections create no synthetic intent.
- **Cross-route model fallback is unavailable on 0.2.2** (blocked): the request-error contract only allows same-selection retries, so `rate-limit-fallback` route switching degrades to a bounded same-route retry with a one-time diagnostic, and unavailable-route switching refuses outright. 0.2.1 behavior is unchanged. The native `dsh-llm-retry` extension coexists with DSMM's retry ownership.
- **Idle session configuration switching uses current activity.** Completed or stopped roots can select a saved profile or the deployment baseline through native maintenance, including on Hosts without `subagents.list()`. Running resident descendants, observed pending work, queued input and conflicting maintenance still prevent switching. Provider registration alone does not disable the action. Existing children retain their captured configuration; the root's next request and new delegations use the selected configuration.
- **Native tree publication precedes child admission on newer Hosts.** Child requests and tools wait for verified native publication. New delegation requires its exact live creator. Existing members keep the durable creator distinct from the live root that owns admission lifetime. A supported cold member with a complete own restriction ceiling can resume while its creator is absent; native catalog/provider identity, current configuration and captured limits remain required. Legacy records without this evidence retain exact-live-creator recovery.
- **Pending selection is visible at admission.** A DSMM-configured route becomes the client-visible pending model selection as soon as admission completes, and cross-step route changes surface the Host's `[model changed: ...]` notice. This is native 0.2.2 behavior and is not suppressed.
- **fs overwrite observation is restored by the DSMM bundle patch.** 0.2.2 compositions disable `@deepseek-ai/dsh-fs-observation-policy` by default; DSMM's bundle patch re-enables it by id, restoring read-before-write and external-modification rejection (`FS_STALE_VERSION`). The user's profile layer still wins and can explicitly disable it.
- **Adapter capacity defaults changed.** 0.2.2 assumes 1M context / 128K output for models that declare no capacity. Routes served by small endpoints must declare real limits; DSMM's raw seam keeps its explicit-capacity validation.
- **Fake-IP web fetch loses answer-level enforcement.** 0.2.2's HTTP fetch provider neither resolves nor pins addresses (it dispatches through the process-wide proxy policy), so DSMM's Fake-IP adapter cannot validate DNS answers, NAT64-embedded destinations, or answer-level `denyCidrs`. With configured local denies, direct hostnames and native IPv6 literals fail closed where the resolved or translated destination cannot be checked; IPv4 and mapped IPv4 literals retain entry checks. Existing proxy restrictions remain enforced. DSMM never installs a global dispatcher — process transport policy stays Host-owned.
- **pi-ai image-offload bounds are supplied by DSMM** where 0.2.2 requires them (defaults mirroring upstream: `maxRequestImages` 50, `imageOffloadCountQuantum` min(10, max)). 0.2.1 profiles carry no such fields.

### Native history composition

DSMM runs against the unpatched native DSH packages: it installs no Host-side patches and injects no bootstrap flags. Historical support is limited to the existing native reader and validated continuation paths, with no blanket guarantee for historical package versions or additional behavior repair or migration. Native-readable records remain available through history surfaces. Supported persisted DSMM sessions resume with a fresh admission built from the current deployment; persisted mode choices remain user intent, while old delegation authority never survives.

Root and native continuable-child activations load current content without requiring an archived revision. An explicit root choice also governs cold children. An unavailable named document falls back to a usable default or the deployment baseline without rewriting the choice. Missing identity, conflicting selection metadata and unsafe paths still refuse activation. Parent ownership, catalog/own descriptor, provider, independent composition, readonly/filter/depth and cancellation boundaries are validated before publication. See [profile lifetime](profiles.md#storage-and-lifetime).

Saving a profile does not hot-switch resident Agents. When Core is replaced, a participating root retains its native history and receives a fresh admission for its next turn. Old tool calls and approvals do not transfer. Resident children are not adopted by the replacement Core; settled one-shot children stay non-resumable.

On DSH `0.3.0-rc.1` and `0.3.0-rc.2`, native image admission checks `agent.model.current()` after model selection. The historical `agent.options` limitation applied to `0.2.1-rc.2`. For a cold continuable child, `subagents.selectModelByUser` records the selection without running the child. A subsequent `subagents.prompt` uses the selected model. A text-only selection rejects the entire image-bearing message with `subagent/attachment-invalid` and reason `MODEL_DOES_NOT_SUPPORT_IMAGES`; the root equivalent is `session/attachment-invalid`. Remove the image before resending text or select a model that accepts images. Native attachment limits still apply.

Native continuation replays persisted persona and toolFilter. Current DSMM role tools do not store a persona override, so their role prompt is freshly installed. A historical format embedding a complete DSMM prompt into a native persona registration cannot be replaced through the available DSMM-owned registration interfaces. Such native content/filter restrictions remain effective; an independent historical preset that no longer resolves fails explicitly. A later Host public interface for replacing that owned persona/composition, with native restrictions preserved, is required before claiming that format fully refreshed. Labels or model-produced role text alone never supply missing native/host-owned role identity.

### Execution ownership

Role calls wait for native activation results by default; only `completed` is normal completion. Cancellation after publication uses activation disposal and cleanup. Enabled background execution selects `delivery: 'parent'` before start. The accepted child/message receipt and interrupt acknowledgment aren't completion. Running waiting tasks can't transfer to background.

Queue/Steer retains its native operator and attachment checks. On tree-capable Hosts, model messages preserve the sender and can reach members of the same tree, including supported cold members; interruption requires ancestor authority. Older Hosts retain adjacent-child controls. Listing and interrupt do not wake cold members. A continuation receipt confirms acceptance, not model execution. Missing native capability disables the operation; unknown sends aren't automatically resent. See [Agent presets](agent-presets.md).

Resuming a persisted DSMM session builds a fresh admission and validates its mounted composition. Native membership and current policy provide authority; own PluginRecords supply only profile selection and restrictive ceilings. The current profile cannot expand a member's captured readonly, tool, delegation-target or DSMM depth limits, including through newly delegated descendants. Generic native members retain their native model and null role/level. Without creator residency, a complete own ceiling and verified current native root are required. Readable history remains available; no persona substitution, session reset or automatic import is performed. Native factory load/repair can precede the created guard, so a refusal doesn't promise the log was never opened. Clear/compact can retain policy only with the exact live object and admission, not inferred lineage.

Standard supported model calls use native prepared calls. Raw/custom and Pi-AI stop-only calls use the minimal public completions seam for self-contained literal or explicit model-mapping configurations. Catalog-backed raw combinations that can't be reliably reproduced are rejected for both native and DSMM parameter sources, without disabling standard Coding. Native effort encoding/capability metadata isn't rewritten. See [model routing](model-routing.md).

## Retired compatibility surfaces

No old SDK branch, legacy-read host, cold-profile migration, session repair or custom-owner selector is a 0.3.17 activation path. Old libraries, captures and unmarked history aren't copied, rewritten, repaired or adopted by same-name fallback. Retired brand calibration/default-effort and MaxReasoningPresets fields reject with `deprecated-field`; edit configuration deliberately using generic routes and parameters.

Published **0.3.0 retains its rc.1 identity**, immutable tag, package, assets and version-bound receipt grammar. Historical release controls interpret those records under their original identity, not as a runtime compatibility branch.

## Installation boundaries

Evaluate an authorized built artifact in an isolated home/profile as in the [README](../README.md#安装与升级). Real Desktop/TUI/CLI plugin installation needs exact authorization and a DSH Host in the declared `engines.dsh` range above; it doesn't authorize upgrading the Host, touching credentials/history or copying a Desktop profile into another carrier.

Desktop plugin installation follows publication and uses the Desktop-owned carrier within that Host range; it doesn't authorize a Host upgrade. [Release controls](releasing.md) define publication and delivery. [Fake-IP fetch](web-fetch-fakeip.md) owns network details and limits; shell rejection remains unresolved. [Native permissions](native-permissions.md) defines approval scope.
