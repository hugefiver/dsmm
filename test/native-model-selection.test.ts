import assert from "node:assert/strict";
import { test } from "node:test";
import { LlmError, ReasoningEffortId } from "@deepseek-ai/dsh-llm";
import type { ModelSelection } from "@deepseek-ai/dsh-agent";
import type { FixtureSelection } from "./native-routing-fixture.ts";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-api-session-controller";
import type { DshAgent, DshContext } from "../lib/dsh-types.js";
import type { DsmmProfileRuntime } from "../lib/profile-runtime.js";
import { headerRoutes, nativeRoutingFixture, runFixtureTurn, VisionFixtureAdapter } from "./native-routing-fixture.ts";
import { fixturePng } from "./native-controller-fixture.ts";
import { roleRouteRuntimeState } from "../lib/role-routing.js";

const primary = { provider: "fixture", model: "configured-main", reasoningEffort: "max" };
const manual = { provider: "deepseek-official", model: "user-chosen", reasoningEffort: "low" };

/** Public native write/cache seams used by selectModel, without its global default persistence. */
async function nativeSelect(agent: Agent, selection: FixtureSelection, route: { provider: string; model: string; reasoningEffort?: string }): Promise<ModelSelection> {
  const selected = await agent.ctx.get("llm")!.resolveCallConfig({ provider: route.provider, model: route.model,
    ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(route.reasoningEffort) }) });
  const value = { provider: selected.provider, model: selected.model,
    ...(selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort }) };
  agent.model.select(value);
  selection.current = value;
  return value;
}

test("native root model selection stays authoritative before and after explicit user changes", async () => {
  const fixture = await nativeRoutingFixture({ defaultActive: true, roleRouting: { "dsmm-orchestrator": { primary } } });
  try {
    const selection: FixtureSelection = { current: { provider: "fixture", model: "native-default", reasoningEffort: ReasoningEffortId("high") }, assembled: undefined };
    const initial = { ...selection.current! };
    const agent = await fixture.create({}, selection, { setup(scope) {
      scope.on("agent/request", async (_frame, next) => ({ ...await next(), temperature: 0, maxTokens: 80, stop: ["END"] }));
    } }); await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent), [initial]);
    const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
    const admitted = runtime.admission(agent as unknown as DshAgent);
    const selected = await nativeSelect(agent, selection, manual);
    await runFixtureTurn(agent);
    assert.deepEqual(selection.assembled, selected, "native assembly captured the exact user choice");
    assert.equal(runtime.admission(agent as unknown as DshAgent).epoch, admitted.epoch, "selection did not change profile admission");
    assert.equal(runtime.getSettings(agent as unknown as DshAgent).roleRouting["dsmm-orchestrator"]!.primary!.model, primary.model);
    assert.deepEqual(headerRoutes(agent), [initial, manual]);
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ provider, model, reasoningEffort }) => ({ provider, model, reasoningEffort })), [initial, manual, manual]);
    assert.ok(fixture.adapter.calls.every(call => call.temperature === 0 && call.maxTokens === 80));
  } finally { await fixture.dispose(); }
});

test("root image admission follows the current native selection in both directions", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true }, { controller: true, adapter: new VisionFixtureAdapter() });
  try {
    const agent = await f.create({}, undefined, { agentOptions: { provider: "fixture", model: "text" } });
    const sessionId = agent.id, controller = f.ctx.sessionController;
    const select = (model: string) => controller.selectModel({ sessionId, provider: "fixture", model });
    const prompt = () => controller.prompt({ sessionId, mode: "queue", content: [fixturePng],
      requestId: crypto.randomUUID() as Parameters<typeof controller.prompt>[0]["requestId"] }, new AbortController().signal);
    await select("vision");
    assert.deepEqual(await prompt(), { accepted: true });
    await agent.whenIdle();
    assert.deepEqual(f.adapter.calls.map(call => call.model), ["vision"]);
    assert.ok(f.adapter.calls[0].messages.some(message => message.role === "user"
      && message.content.some(part => part.type === "image" && part.attachment.name === fixturePng.name)));
    await select("text");
    await assert.rejects(prompt(), { code: "session/attachment-invalid", details: { reason: "MODEL_DOES_NOT_SUPPORT_IMAGES" } });
    assert.equal(agent.inbox.nextTurn.length, 0);
    assert.equal(f.adapter.calls.length, 1);
  } finally { await f.dispose(); }
});

test("native effort-only and omitted-effort selections remain authoritative", async () => {
  const route = { provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "max" };
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-orchestrator": { primary: route } } });
  try {
    const selection: FixtureSelection = { current: { ...route, reasoningEffort: ReasoningEffortId("max") }, assembled: undefined };
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection); await runFixtureTurn(agent);
    await nativeSelect(agent, selection, { ...route, reasoningEffort: "low" }); await runFixtureTurn(agent);
    await nativeSelect(agent, selection, { provider: route.provider, model: route.model }); await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent).map(({ reasoningEffort }) => reasoningEffort), ["max", "low", "high"]);
    assert.deepEqual(fixture.adapter.calls.map(({ reasoningEffort }) => reasoningEffort), ["max", "low", "high"]);
  } finally { await fixture.dispose(); }
});

test("a native selection committed during assembly applies only on the later step captured by native assembly", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-orchestrator": { primary } } });
  try {
    const selection: FixtureSelection = { current: { ...primary, reasoningEffort: ReasoningEffortId("max") }, assembled: undefined };
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection);
    await nativeSelect(agent, selection, primary); await runFixtureTurn(agent);
    let switched = false;
    const dispose = agent.ctx.on("system-prompt/assemble", async (_assembly, _context, next) => {
      const assembled = await next();
      if (!switched) { switched = true; await nativeSelect(agent, selection, manual); }
      return assembled;
    });
    await runFixtureTurn(agent);
    assert.deepEqual(selection.assembled, { ...primary, reasoningEffort: ReasoningEffortId("max") });
    assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [primary.model, primary.model]);
    dispose(); await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent), [primary, manual]);
  } finally { await fixture.dispose(); }
});

for (const sameValue of [false, true]) test(`native ${sameValue ? "same-value reselection" : "route selection"} during backoff invalidates the old retry without native always fallthrough`, async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [{ provider: "fixture", model: "stale-fallback" }],
    strategy: "rate-limit-fallback", rateLimit: { maxRetries: 1, initialDelayMs: 40, maxDelayMs: 40, maxTotalDelayMs: 40, switchAfterRateLimits: 1, maxSwitches: 1 } } } });
  try {
    const selection: FixtureSelection = { current: { ...primary, reasoningEffort: ReasoningEffortId("max") }, assembled: undefined };
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection);
    await nativeSelect(agent, selection, primary);
    let failed!: () => void; const firstFailure = new Promise<void>((resolve) => { failed = resolve; });
    fixture.ctx.on("agent/assistant-stream", ({ frame }) => { if (frame.type === "end") failed(); });
    let hostCalls = 0;
    fixture.ctx.on("agent/request-error", async () => { hostCalls++; return { kind: "retry" }; });
    fixture.adapter.beforeStream = async () => { throw new LlmError("rate limit before user switch", "RATE_LIMIT", { status: 429 }); };
    const turn = runFixtureTurn(agent); await firstFailure;
    const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
    const admission = runtime.admission(agent as unknown as DshAgent);
    for (let tick = 0; tick < 20 && roleRouteRuntimeState(agent as unknown as DshAgent, admission.settings, "dsmm-orchestrator", admission).totalDelayMs === 0; tick++) await Promise.resolve();
    assert.equal(roleRouteRuntimeState(agent as unknown as DshAgent, admission.settings, "dsmm-orchestrator", admission).totalDelayMs, 40);
    const chosen = sameValue ? primary : manual;
    // AgentModel.select coalesces equal choices; a replayed explicit event still invalidates pending retries.
    if (sameValue) agent.session.append("model/selection", selection.current!);
    else await nativeSelect(agent, selection, chosen);
    await turn;
    assert.equal(fixture.adapter.calls.length, 1); assert.equal(hostCalls, 0);
    assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "model/selection").length, 2);
    fixture.adapter.beforeStream = undefined;
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ provider, model, reasoningEffort }) => ({ provider, model, reasoningEffort })), [primary, chosen]);
    assert.equal(fixture.adapter.calls.some(({ model }) => model === "stale-fallback"), false);
  } finally { await fixture.dispose(); }
});

for (const rootModelPolicy of ["native", "configured"] as const) test(`${rootModelPolicy} root selection between retry admission and request stops stale dispatch`, async () => {
  const fixture = await nativeRoutingFixture({ rootModelPolicy, roleRouting: { "dsmm-orchestrator": { primary, fallbackRoutes: [{ provider: "fixture", model: "stale-fallback" }],
    strategy: "rate-limit-fallback", rateLimit: { initialDelayMs: 0, maxDelayMs: 0, maxTotalDelayMs: 0, maxRetries: 1, switchAfterRateLimits: 1, maxSwitches: 1 } } } });
  try {
    const selection: FixtureSelection = { current: { ...primary, reasoningEffort: ReasoningEffortId("max") }, assembled: undefined };
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection);
    if (rootModelPolicy === "native") await nativeSelect(agent, selection, primary);
    let requests = 0;
    const dispose = agent.ctx.on("agent/request", async (_frame, next) => {
      const config = await next();
      if (++requests === 2) await nativeSelect(agent, selection, manual);
      return config;
    });
    fixture.adapter.beforeStream = async () => { throw new LlmError("rate limit before user switch", "RATE_LIMIT", { status: 429 }); };
    await runFixtureTurn(agent);
    assert.equal(requests, 2); assert.equal(fixture.adapter.calls.length, 1);
    dispose(); fixture.adapter.beforeStream = undefined;
    await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent), [primary, manual]);
    assert.equal(fixture.adapter.calls.some(({ model }) => model === "stale-fallback"), false);
  } finally { await fixture.dispose(); }
});

test("future profile defaults do not rewrite an admitted root's native user selection", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-orchestrator": { primary } } });
  try {
    const selection: FixtureSelection = { current: { ...primary, reasoningEffort: ReasoningEffortId("max") }, assembled: undefined };
    const agent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection); await nativeSelect(agent, selection, manual); await runFixtureTurn(agent);
    const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
    const next = await runtime.save({ id: "new-default", expectedRevision: null, content: JSON.stringify({ version: 1, id: "new-default", settings: {
      roleRouting: { "dsmm-orchestrator": { primary: { ...primary, model: "new-profile-default" }, strategy: "rate-limit-fallback" } } } }) });
    await runtime.select({ id: next.id, expectedRevision: next.revision, expectedSelectionRevision: (await runtime.describe()).selectionRevision });
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [manual.model, manual.model]);
    assert.equal(runtime.getSettings(agent as unknown as DshAgent).roleRouting["dsmm-orchestrator"]!.primary!.model, primary.model);
    const fresh = await fixture.create({ agentPreset: "dsmm-orchestrator" }, { current: selection.current, assembled: undefined });
    await runFixtureTurn(fresh);
    assert.equal(runtime.getSettings(fresh as unknown as DshAgent).roleRouting["dsmm-orchestrator"]!.primary!.model, "new-profile-default");
    assert.deepEqual(headerRoutes(fresh), [manual]);
  } finally { await fixture.dispose(); }
});

test("fixed-step auxiliary manual selection retries only its current route and accepts a new explicit choice next turn", async () => {
  const backup = { provider: "fixture", model: "manual-route-backup", reasoningEffort: "high" };
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup], strategy: "rate-limit-fallback",
    rateLimit: { initialDelayMs: 0, maxDelayMs: 0, maxTotalDelayMs: 0, maxRetries: 1, switchAfterRateLimits: 1, maxSwitches: 1 } } } });
  try {
    const selection: FixtureSelection = { current: { ...primary, reasoningEffort: ReasoningEffortId("max") }, assembled: undefined };
    const agent = await fixture.createAuxiliary("dsmm-reviewer", selection);
    await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent), [primary]);
    await nativeSelect(agent, selection, manual);
    fixture.adapter.beforeStream = async (call) => { if (call.model === manual.model) throw new LlmError("manual-route rate limit", "RATE_LIMIT", { status: 429 }); };
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [primary.model, manual.model, manual.model]);
    assert.deepEqual(headerRoutes(agent), [primary, manual]);
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === "turn/end").at(-1)?.data.reason.kind, "error");
    fixture.adapter.beforeStream = undefined;
    await nativeSelect(agent, selection, backup); await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent), [primary, manual, backup]);
    assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [primary.model, manual.model, manual.model, backup.model]);
  } finally { await fixture.dispose(); }
});

test("a parent's explicit native model choice does not replace auxiliary role defaults or native child overrides", async () => {
  const reviewer = { provider: "fixture", model: "auxiliary-reviewer", reasoningEffort: "high" };
  const fixture = await nativeRoutingFixture({ defaultActive: true, subagents: { allowRouteOverride: true }, roleRouting: { "dsmm-orchestrator": { primary }, "dsmm-reviewer": { primary: reviewer } } });
  try {
    const selection: FixtureSelection = { current: { ...primary, reasoningEffort: ReasoningEffortId("max") }, assembled: undefined };
    const parent = await fixture.create({ agentPreset: "dsmm-orchestrator" }, selection); await nativeSelect(parent, selection, manual); await runFixtureTurn(parent);
    for (const overridden of [false, true]) {
      const childAgent = await fixture.createAuxiliary("dsmm-reviewer", undefined, "one-shot", parent,
        overridden ? { agentOptions: { ...manual, reasoningEffort: ReasoningEffortId("low") } } : {});
      try {
        await runFixtureTurn(childAgent);
        assert.deepEqual(headerRoutes(childAgent), [overridden ? manual : reviewer]);
      } finally { await fixture.releaseAuxiliary(childAgent); }
    }
  } finally { await fixture.dispose(); }
});
