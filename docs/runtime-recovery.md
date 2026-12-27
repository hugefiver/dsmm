# Runtime recovery and route strategies

DSMM recovery runs inside the native DSH request loop. See [Host compatibility](compatibility.md) for supported versions and same-step route-switch limitations.

## Independent role strategies

Each role may use `startup-lock` (default) or explicit `rate-limit-fallback`. `runtimePolicy` supplies inherited defaults; role `strategy` / `rateLimit` overrides only explicit fields. Profiles contain no native accounts or credentials.

Child preparation and eligible configured-root preparation admit the primary or first resolvable configured candidate in order without a sacrificial completion. A catalog isn't an authentication/network-health check. DSH 0.3.0-rc.1 fixes the route before each step. Both `startup-lock` and `rate-limit-fallback` can retry on that same route within the configured limits. Candidate selection happens before the step, not during a retry. Success resets consecutive counts, duplicate failure delivery doesn't count twice, and exhausted chains don't wrap.

With the default deployment policy `rootModelPolicy: "native"`, root model and effort remain native-owned even without an explicit selection event. Role/global primaries and fallback chains do not implicitly replace that route. Under explicit `configured` policy, eligible admitted roots use role primary/fallback routing and the same bounded recovery rules. This does not depend on a TUI management service being present. **Use profile model** remains an explicit native selection action, not a retry or overlay Apply. A role child's own native selection is resolved before configured-primary preflight when it resumes; its historical descriptor default does not replace that selection.

| Policy field | Default | Strict integer bound |
| --- | --- | --- |
| `maxRetries` | 3 | 0 to 10 |
| `initialDelayMs` | 500 | 0 to 30000 |
| `maxDelayMs` | 10000 | 0 to 30000 |
| `maxTotalDelayMs` | 30000 | 0 to 120000 |
| `switchAfterRateLimits` | 3 | 1 to 10 |
| `maxSwitches` | 2 | 0 to 10 |

`maxRetries` limits retries after the first request. The configuration still accepts `switchAfterRateLimits` and `maxSwitches`, but neither enables a same-step switch on RC1. Out-of-range values are rejected.

`roleRouting.<role>.fallbackRoutes` owns its full route/parameter sets. Explicit `[]` suppresses inherited alternatives; omission inherits `runtimeRecovery.fallbackRoutes`. A fallback doesn't inherit primary-only parameters. Omitted effort clears stale explicit effort.

`runtimePolicy` and role-level `strategy` / `rateLimit` control DSMM request recovery. `runtimeRecovery.enabled` gates idle continuation, not role rate-limit retries. The retained `runtimeRecovery.retryOnStatusCodes` and `retryOnCodes` lists do not drive this request-error handler: adding a server status or failure code there does not enable retries for it. Other failures are passed to the native recovery chain, whose effective provider `retryPolicy` determines eligibility and bounds; forwarding alone does not establish that a retry will occur.

## Positive no-output proof and native execution

Every automatic retry or switch needs positive no-output evidence from `agent/assistant-stream` correlated with `agent/request-finish` on DSH 0.4 or `agent/request-error` on DSH 0.3. The finish event must match the attempt ID, provider, model and effort. Missing, stale, ambiguous or mismatched Agent, admission, request, turn/step or generation evidence refuses replay. Partial text, reasoning or tool-call fragments forbid automatic replay, including same-route retries. Already executed tools aren't rerun.

Only public registration-directory proof of provider absence or adapter-proven `UNKNOWN_MODEL` may advance startup candidates without accepted output. A generic `NO_ADAPTER` from middleware or an unready registered adapter isn't absence proof. Authorization, payment/quota, context, cancellation and ambiguous transport/server failures don't authorize hopping; error wording isn't proof.

Fallback decisions stay in the native request loop. DSMM doesn't create another request scheduler, invoke providers independently, synthesize retry prompts or restart turns. Native adapter retry and DSMM candidate policy must remain bounded together. Where native evidence can't establish a reliable no-output boundary, report automatic fallback unavailable and require explicit retry rather than guessing.

An abortable middleware delay can honor valid `providerRetryAfterMs` only within per-delay and total budgets. Cancellation, owner/provider retirement, closed turn/step boundaries or superseded intent invalidate pending work before another dispatch. Duplicate errors can't reserve a second fallback.

A new native model-selection event supersedes a pending retry on the old selection, including for roots with a configured startup route. The next step uses the new choice; a step already in flight keeps its captured model. Child initial routes remain defaults. Existing Agents consume admitted policy, not later saved desired configuration. The same request decision captures admission, role, mode revision and policy before recovery preparation, and remains checked through provider awaits and retries. See [model routing](model-routing.md).

## Live continuation and activation

Idle continuation is separately opt-in under `runtimeRecovery.idleContinuation`; it doesn't follow from a fallback chain. It requires an eligible active live Agent and unfinished durable goal/todo evidence, with a finite per-Agent/turn cap. Steering failure consumes an attempt and doesn't reject turn shutdown. It grants no extra tool or role authority.

Role delegation uses official activation. Waiting uses `delivery:'caller'`; only native `completed` is normal completion. Failure, partial output and cancellation remain visible. After publication, cancellation uses the receipt's `dispose()` and awaits cleanup. Background must be selected before start with `delivery:'parent'`; an accepted child/message receipt isn't completion. Running waiting calls can't be transferred to background.

Native controls retain their operator and attachment checks. Tree-capable Hosts support same-tree messages from the actual sender and ancestor-only interruption; older Hosts retain adjacent-child authority. Supported cold members require verified native identity, current policy and an own restrictive ceiling when their creator is absent. Inbox acceptance and interrupt acknowledgment aren't completion. Unknown sends aren't automatically retried. Inspection alone grants no control.

## Cold resume and lifetime

Native history loading, reading, promotion, explicit/declarative restoration and durable restoration after provider unregistration follow DSH's own rules. DSMM doesn't add a global restoration gate or require an execution-admission SDK, owner slot or participant protocol. DSMM read-only history queries don't themselves call resume.

DSMM uses public serial `agent/created` callbacks for fresh admission. A role's first creation requires its exact pending parent/provider/invocation, standing composition, scope, tool filter and depth ceiling. Role binding precedes Agent-scoped installation; publication rechecks current owner, exact parent, cancellation and composition after installation. Fresh ordinary children of a non-controlled admitted parent inherit its captured configuration and tool ceiling without acquiring a role invocation.

Native root resume and supported continuable children obtain fresh admission during awaited `agent/created`. [Profile choices](profiles.md#storage-and-lifetime) resolve separately from historical revisions. Children follow a manual root choice on cold continuation. The native catalog, continuable descriptor, provider and original creator identity must agree. A complete persisted restriction ceiling permits a verified live root to own continuation after the creator exits; older records require the exact live creator. Old retry, approval and pending-call state isn't restored; settled one-shot children remain non-resumable.

Restricted-role continuation recomputes current readonly, delegation and depth ceilings, intersecting the parent's actual capabilities and native filters/sandbox. The child's admitted maximum depth is the narrower of current configuration and its resident parent's admitted ceiling; subsequent delegation consumes that same bound. A disabled role or module refuses role activation rather than becoming an unrestricted native child. Failed/cancelled installation rolls back through the native factory; old objects remain revoked even after the same ID is activated again. Root and child image preflight and old native persona limitations are documented in [compatibility](compatibility.md#native-history-composition).

Official Registry, Runtime and JSONL plugins own lifecycle and storage. DSMM callbacks retain exact Agent and current owner checks; Agent-scoped guards remain fail-closed after that owner retires. Ordinary unadmitted native tool calls retain native approval/sandbox and applicable permission rules without acquiring DSMM role or configuration-write rights. Retired DSMM objects cannot use that native path. Restoration grants role capability only through the fresh validated admission above, never through serialized grants. No descriptor authorization ledger, cold migration, automatic history rewrite or cross-process automatic retry is provided.

Diagnostics omit request/provider bodies, credentials and goal/todo text.

## Known Host limitation: Windows sandbox and Git Schannel

On DSH `0.3.0-rc.1`, Windows `workspace-write` with the `windows-acl` backend can fail HTTPS operations with `schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS (0x8009030e)`. The failure occurs with public repositories and isolated Git configuration, without account authentication.

| Operation | Ordinary process | Native PowerShell tool | DSMM-managed PowerShell tool |
| --- | --- | --- | --- |
| Windows curl with Schannel | HTTP 200 | Exit 35 | Exit 35 |
| Git `ls-remote` with Schannel | Exit 0 | Exit 128 | Exit 128 |
| Node HTTPS with OpenSSL and certificate verification | HTTP 200 | HTTP 200 | HTTP 200 |
| Write inside the test workspace | Allowed | Allowed | Allowed |
| Write to a sibling outside the workspace | Allowed | Denied | Denied |

On DSH `0.4.0-rc.1`, Git `ls-remote` with Schannel and TLS verification enabled succeeds outside the sandbox and fails with `SEC_E_NO_CREDENTIALS` in both PowerShell paths. Both allow workspace writes and deny writes to a sibling directory.

Both sandbox paths reported partial enforcement. The matching failures isolate the issue to the sandbox and Schannel interaction. They do not identify a missing certificate, a specific token restriction or a DSMM policy decision.

An explicit per-command workaround, where the installed Git supports OpenSSL and its certificate trust configuration is suitable, is:

```powershell
git -c http.sslBackend=openssl ls-remote https://github.com/git/git.git HEAD
```

This changes the TLS trust backend, not the sandbox policy, and keeps certificate verification enabled. DSMM must not inject it silently, change global Git configuration, disable TLS verification or switch to full access to hide the failure.

The OpenSSL result in the table covers Node HTTPS. Git's OpenSSL backend needs its own trust configuration and was not verified on `0.3.0-rc.1`. Recheck Schannel and the write boundary together when changing Hosts.

### PowerShell in a Fake-IP environment

An isolated PowerShell 7 comparison on DSH `0.2.1-rc.2` confirmed HTTPS access to `https://example.com/` through a Mihomo route with a DNS answer in `198.18.0.0/16`. Node HTTPS/OpenSSL succeeded with certificate verification in the ordinary process, native `windows-acl` `workspace-write` executor and DSMM-managed pwsh tool. Windows curl/Schannel succeeded outside the sandbox but returned exit code 35 and `SEC_E_NO_CREDENTIALS` in both sandbox paths. These results establish connectivity for that Fake-IP route, not a general guarantee for every destination or proxy setup; they do not identify Fake-IP as the cause of the Schannel failure.

The comparison had no `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` or `NO_PROXY` environment variables. Propagation of explicitly configured proxies remains unverified. The DSMM tool result preserves the native command's exit code; an outer `isError: false` alone does not mean the command succeeded. The opt-in [Fake-IP web provider](web-fetch-fakeip.md) affects `ctx.web`, not shell routing or TLS. No bash, WSL or Git Bash network verification is claimed.
