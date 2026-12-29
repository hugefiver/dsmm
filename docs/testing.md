# DSMM testing

DSMM keeps fast default verification separate from module and integration
coverage. All entry points use Node's built-in test runner with file concurrency
fixed at one. They do not infer affected tests from Git state, cache results, or
change individual test timeouts.

## Entry points

```powershell
# Build and run the small default smoke selection.
pnpm test

# Show available module and integration names without running tests.
pnpm run test:list

# Run one or more affected quick modules after building current sources as needed.
pnpm run test:module -- permissions config-profiles

# Run one or more explicit integration groups.
pnpm run test:integration -- native-runtime

# Run every TypeScript test wrapper only for dedicated diagnosis.
pnpm run test:diagnostic:all
```

`test:run` is the smoke-only test command used after build by CI and release. It
contains representative permission, configuration/profile, recovery, routing,
frontend/package and workflow-resource checks, but it does not invoke every module.
CI and release retain source typecheck, build, frontend resource verification,
generated-role verification and package creation as separate gates.

The full diagnostic command preserves the former all-wrapper surface. It is not a
commit, release, CI or final-acceptance default. Do not use it as a substitute for
choosing the interfaces affected by a change.

## Quick modules

| Module | Primary coverage |
| --- | --- |
| `permissions` | Permission rules and settings, approval and command guards, managed/native permission consumers, shell and fetch policy. |
| `config-profiles` | Deployment configuration, named profiles, profile stores/RPC, Settings data, presets and module state. |
| `native-runtime` | Native lifecycle, persistence, recovery, session ownership, runtime contracts and LSP boundary. |
| `routing-model` | Model family/selection, route codecs and authority, role catalog/invocation, root eligibility and child control. |
| `frontend-package` | Client controllers and views, browser-independent UI behavior, package exports/assets and generated delivery resources. |
| `workflow-resources` | Prompts, skills and plan/workflow validation. |

Quick modules intentionally exclude every file assigned to an integration group.
Some quick files belong to more than one module where they exercise a real shared
boundary. Selecting several modules deduplicates those files and still runs them
serially.

## Integration groups

| Group | Primary coverage and prerequisites |
| --- | --- |
| `native-runtime` | Multi-step Host/runtime, resume, module admission, real shell safety and native SDK/CLI wrappers. Some cases require `DSMM_TEST_DSH_ENTRY` or `DSMM_COLD_PROFILE_SDK_ANCHOR`. |
| `host-boundaries` | Isolated installed-Host CLI routing, cold resume, native/DSMM LLM owners, default effort, tools, child admission and retry boundaries, plus the resolver-free Fake-IP adapter guard. Requires `DSMM_TEST_DSH_ENTRY`; uses a loopback model service and no real API credentials. |
| `adaptation-remaining` | Targeted feature compatibility against the selected Host. Requires `DSMM_TEST_DSH_ENTRY`. Native patch tests run the built package through an isolated CLI, native tool-fs and filesystem sandbox, covering explicit configuration, observation, multi-path effects and permission/cancellation boundaries. Live-delegation tests load the built package in the selected Host and exercise its actual Gateway/Connection stream while loopback child HTTP is held, including observer disposal and repeated provider call IDs; this is not browser DOM acceptance. Dynamic-header tests resolve the selected SDK and run built DSMM owners/adapters through a real Cordis Loader/Pi-AI adapter with loopback HTTP and configuration/retirement checks; their dedicated resolver does not redirect `lib` back to source. Unsupported native capabilities explicitly skip; on 0.2.x targets the filesystem tool set is unchanged. |
| `native-teams` | Real native tree messages, ancestor interruption, creator-absent role/generic continuation and Agent Teams task permissions. Set `DSMM_TEST_DSH_ENTRY` to a Host exposing the relevant native capabilities; these files use the Host-source resolver. |
| `profile-switching` | Completed and stopped roots switch profiles on the tree-capable Host; subsequent requests use the new configuration while native model choices remain intact. Requires `DSMM_TEST_DSH_ENTRY` and uses the Host-source resolver. |
| `frontend` | Real browser deployment/profile/editable-choice flows and native role/native delegation cards, including the actual Gateway-to-DOM observation path. Browser cases require both `DSMM_TEST_DSH_ENTRY` and `DSMM_TEST_PLAYWRIGHT_ENTRY`; `DSMM_TEST_BROWSER_EXECUTABLE` selects an existing browser. |
| `delivery` | Actual package/frontend materialization and full native/ordinary module delivery. Native cases require an explicit DSH anchor. |

## Desktop/Web runtime checks

Build DSMM and exercise affected behavior only on the [target DSH runtime](roadmap.md#version-policy). When adapting to a new target, use the same build for one compatibility regression on the last runtime accepted in the previous adaptation. For each run, point `DSMM_TEST_DSH_ENTRY` at the corresponding installation, confirm the running Host version and report it with the result. If a required runtime is unavailable or a required case skips, report that check as pending.

On Hosts with additional workspace directories, [native patch coverage](../test/native-apply-patch.test.mjs) exercises a second directory through the Session environment. Check the admitted patch, adjacent-directory refusal, removal before the next turn, read-only and explicit deny separately from shell confinement.

For a pnpm installation, set `DSMM_TEST_DSH_ENTRY` to the linked CLI entry (`node_modules/@deepseek-ai/dsh/lib/bin.js`) before resolving symlinks. Run `pnpm run test:integration -- delivery` through the suite runner so its workers and isolated CLI processes can use the same installation's hoisted SDK and native bindings. The shared store path alone does not identify that installation.

For the focused Host boundary suite, set `DSMM_TEST_DSH_ENTRY` to that installation's package entry and run `pnpm run test:integration -- host-boundaries`. Fixed-selection-only child and fault-injection cases explicitly skip
when `agent.model.select` is unavailable. The resolver-free Fake-IP case skips on
a resolver-capable Host; the existing address-policy/transport tests cover that
implementation.

To test an installed tarball, use a disposable DSH home whose profile contains the base, headless and DSMM bundles. Install the tarball into that profile with normal peer resolution, separately from the Host installation. With `DSMM_TEST_DSH_ENTRY` set to the Host CLI entry, run `node test/installed-profile-web-probe.mjs <isolated-home> <profile-name>`. This checks native `http` through `web_fetch`, the selected Fake-IP provider's loopback refusal, and the modules resolved by the installed plugin. It uses a local model fixture and fetches public npm metadata without credentials.

Missing anchors produce explicit skips. A skipped integration case is unavailable
coverage, not a pass, and must be reported as such. The wrapper files remain the
entry points for their `.mjs` fixtures so the underlying Host, CLI, approval and
browser scenarios are not orphaned.

## TUI and Host tracking

The `baseline` pair in `scripts/track-upstream.mjs` defines terminal acceptance. For an installed package, open the [DSMM source at the matching release tag](https://github.com/hugefiver/dsmm/tags) (`v<package-version>`) and inspect that script. To find a candidate for a future TUI update, `pnpm run track:upstream` reads the npm `latest` tags for `@deepseek-harness-tui/dsh-tui` and `@deepseek-ai/dsh`. It checks Host candidates in this order: latest DSH, project SDK version, then the TUI baseline Host. It selects the first version that satisfies every DSH peer range declared by the latest TUI. If the latest TUI declares no DSH peers or no candidate satisfies all of them, the command reports no compatible Host and fails. This network check is separate from offline builds and checks.

The [upstream workflow](../.github/workflows/upstream.yml) runs weekly or on manual dispatch. It installs the selected pair outside the checkout, sets `DSMM_TEST_TUI_PACKAGE_ROOT` to the TUI package directory and `DSMM_TEST_DSH_ENTRY` to the Host CLI entry, and tests the published contracts, settings registration, managed commands and native session switching. It does not update dependency pins or publish packages.

Before promoting a candidate, run `dsh-tui --backend dsh` in an isolated Home and profile containing the TUI and built DSMM bundles. Check the running TUI and Core versions. Use a loopback model and verify that `/dsmm status` returns local status, `/dsmm deepwork` changes the mode after confirmation and `/dsmm profiles` opens the profile selector. Check the DSMM section in `/settings`. Plugin diagnostics alone do not establish command admission. Update the TUI baseline in the tracking script only after the exact pair passes. A TUI baseline update alone doesn't change the project SDK pins or the Desktop/Web target.

## Native composer and Profile acceptance

Use an isolated Host home and browser context, a disposable workspace, a local image-capable model endpoint and a named Profile with an observable setting distinct from the default. The [first-request test](../test/session-profile-runtime.test.ts) covers the submitted payload; the browser check also needs the native editor, workspace navigation and upload controls.

1. In a blank session, note its ID, enter unsent text, choose a file from the `@` menu and attach a PNG. Check that the reference is a chip, not typed path text.
2. Apply the Profile with **Keep model**. Verify the same blank ID, text, reference chip and attachment preview. No generation should have started.
3. Repeat with another blank. Switch away and return using **New Session** in the same workspace. Confirm that the Host reuses the blank and keeps its contents. A different target must not receive the draft.
4. Leave the blank again. Archive the active disposable conversation to reach a view without a session. Choose the same workspace and named Profile from the header, then repeat separately from Settings. Each path should open the original blank with the draft intact.
5. Send once. Inspect the first generation request for the chosen Profile's setting, unchanged model, original text, resolved file reference and image content.

## Selecting affected coverage

Run the module containing the changed implementation and every module whose public
or ownership boundary is affected. For example:

- permission-backed configuration changes require `permissions` and
  `config-profiles`;
- role route or model admission changes require `routing-model` and
  `native-runtime`, plus the `native-runtime` integration group when Host ownership
  or persisted sessions are involved;
- deployment UI changes require `frontend-package` and `config-profiles`, plus the
  `frontend` integration group when browser behavior changes;
- shipped resources or package entry changes require `frontend-package` and the
  `delivery` integration group.

Use the narrowest relevant typecheck/build/resource/package checks in addition to
those suites. Final acceptance follows the same affected-surface rule and does not
run the full diagnostic by default. Do not delete valid safety or protocol
regressions, weaken assertions, increase timeouts, or enable file concurrency as a
performance shortcut.
