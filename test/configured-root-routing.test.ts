import assert from "node:assert/strict";
import { test } from "node:test";
import { LlmError, ReasoningEffortId } from "@deepseek-ai/dsh-llm";
import type { FixtureSelection as ModelSelectionRef } from "./native-routing-fixture.ts";
import type { DshAgent, DshContext } from "../lib/dsh-types.js";
import type { DsmmProfileRuntime } from "../lib/profile-runtime.js";
import { liveRolePolicyIdentity, roleRouteLock, roleRouteRuntimeState } from "../lib/role-routing.js";
import { headerRoutes, nativeRoutingFixture as createNativeRoutingFixture, RoutingFixtureAdapter, runFixtureTurn } from "./native-routing-fixture.ts";

function nativeRoutingFixture(config: Parameters<typeof createNativeRoutingFixture>[0], options?: Parameters<typeof createNativeRoutingFixture>[1]) {
  return createNativeRoutingFixture({ permissionControl: { enabled: false }, ...config }, options);
}

const primary = { provider: "fixture", model: "configured-primary", reasoningEffort: "max" };
const backup = { provider: "fixture", model: "configured-backup", reasoningEffort: "low" };
const native = { provider: "fixture", model: "native-picked", reasoningEffort: "low" };
const bounds = { maxRetries: 1, maxSwitches: 1, switchAfterRateLimits: 1, initialDelayMs: 0, maxDelayMs: 0, maxTotalDelayMs: 0 };
const selection = (route = native): ModelSelectionRef => ({ current: { ...route, reasoningEffort: ReasoningEffortId(route.reasoningEffort) }, assembled: undefined });
const routes = (adapter: RoutingFixtureAdapter) => adapter.calls.map(({ provider, model, reasoningEffort }) => ({ provider, model, reasoningEffort }));

test("configured roots use their initial route until a native effort or model selection takes over", async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary } } }, { dsmmLlm: true });
  try {
    const picked = selection();
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, picked);
    const options = { ...agent.options };
    await runFixtureTurn(agent);
    const effort = { ...primary, reasoningEffort: "low" };
    agent.model.select(selection(effort).current!);
    await runFixtureTurn(agent);
    agent.model.select(picked.current!);
    const profiles = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
    const pending = await profiles.getSession(agent as unknown as DshAgent);
    assert.deepEqual(pending.profileModel, primary);
    assert.deepEqual(pending.rolePolicy?.route, native);
    await runFixtureTurn(agent); await runFixtureTurn(agent);
    assert.deepEqual(routes(fixture.adapter), [primary, effort, native, native]);
    assert.deepEqual(headerRoutes(agent), [primary, effort, native]);
    assert.deepEqual(agent.options, options);
    assert.deepEqual(agent.session.snapshotEvents().filter(event => event.type === "model/selection").map(event => event.data), [primary, effort, native]);
  } finally { await fixture.dispose(); }
});

for (const baseline of ["unknown-model", "missing-fields"] as const) test(`configured primary reaches actual provider stream with ${baseline} native baseline through setup/system prompt and cold history`, async () => {
  const adapter = new RoutingFixtureAdapter();
  adapter.unavailableModels.add("unknown-baseline");
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary } } }, { dsmmLlm: true, adapter });
  try {
    let setups = 0, assemblies = 0;
    const agentOptions = baseline === "missing-fields" ? {} : { provider: "fixture", model: "unknown-baseline" };
    const extra = { agentOptions, setup(scope: import("@deepseek-ai/cordis").Context) {
      setups++;
      scope.on("system-prompt/assemble", async (_prompt, _context, next) => { assemblies++; return next(); });
    } };
    const first = await fixture.create({ agentPreset: "dsmm-orchestrator" }, undefined, extra);
    await runFixtureTurn(first);
    const history = JSON.parse(JSON.stringify(first.session.snapshotEvents()));
    await fixture.disposeAgent(first);
    const resumed = await fixture.create({ agentPreset: "dsmm-orchestrator" }, undefined, { ...extra, seed: history });
    await runFixtureTurn(resumed);
    assert.equal(setups, 2); assert.ok(assemblies >= 2);
    assert.deepEqual(routes(adapter), [primary, primary]);
    assert.deepEqual(headerRoutes(resumed).at(-1), primary);
    assert.ok(resumed.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "completed"));
  } finally { await fixture.dispose(); }
});

test("configured root inherits the assembled baseline when primary is sparse", async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true }, { dsmmLlm: true });
  try {
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
    await runFixtureTurn(agent);
    assert.deepEqual(routes(fixture.adapter), [native]);
  } finally { await fixture.dispose(); }
});

test("ordinary mode-off and mode-on stay native; standing preset keeps its admitted role", async () => {
  for (const scenario of ["mode-off", "mode-on", "standing"] as const) {
    const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: scenario === "mode-on",
      roleRouting: { "dsmm-orchestrator": { primary } } }, { dsmmLlm: true });
    try {
      const agent = await fixture.create({ agentPreset: scenario === "standing" ? "dsmm-orchestrator" : "standard" }, selection());
      await runFixtureTurn(agent);
      assert.deepEqual(routes(fixture.adapter), [scenario === "standing" ? primary : native], scenario);
    } finally { await fixture.dispose(); }
  }
});

test("configured initial admission skips only missing provider/UNKNOWN_MODEL and respects explicit empty fallback", async () => {
  for (const unavailable of ["provider", "model", "empty"] as const) {
    const adapter = new RoutingFixtureAdapter(); adapter.unavailableModels.add(primary.model);
    const configured = unavailable === "provider" ? { ...primary, provider: "absent-primary-provider" } : primary;
    const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
      runtimeRecovery: { fallbackRoutes: [backup] }, roleRouting: { "dsmm-orchestrator": { primary: configured,
        ...(unavailable === "empty" ? { fallbackRoutes: [] } : {}) } } }, { dsmmLlm: true, adapter });
    try {
      const creation = fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
      if (unavailable === "empty") await assert.rejects(creation, { name: "LlmError", code: "UNKNOWN_MODEL" });
      else await runFixtureTurn(await creation);
      assert.deepEqual(routes(adapter), unavailable === "empty" ? [] : [backup]);
    } finally { await fixture.dispose(); }
  }
});

test("a new native selection supersedes a configured no-output 429 fallback", async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback", rateLimit: bounds } } }, { dsmmLlm: true });
  try {
    const picked = selection(), agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, picked);
    fixture.adapter.rateLimitModels.add(primary.model);
    fixture.ctx.on("agent/assistant-stream", ({ agent: subject, frame }) => {
      if (subject === agent && frame.type === "end" && fixture.adapter.calls.length === 1) agent.session.append("model/selection", picked.current!);
    });
    await runFixtureTurn(agent); await runFixtureTurn(agent);
    assert.deepEqual(routes(fixture.adapter), [primary, native]);
    assert.deepEqual(headerRoutes(agent), [primary, native]);
    const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
    const admitted = runtime.admission(agent as unknown as DshAgent);
    const state = roleRouteRuntimeState(agent as unknown as DshAgent, admitted.settings, "dsmm-orchestrator", admitted);
    assert.equal(state.strategy, "startup-lock"); assert.equal(state.switches, 0); assert.deepEqual(state.route, native);
  } finally { await fixture.dispose(); }
});

test("configured recovery retains the full fixed candidate even when a fallback shares its provider/model/effort", async () => {
  const same = { provider: "fixture", model: "same-triple", reasoningEffort: "high" };
  const first = { ...same, temperature: 0.2, maxTokens: 20, stop: ["PRIMARY"] };
  const second = { ...same, temperature: 0.8 };
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary: first, fallbackRoutes: [second], strategy: "rate-limit-fallback", rateLimit: bounds } } }, { dsmmLlm: true });
  try {
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection(same), { setup(scope) {
      scope.on("agent/request", async (_frame, next) => {
        const config = await next();
        return fixture.adapter.calls.length >= 2 ? { ...config, maxTokens: 20, stop: ["PRIMARY"] } : config;
      });
    } });
    fixture.adapter.beforeStream = async () => {
      if (fixture.adapter.calls.length === 1) throw new LlmError("same-triple first candidate rate limit", "RATE_LIMIT", { status: 429 });
    };
    await runFixtureTurn(agent); await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ provider, model, reasoningEffort, temperature, maxTokens, stop }) =>
      ({ provider, model, reasoningEffort, temperature, maxTokens, stop })), [first, first, first]);
  } finally { await fixture.dispose(); }
});

test("stock Host request waterfall also uses configured root recovery after routing capture", async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback", rateLimit: bounds } } });
  try {
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
    fixture.adapter.rateLimitModels.add(primary.model);
    await runFixtureTurn(agent);
    assert.deepEqual(routes(fixture.adapter), [primary, primary]);
    assert.deepEqual(headerRoutes(agent), [primary]);
    assert.deepEqual(agent.model.current(), primary);
    assert.ok(agent.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "error"));
  } finally { await fixture.dispose(); }
});

test("stock configured same-route retry preserves the persisted actual request controls", async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback",
      rateLimit: { ...bounds, maxRetries: 1, switchAfterRateLimits: 2 } } } });
  try {
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection(), { setup(scope) {
      scope.on("agent/request", async (_frame, next) => ({ ...await next(), temperature: 0, maxTokens: 90, stop: ["END"] }));
    } });
    fixture.adapter.rateLimitModels.add(primary.model);
    fixture.adapter.beforeStream = async () => {
      if (fixture.adapter.calls.length === 2) fixture.adapter.rateLimitModels.delete(primary.model);
    };
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(call => ({ model: call.model, reasoningEffort: call.reasoningEffort,
      temperature: call.temperature, maxTokens: call.maxTokens, stop: call.stop })), [
      { model: primary.model, reasoningEffort: primary.reasoningEffort, temperature: 0, maxTokens: 90, stop: ["END"] },
      { model: primary.model, reasoningEffort: primary.reasoningEffort, temperature: 0, maxTokens: 90, stop: ["END"] },
    ]);
  } finally { await fixture.dispose(); }
});

test("configured UNKNOWN_MODEL after admission cannot switch the fixed route", async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup] } } }, { dsmmLlm: true });
  try {
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
    fixture.adapter.beforeStream = async options => { if (options.model === primary.model) throw new LlmError("gone", "UNKNOWN_MODEL"); };
    await runFixtureTurn(agent);
    assert.deepEqual(routes(fixture.adapter), [primary]);
    assert.deepEqual(agent.model.current(), primary);
    assert.ok(agent.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "error"));
  } finally { await fixture.dispose(); }
});

test("configured 429 waits for its threshold and rejects a pending retry whose generation changed", async () => {
  for (const stale of [false, true]) {
    const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
      roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback",
        rateLimit: { ...bounds, switchAfterRateLimits: stale ? 1 : 2 } } } }, { dsmmLlm: true });
    try {
      let requests = 0;
      const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection(), { setup(scope) {
        scope.on("agent/request", async (frame, next) => {
          const config = await next();
          if (++requests === 2 && stale) {
            const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
            const admitted = runtime.admission(frame.agent as unknown as DshAgent);
            const identity = liveRolePolicyIdentity(frame.agent as unknown as DshAgent, admitted.settings, "dsmm-orchestrator", admitted.epoch)!;
            roleRouteLock(frame.agent as unknown as DshAgent, identity)!.generation++;
          }
          return config;
        });
      } });
      fixture.adapter.rateLimitModels.add(primary.model);
      await runFixtureTurn(agent);
      assert.equal(requests, 2);
      assert.deepEqual(routes(fixture.adapter), stale ? [primary] : [primary, primary]);
      assert.ok(agent.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "error"));
    } finally { await fixture.dispose(); }
  }
});

test("first configured failure refuses retry when generation changes before recovery without resolving a fallback", async () => {
  let fallbackProbes = 0;
  class ObservedAdapter extends RoutingFixtureAdapter {
    override async resolveModel(provider: string, model: string) {
      if (model === backup.model) fallbackProbes++;
      return super.resolveModel(provider, model);
    }
  }
  const adapter = new ObservedAdapter();
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback", rateLimit: bounds } } }, { dsmmLlm: true, adapter });
  try {
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
    let requests = 0, fallthrough = 0;
    fixture.ctx.on("agent/request", async (_frame, next) => { requests++; return next(); });
    fixture.ctx.on("agent/request-finish", async ({ reason }, next) => { if (reason.kind !== "error") return next(); fallthrough++; return { kind: "retry" }; });
    adapter.rateLimitModels.add(primary.model);
    let invalidated = false;
    fixture.ctx.on("agent/assistant-stream", ({ agent: subject, frame }) => {
      if (subject !== agent || frame.type !== "end") return;
      const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
      const admitted = runtime.admission(agent as unknown as DshAgent);
      const identity = liveRolePolicyIdentity(agent as unknown as DshAgent, admitted.settings, "dsmm-orchestrator", admitted.epoch)!;
      roleRouteLock(agent as unknown as DshAgent, identity)!.generation++;
      invalidated = true;
    });
    await runFixtureTurn(agent);
    assert.equal(invalidated, true);
    assert.equal(fallbackProbes, 0);
    assert.equal(requests, 1);
    assert.equal(fallthrough, 0);
    assert.deepEqual(routes(adapter), [primary]);
    assert.deepEqual(headerRoutes(agent), [primary]);
    assert.ok(agent.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "error"));
  } finally { await fixture.dispose(); }
});

test("cold configured admission gets a new fixed-route retry budget", async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback", rateLimit: bounds } } }, { dsmmLlm: true });
  try {
    const first = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
    fixture.adapter.rateLimitModels.add(primary.model);
    await runFixtureTurn(first);
    assert.deepEqual(routes(fixture.adapter), [primary, primary]);
    const seed = JSON.parse(JSON.stringify(first.session.snapshotEvents()));
    await fixture.disposeAgent(first);
    const resumed = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection(), { seed });
    await runFixtureTurn(resumed);
    assert.deepEqual(routes(fixture.adapter), [primary, primary, primary, primary]);
  } finally { await fixture.dispose(); }
});

test("configured primary rejects initial capability/auth errors rather than trying its fallback", async () => {
  for (const [code, admissionCode] of [["AUTH", "AUTH"], ["UNSUPPORTED_REASONING_EFFORT", "UNSUPPORTED_ROUTE_PARAMETERS"]]) {
    const probes: string[] = [];
    class RejectedPrimary extends RoutingFixtureAdapter {
      override async resolveModel(provider: string, model: string) {
        probes.push(model);
        if (model === primary.model) throw LlmError.fromFailure({ message: "fixture exact admission rejection", code });
        return super.resolveModel(provider, model);
      }
    }
    const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
      roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup] } } }, { dsmmLlm: true, adapter: new RejectedPrimary() });
    try {
      await assert.rejects(fixture.create({ agentPreset: "dsmm-orchestrator" }, selection()), { name: "LlmError", code: admissionCode });
      assert.deepEqual(probes, [primary.model]);
      assert.deepEqual(routes(fixture.adapter), []);
    } finally { await fixture.dispose(); }
  }
});

test("prepared configured stream rejects late provider chunks after its routing generation changes", async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup] } } }, { dsmmLlm: true });
  try {
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
    fixture.adapter.beforeStream = async () => { entered(); await held; };
    const turn = runFixtureTurn(agent);
    try {
      await Promise.race([started, turn.then(() => { throw new Error("configured stream never entered its provider"); })]);
      const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
      const admitted = runtime.admission(agent as unknown as DshAgent);
      const identity = liveRolePolicyIdentity(agent as unknown as DshAgent, admitted.settings, "dsmm-orchestrator", admitted.epoch)!;
      roleRouteLock(agent as unknown as DshAgent, identity)!.generation++;
    } finally { release(); }
    await turn;
    assert.deepEqual(routes(fixture.adapter), [primary]);
    assert.equal(agent.session.snapshotEvents().some(event => event.type === "assistant/message"), false);
    assert.ok(agent.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "error"));
  } finally { await fixture.dispose(); }
});

test("configured native-default parameter policy ignores configured effort, including fallback",  async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true, modelParameters: { passthrough: false },
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback", rateLimit: bounds } } }, { dsmmLlm: true });
  try {
    for (const route of [primary, backup]) {
      if (route === backup) fixture.adapter.unavailableModels.add(primary.model);
      const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
      fixture.adapter.rateLimitModels.add(route.model);
      await runFixtureTurn(agent);
      assert.deepEqual(headerRoutes(agent), [{ ...route, reasoningEffort: "high" }]);
    }
    assert.deepEqual(routes(fixture.adapter), [primary, primary, backup, backup].map(route => ({ ...route, reasoningEffort: "high" })));
  } finally { await fixture.dispose(); }
});

for (const failure of ["AUTH", "PERMISSION_DENIED", "QUOTA", "partial", "cancel", "exhausted"] as const) test(`configured root does not fall back for ${failure}`, async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy: "configured", defaultActive: true,
    roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback",
      rateLimit: failure === "exhausted" ? { ...bounds, maxSwitches: 0, maxRetries: 0 } : bounds } } }, { dsmmLlm: true });
  try {
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection());
    fixture.adapter.streamChunks = async function* () {
      if (failure === "partial") yield { type: "text-delta", index: 0, text: "accepted" };
      if (failure === "cancel") agent.cancel({ kind: "hook", reason: "fixture cancellation" });
      const code = failure === "partial" || failure === "cancel" || failure === "exhausted" ? "RATE_LIMIT" : failure;
      throw LlmError.fromFailure({ message: "fixture failure", code, status: 429 });
    };
    await runFixtureTurn(agent);
    assert.deepEqual(routes(fixture.adapter), [primary]);
  } finally { await fixture.dispose(); }
});
