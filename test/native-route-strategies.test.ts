import assert from "node:assert/strict";
import { test } from "node:test";
import { agentEvents } from "@deepseek-ai/dsh-agent";
import { LlmAttemptId, LlmError, ReasoningEffortId, ToolCallId } from "@deepseek-ai/dsh-llm";
import type { StreamChunk } from "@deepseek-ai/dsh-llm";
import "@deepseek-ai/dsh-tools";
import type { DshAgent, DshContext } from "../lib/dsh-types.js";
import type { DsmmProfileRuntime } from "../lib/profile-runtime.js";
import { roleRouteRuntimeState, selectInitialModelRoute } from "../lib/role-routing.js";
import type { DshLlmRuntime } from "../lib/dsh-types.js";
import { executeFixtureTool, headerRoutes, nativeRoutingFixture as createNativeRoutingFixture, RoutingFixtureAdapter, runFixtureTurn } from "./native-routing-fixture.ts";

async function nativeRoutingFixture(config: Parameters<typeof createNativeRoutingFixture>[0] = {}, options: Parameters<typeof createNativeRoutingFixture>[1] = {}) {
  const fixture = await createNativeRoutingFixture({ ...config, subagents: { enableRunInBackground: true, backgroundMode: "continuable", allowRouteOverride: true, ...config.subagents } }, { persistence: true, ...options });
  return { ...fixture, createAuxiliary(...args: Parameters<typeof fixture.createAuxiliary>) {
    return fixture.createAuxiliary(args[0], args[1], args[2] ?? "continuable", args[3], args[4]);
  } };
}

const primary = { provider: "fixture", model: "strategy-primary", reasoningEffort: "max" };
const backup = { provider: "fixture", model: "strategy-backup", reasoningEffort: "high" };
const last = { provider: "fixture", model: "strategy-last" };
const immediate = { initialDelayMs: 0, maxDelayMs: 0, maxTotalDelayMs: 0 };
function inputSources(agent: Parameters<typeof runFixtureTurn>[0]) {
  return agent.session.snapshotEvents().slice(agent.session.inheritedEventCount).flatMap(event =>
    event.type === "user/message" && (event.data.source.kind === "agent-message" || event.data.source.kind === "user") ? [event.data.source.kind] : []);
}
const rateFailure = () => new LlmError("deterministic no-output rate limit", "RATE_LIMIT", { status: 429 });

test("native preflight chooses first native-resolvable candidate without a primary header, and locks it across turns", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": {
    primary: { provider: "missing-native-adapter", model: "unavailable" }, fallbackRoutes: [backup, last]
  } } });
  try {
    const agent = await fixture.createAuxiliary("dsmm-reviewer");
    await runFixtureTurn(agent); await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent), [backup]);
    assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [backup.model, backup.model]);
    assert.deepEqual(inputSources(agent), ["agent-message", "user"]);
  } finally { await fixture.dispose(); }
});

test("native alias preflight selects initial fallback while preserving native read-only spawn authority", async () => {
  const fixture = await nativeRoutingFixture({ defaultActive: true, roleRouting: { "dsmm-reviewer": {
    primary: { provider: "missing-native-adapter", model: "unavailable" }, fallbackRoutes: [backup]
  } } });
  try {
    const parent = await fixture.create({ agentPreset: "dsmm-orchestrator" });
    const child = await fixture.createAuxiliary("dsmm-reviewer", undefined, "continuable", parent, {
      prompt: [{ type: "text", text: "Native fallback admission" }] });
    try {
      await runFixtureTurn(child);
      assert.ok(child.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "completed"));
      assert.deepEqual(headerRoutes(child), [backup]);
      assert.equal(fixture.subagents.rootOf(child), parent);
      const denied = await executeFixtureTool(child.ctx.get("tools")!, { callId: ToolCallId("fallback-read-only"), name: "write", arguments: {}, agent: child, signal: new AbortController().signal });
      assert.equal(denied.isError, true);
    } finally { await fixture.releaseAuxiliary(child); }
  } finally { await fixture.dispose(); }
});

test("startup-lock owns finite RATE_LIMIT retries even when legacy recovery is disabled and downstream native retry is always", async () => {
  const fixture = await nativeRoutingFixture({ runtimeRecovery: { enabled: false }, roleRouting: { "dsmm-reviewer": {
    primary, fallbackRoutes: [backup], rateLimit: { ...immediate, maxRetries: 2 }
  } } });
  try {
    let hostCalls = 0;
    fixture.ctx.on("agent/request-finish", async ({ reason }, next) => { if (reason.kind !== "error") return next(); hostCalls++; return { kind: "retry" }; });
    fixture.adapter.beforeStream = async () => { throw rateFailure(); };
    const agent = await fixture.createAuxiliary("dsmm-reviewer");
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [primary.model, primary.model, primary.model]);
    assert.deepEqual(headerRoutes(agent), [primary]); assert.equal(hostCalls, 0);
    assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "assistant/attempt").length, 3);
    assert.deepEqual(inputSources(agent), ["agent-message"]);
  } finally { await fixture.dispose(); }
});

test("rate-limit-fallback retries only the fixed route and cannot renew its budget by switching effort or model", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": {
    primary, fallbackRoutes: [backup, { ...backup, reasoningEffort: "max" }, last], strategy: "rate-limit-fallback",
    rateLimit: { ...immediate, maxRetries: 3, switchAfterRateLimits: 2, maxSwitches: 3 }
  } } });
  try {
    fixture.adapter.beforeStream = async (call) => { if (call.model !== last.model) throw rateFailure(); };
    const agent = await fixture.createAuxiliary("dsmm-reviewer");
    await runFixtureTurn(agent);
    const admission = (fixture.ctx.get("dsmmProfileRuntime") as DsmmProfileRuntime).admission(agent as unknown as DshAgent);
    const state = roleRouteRuntimeState(agent as unknown as DshAgent, admission.settings, "dsmm-reviewer", admission);
    assert.equal(state.rateLimitFailures, 4);
    assert.equal(state.retries, 3);
    assert.equal(state.switches, 0);
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === "turn/end").at(-1)?.data.reason.kind, "error");
    fixture.adapter.beforeStream = undefined;
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ provider, model, reasoningEffort }) => ({ provider, model, reasoningEffort })), Array(5).fill(primary));
    assert.deepEqual(headerRoutes(agent), [primary]);
  } finally { await fixture.dispose(); }
});

for (const strategy of ["startup-lock", "rate-limit-fallback"] as const) {
  for (const output of ["text", "reasoning", "tool-fragment", "completed-block"] as const) {
    test(`${strategy} partial ${output} then RATE_LIMIT refuses native always retry without replay or tool execution`, async () => {
      const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup], strategy,
        rateLimit: { ...immediate, maxRetries: 3, switchAfterRateLimits: 1, maxSwitches: 2 } } } });
      try {
        let hostCalls = 0; let tools = 0;
        fixture.ctx.on("agent/request-finish", async ({ reason }, next) => { if (reason.kind !== "error") return next(); hostCalls++; return { kind: "retry" }; });
        fixture.ctx.on("tools/pre-execute", async (execution, next) => { if (execution.agent?.session.header.origin === "subagent") tools++; return next(); });
        fixture.adapter.streamChunks = async function* (): AsyncIterable<StreamChunk> {
          if (output === "text") yield { type: "text-delta", index: 0, text: "accepted partial" };
          else if (output === "reasoning") yield { type: "reasoning-delta", index: 0, text: "accepted reasoning" };
          else if (output === "tool-fragment") yield { type: "tool-call-delta", index: 0, id: ToolCallId("partial-tool"), name: "read", argumentsDelta: "{" };
          else yield { type: "block-end", index: 0, block: { type: "text", text: "completed output" } };
          throw rateFailure();
        };
        const agent = await fixture.createAuxiliary("dsmm-reviewer");
        await runFixtureTurn(agent);
        assert.equal(fixture.adapter.calls.length, 1); assert.equal(hostCalls, 0); assert.equal(tools, 0);
        assert.equal(agent.session.snapshotEvents().some((event) => event.type === "tool/call" || event.type === "tool/result"), false);
        const attempts = agent.session.snapshotEvents().filter((event) => event.type === "assistant/attempt");
        assert.equal(attempts.length, 1); assert.ok(attempts[0].data.stream.length > 1);
      } finally { await fixture.dispose(); }
    });
  }
}

test("UNKNOWN_MODEL, NO_ADAPTER and other stream failures cannot change a fixed step route", async () => {
  for (const code of ["NO_ADAPTER", "UNKNOWN_MODEL", "SERVER", "AUTH", "QUOTA", "CONTEXT_WINDOW_EXCEEDED"]) {
    const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup], rateLimit: immediate } } });
    try {
      fixture.adapter.beforeStream = async (call) => { if (call.model === primary.model) throw LlmError.fromFailure({ message: "deterministic classified failure", code }); };
      const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
      const requests = fixture.adapter.calls.filter(({ purpose }) => purpose !== "compaction");
      assert.deepEqual(requests.map(({ model }) => model), [primary.model], code);
      assert.ok(fixture.adapter.calls.filter(({ purpose }) => purpose === "compaction").every(({ model }) => model === primary.model));
      assert.deepEqual(headerRoutes(agent), [primary], code);
    } finally { await fixture.dispose(); }
  }
});

test("native UNKNOWN_MODEL preflight advances but unsupported exact effort is a hard no-request failure", async () => {
  for (const unavailable of [true, false]) {
    const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup] } } });
    try {
      if (unavailable) fixture.adapter.unavailableModels.add(primary.model);
      else fixture.adapter.unsupportedMaxModels.add(primary.model);
      if (unavailable) {
        const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
        assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [backup.model]);
        assert.deepEqual(headerRoutes(agent), [backup]);
      } else {
        const parent = await fixture.create({ agentPreset: "dsmm-orchestrator" });
        const result = await executeFixtureTool(parent.ctx.tools, { agent: parent, name: "dsmm_reviewer", arguments: { description: "Exact effort", prompt: "Must not dispatch" }, callId: ToolCallId("strategy-unsupported-effort"), signal: new AbortController().signal });
        assert.equal(result.isError, true);
        if (result.isError) assert.equal(result.error.info?.code, "UNSUPPORTED_REASONING_EFFORT");
        assert.equal(fixture.adapter.calls.length, 0);
        assert.equal(fixture.agents.list().some(agent => agent.session.header.origin === "subagent"), false);
      }
    } finally { await fixture.dispose(); }
  }
});

test("contradictory unavailable codes never classify auth/payment/rate-limit HTTP failures as startup absence", async () => {
  for (const status of [401, 403, 402, 429]) {
    const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup], rateLimit: { ...immediate, maxRetries: 0 } } } });
    try {
      fixture.adapter.beforeStream = async () => { throw new LlmError("contradictory native unavailable signal", "NO_ADAPTER", { status }); };
      const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
      assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [primary.model], String(status));
      assert.deepEqual(headerRoutes(agent), [primary], String(status));
    } finally { await fixture.dispose(); }
  }
});

test("an inherited UNKNOWN_MODEL route preflights the effective global chain before native prepareCall and locks the backup", async () => {
  const fixture = await nativeRoutingFixture({ runtimeRecovery: { enabled: false, fallbackRoutes: [backup] } });
  try {
    fixture.adapter.unavailableModels.add("native-default");
    const agent = await fixture.createAuxiliary("dsmm-reviewer");
    const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
    assert.deepEqual(runtime.getSettings(agent as unknown as DshAgent).runtimeRecovery.fallbackRoutes, [backup]);
    assert.deepEqual(await selectInitialModelRoute(agent.ctx.get("llm") as unknown as DshLlmRuntime,
      [{ provider: "fixture", model: "native-default" }, backup]), backup);
    await runFixtureTurn(agent); await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [backup.model, backup.model]);
    assert.deepEqual(headerRoutes(agent), [backup]);
  } finally { await fixture.dispose(); }
});

test("no native-resolvable configured route refuses before any header or provider request", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": {
    primary: { provider: "missing-a", model: "absent-a" }, fallbackRoutes: [{ provider: "missing-b", model: "absent-b" }]
  } } });
  try {
    const parent = await fixture.create({ agentPreset: "dsmm-orchestrator" });
    const result = await executeFixtureTool(parent.ctx.tools, { agent: parent, name: "dsmm_reviewer", arguments: { description: "No route", prompt: "Must not dispatch" }, callId: ToolCallId("strategy-no-adapter"), signal: new AbortController().signal });
    assert.equal(result.isError, true);
    if (result.isError) assert.equal(result.error.info?.code, "NO_ADAPTER");
    assert.equal(fixture.adapter.calls.length, 0);
    assert.equal(fixture.agents.list().some(agent => agent.session.header.origin === "subagent"), false);
    assert.equal(fixture.agents.list().some(agent => agent.session.snapshotEvents().some(event => event.type === "request/header" || event.type === "assistant/attempt")), false);
  } finally { await fixture.dispose(); }
});

test("an advisory-empty native catalog does not reject an exact manually configured resolvable route", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary } } });
  try {
    assert.deepEqual(await fixture.adapter.listModels(primary.provider), []);
    const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent), [primary]); assert.equal(fixture.adapter.calls.length, 1);
  } finally { await fixture.dispose(); }
});

test("native alias admission locks the resolved adapter-default effort across later turns", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: {
    "dsmm-reviewer": { primary: { provider: "deepseek-official", model: "deepseek-v4-pro" } }
  } });
  try {
    const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
    assert.deepEqual(headerRoutes(agent), [{ provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high" }]);
    fixture.adapter.unsupportedMaxModels.add("deepseek-v4-pro");
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(call => call.reasoningEffort), ["high", "high"]);
    assert.equal(headerRoutes(agent).length, 1);
  } finally { await fixture.dispose(); }
});

test("an owned child's locked explicit max fails its next real turn when max support is withdrawn without downgrading or dispatching", async () => {
  const route = { provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "max" };
  const fixture = await nativeRoutingFixture({ roleRouting: {
    "dsmm-reviewer": { primary: { ...route, reasoningEffort: "high" }, fallbackRoutes: [backup] }
  } });
  try {
    const parent = await fixture.create({ agentPreset: "dsmm-orchestrator" });
    const child = await fixture.createAuxiliary("dsmm-reviewer", undefined, "continuable", parent, {
      prompt: [{ type: "text", text: "Exercise explicit max on this owned child" }],
      agentOptions: { ...route, reasoningEffort: ReasoningEffortId("max") } });
    try {
      await runFixtureTurn(child);
      assert.ok(child.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "completed"));
      assert.ok(child); assert.equal(fixture.subagents.rootOf(child), parent);
      assert.deepEqual(headerRoutes(child), [route]);
      assert.deepEqual(fixture.adapter.calls.map(call => call.reasoningEffort), ["max"]);
      const before = child.session.snapshotEvents().length;
      fixture.adapter.unsupportedMaxModels.add(route.model);
      await runFixtureTurn(child);
      const next = child.session.snapshotEvents().slice(before);
      assert.equal(fixture.adapter.calls.length, 1);
      assert.equal(next.some(event => event.type === "turn/end" && event.data.reason.kind === "error"), true);
      assert.equal(next.some(event => event.type === "request/header" || event.type === "assistant/attempt"), false);
      assert.deepEqual(headerRoutes(child), [route]);
    } finally { await fixture.releaseAuxiliary(child); }
  } finally { await fixture.dispose(); }
});

test("fixed-step retries stop at the same budget before or after the switch threshold", async () => {
  for (const bounds of [{ maxRetries: 1, switchAfterRateLimits: 3, maxSwitches: 2 }, { maxRetries: 1, switchAfterRateLimits: 1, maxSwitches: 1 }]) {
    const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup, last], strategy: "rate-limit-fallback", rateLimit: { ...immediate, ...bounds } } } });
    try {
      fixture.adapter.beforeStream = async () => { throw rateFailure(); };
      const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
      assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [primary.model, primary.model]);
      assert.equal(fixture.adapter.calls.some(({ model }) => model === last.model), false);
    } finally { await fixture.dispose(); }
  }
});

test("zero retry budget and Retry-After above either cap terminate before host retry or early retry", async () => {
  for (const bounds of [{ ...immediate, maxRetries: 0 }, { initialDelayMs: 1, maxDelayMs: 2, maxTotalDelayMs: 5, maxRetries: 3 },
    { initialDelayMs: 1, maxDelayMs: 20, maxTotalDelayMs: 5, maxRetries: 3 }]) {
    const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup], rateLimit: bounds } } });
    try {
      fixture.adapter.beforeStream = async () => { throw new LlmError("server minimum", "RATE_LIMIT", { status: 429, providerRetryAfterMs: 10 }); };
      const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
      assert.equal(fixture.adapter.calls.length, 1);
    } finally { await fixture.dispose(); }
  }
});

test("absent correlated attempt evidence refuses the owned RATE_LIMIT branch without calling host retry", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup], rateLimit: immediate } } });
  try {
    const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
    let hostCalls = 0;
    const action = await agentEvents(fixture.ctx, agent).waterfall("agent/request-finish", { turn: 1, step: 1, attemptId: LlmAttemptId("absent"),
      config: { provider: "fixture", model: primary.model }, reason: { kind: "error", failure: rateFailure().failure }, startTime: 1, endTime: 2,
      retryPolicy: { mode: "always", initialDelayMs: 0, maxDelayMs: 0, jitterRatio: 0 }, signal: new AbortController().signal }, async () => { hostCalls++; return { kind: "retry" }; });
    assert.equal(action, undefined); assert.equal(hostCalls, 0); assert.equal(fixture.adapter.calls.length, 1);
  } finally { await fixture.dispose(); }
});

test("native roles own independent strategies and counters, and success resets consecutive RATE_LIMIT attempts", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: {
    "dsmm-reviewer": { primary, fallbackRoutes: [backup], strategy: "startup-lock", rateLimit: { ...immediate, maxRetries: 1 } },
    "dsmm-planner": { primary: { ...primary, model: "planner-primary" }, fallbackRoutes: [backup], strategy: "rate-limit-fallback",
      rateLimit: { ...immediate, maxRetries: 1, switchAfterRateLimits: 2, maxSwitches: 1 } }
  } });
  try {
    const failed = new Map<string, number>();
    fixture.adapter.beforeStream = async (call) => {
      if (call.model === backup.model) return;
      const count = failed.get(call.model) ?? 0; failed.set(call.model, count + 1);
      if (call.model === "planner-primary" || count % 2 === 0) throw rateFailure();
    };
    const reviewer = await fixture.createAuxiliary("dsmm-reviewer");
    const planner = await fixture.createAuxiliary("dsmm-planner");
    await Promise.all([runFixtureTurn(reviewer), runFixtureTurn(planner)]);
    await runFixtureTurn(reviewer);
    assert.deepEqual(fixture.adapter.calls.filter(({ model }) => model === primary.model).map(({ model }) => model), Array(4).fill(primary.model));
    assert.deepEqual(headerRoutes(reviewer), [primary]);
    assert.deepEqual(headerRoutes(planner), [{ ...primary, model: "planner-primary" }]);
    assert.deepEqual(fixture.adapter.calls.filter(call => call.model !== primary.model).map(call => call.model), ["planner-primary", "planner-primary"]);
    assert.equal(planner.session.snapshotEvents().filter(event => event.type === "turn/end").at(-1)?.data.reason.kind, "error");
  } finally { await fixture.dispose(); }
});

test("abort while awaiting bounded Retry-After cancels pending native retry and never calls the downstream owner", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup],
    rateLimit: { initialDelayMs: 100, maxDelayMs: 100, maxTotalDelayMs: 100, maxRetries: 1 } } } });
  try {
    let ended!: () => void;
    const firstFailure = new Promise<void>((resolve) => { ended = resolve; });
    fixture.ctx.on("agent/assistant-stream", ({ frame }) => { if (frame.type === "end") ended(); });
    fixture.adapter.beforeStream = async () => { throw rateFailure(); };
    const agent = await fixture.createAuxiliary("dsmm-reviewer");
    const turn = runFixtureTurn(agent); await firstFailure;
    agent.cancel({ kind: "hook", reason: "deterministic abort during bounded backoff" }); await turn;
    assert.equal(fixture.adapter.calls.length, 1);
    assert.equal(agent.session.snapshotEvents().some((event) => event.type === "turn/end" && event.data.reason.kind === "aborted"), true);
  } finally { await fixture.dispose(); }
});

test("duplicate request-finish delivery and mismatched native failure identity cannot consume another retry budget", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup], rateLimit: { ...immediate, maxRetries: 1 } } } });
  try {
    let duplicateRefusals = 0;
    const agent = await fixture.createAuxiliary("dsmm-reviewer");
    let replaying = false;
    agent.ctx.on("agent/request-finish", async (frame, next) => {
      if (replaying || frame.reason.kind !== "error") return next();
      replaying = true;
      const events = agentEvents(fixture.ctx, agent);
      for (const mismatch of [
        { config: { ...frame.config, provider: "wrong-provider" } },
        { config: { ...frame.config, model: "wrong-model" } },
        { attemptId: LlmAttemptId("wrong-attempt") },
        { reason: { ...frame.reason, failure: { ...frame.reason.failure } } },
      ]) {
        assert.equal(await events.waterfall("agent/request-finish", { ...frame, ...mismatch }, async () => assert.fail()), undefined);
      }
      const first = await next();
      const duplicate = await events.waterfall("agent/request-finish", frame, async () => assert.fail());
      assert.equal(duplicate, undefined); duplicateRefusals++;
      replaying = false;
      return first;
    }, { prepend: true });
    fixture.adapter.beforeStream = async () => { throw rateFailure(); };
    await runFixtureTurn(agent);
    assert.equal(fixture.adapter.calls.length, 2); assert.equal(duplicateRefusals, 2);
  } finally { await fixture.dispose(); }
});

test("native resend runs after the discarded attempt commits and before the next model call", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary } } });
  try {
    const agent = await fixture.createAuxiliary("dsmm-reviewer");
    const order: string[] = [];
    fixture.adapter.beforeStream = async () => { order.push("request"); };
    fixture.ctx.on("agent/request-finish", async (frame, next) => {
      if (frame.agent !== agent || frame.reason.kind !== "stop" || order.length !== 1) return next();
      return { kind: "retry", beforeResend: async () => {
        assert.equal(agent.session.snapshotEvents().at(-1)?.type, "assistant/attempt");
        order.push("beforeResend");
      } };
    });
    await runFixtureTurn(agent);
    assert.deepEqual(order, ["request", "beforeResend", "request"]);
    assert.deepEqual(headerRoutes(agent), [primary]);
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === "assistant/message").length, 1);
  } finally { await fixture.dispose(); }
});

test("two admitted profiles independently select different strategies for the same native role", async () => {
  const fixture = await nativeRoutingFixture({}, { headless: true });
  try {
    const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
    await fixture.create();
    const save = (id: string, strategy: "startup-lock" | "rate-limit-fallback") => runtime.save({ id, expectedRevision: null,
      content: JSON.stringify({ version: 1, id, settings: { roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup], strategy,
        rateLimit: { ...immediate, maxRetries: 1, switchAfterRateLimits: 1, maxSwitches: 1 } } } } }) });
    const a = await save("profile-a", "startup-lock");
    await runtime.select({ id: a.id, expectedRevision: a.revision, expectedSelectionRevision: "absent" });
    const first = await fixture.createAuxiliary("dsmm-reviewer");
    const b = await save("profile-b", "rate-limit-fallback");
    await runtime.select({ id: b.id, expectedRevision: b.revision, expectedSelectionRevision: (await runtime.describe()).selectionRevision });
    const second = await fixture.createAuxiliary("dsmm-reviewer");
    fixture.adapter.beforeStream = async (call) => { if (call.model === primary.model) throw rateFailure(); };
    await Promise.all([runFixtureTurn(first), runFixtureTurn(second)]);
    assert.deepEqual(headerRoutes(first), [primary]);
    assert.equal(first.session.snapshotEvents().filter((event) => event.type === "assistant/attempt").length, 2);
    assert.deepEqual(headerRoutes(second), [primary]);
    assert.equal(second.session.snapshotEvents().filter((event) => event.type === "assistant/attempt").length, 2);
    assert.equal(runtime.getSettings(first as unknown as DshAgent).roleRouting["dsmm-reviewer"]?.strategy, "startup-lock");
    assert.equal(runtime.getSettings(second as unknown as DshAgent).roleRouting["dsmm-reviewer"]?.strategy, "rate-limit-fallback");
    assert.equal(runtime.admission(first as unknown as DshAgent).profile?.id, "profile-a");
    assert.equal(runtime.admission(second as unknown as DshAgent).profile?.id, "profile-b");
  } finally { await fixture.dispose(); }
});

test("accepted previous-step tools are executed once and never replayed by a later safe native request retry", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, rateLimit: { ...immediate, maxRetries: 1 } } } });
  try {
    let tools = 0;
    fixture.ctx.on("tools/execute", async (execution, next) => { if (execution.agent?.session.header.origin === "subagent") tools++; return next(); });
    fixture.adapter.streamChunks = async function* (): AsyncIterable<StreamChunk> {
      if (fixture.adapter.calls.length === 1) {
        yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId("completed-prior-read"), name: "read", arguments: "{}" } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else if (fixture.adapter.calls.length === 2) throw rateFailure();
      else {
        yield { type: "block-end", index: 0, block: { type: "text", text: "complete after safe retry" } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    };
    const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
    assert.equal(fixture.adapter.calls.length, 3); assert.equal(tools, 1);
    assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "tool/call").length, 1);
    assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "tool/result").length, 1);
    assert.deepEqual(inputSources(agent), ["agent-message"]);
  } finally { await fixture.dispose(); }
});

test("a later unavailable failure cannot reopen startup admission after a successful native attempt", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, fallbackRoutes: [backup] } } });
  try {
    const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
    fixture.adapter.beforeStream = async () => { throw new LlmError("late exact route absence", "UNKNOWN_MODEL"); };
    await runFixtureTurn(agent);
    assert.deepEqual(fixture.adapter.calls.map(({ model }) => model), [primary.model, primary.model]);
    assert.deepEqual(headerRoutes(agent), [primary]);
  } finally { await fixture.dispose(); }
});

test("bounded server Retry-After delay spends the total budget and cannot be bypassed by native always", async () => {
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary, rateLimit: {
    initialDelayMs: 0, maxDelayMs: 5, maxTotalDelayMs: 5, maxRetries: 10 } } } });
  try {
    let hostCalls = 0;
    fixture.ctx.on("agent/request-finish", async ({ reason }, next) => { if (reason.kind !== "error") return next(); hostCalls++; return { kind: "retry" }; });
    fixture.adapter.beforeStream = async () => { throw new LlmError("bounded server minimum", "RATE_LIMIT", { status: 429, providerRetryAfterMs: 3 }); };
    const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
    assert.equal(fixture.adapter.calls.length, 2); assert.equal(hostCalls, 0);
    const runtime = (fixture.ctx as unknown as DshContext).get!<DsmmProfileRuntime>("dsmmProfileRuntime")!;
    const admission = runtime.getSettings.admission!(agent as unknown as DshAgent);
    const state = roleRouteRuntimeState(agent as unknown as DshAgent, admission.settings, "dsmm-reviewer", admission);
    assert.equal(state.totalDelayMs, 3); assert.equal(state.retries, 1); assert.equal(state.rateLimitFailures, 2);
  } finally { await fixture.dispose(); }
});

test("RATE_LIMIT cannot change provider mid-step; preflight can lock a secondary channel with its own bounded retries", async () => {
  const secondaryRoute = { provider: "fixture-secondary-channel", model: "secondary-route", reasoningEffort: "low" };
  const fixture = await nativeRoutingFixture({ roleRouting: { "dsmm-reviewer": { primary,
    fallbackRoutes: [secondaryRoute, primary, { ...secondaryRoute, model: "must-not-reach", reasoningEffort: "high" }],
    strategy: "rate-limit-fallback", rateLimit: { ...immediate, maxRetries: 1, switchAfterRateLimits: 2, maxSwitches: 1 }
  } } });
  try {
    const secondaryAdapter = new RoutingFixtureAdapter();
    fixture.ctx.get("llm")!.registerAdapter([secondaryRoute.provider], secondaryAdapter);
    secondaryAdapter.rateLimitModels.add(secondaryRoute.model);
    let tools = 0;
    fixture.ctx.on("tools/execute", async (execution, next) => { if (execution.agent?.session.header.origin === "subagent") tools++; return next(); });
    fixture.adapter.streamChunks = async function* (): AsyncIterable<StreamChunk> {
      if (fixture.adapter.calls.length === 1) {
        yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId("cross-channel-prior-read"), name: "read", arguments: "{}" } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else throw rateFailure();
    };
    const agent = await fixture.createAuxiliary("dsmm-reviewer"); await runFixtureTurn(agent);
    const routes = (adapter: RoutingFixtureAdapter) => adapter.calls.map(({ provider, model, reasoningEffort }) => ({ provider, model, reasoningEffort }));
    assert.deepEqual(routes(fixture.adapter), [primary, primary, primary]);
    assert.deepEqual(routes(secondaryAdapter), []);
    assert.deepEqual(headerRoutes(agent), [primary]);
    assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "assistant/attempt").length, 2);
    assert.equal(agent.session.snapshotEvents().some((event) => event.type === "turn/end" && event.data.reason.kind === "error"), true);
    fixture.adapter.streamChunks = undefined;
    await runFixtureTurn(agent);
    assert.deepEqual(routes(fixture.adapter), Array(4).fill(primary));
    assert.deepEqual(headerRoutes(agent), [primary]);
    fixture.adapter.unavailableModels.add(primary.model);
    const secondary = await fixture.createAuxiliary("dsmm-reviewer");
    await runFixtureTurn(secondary);
    assert.deepEqual(routes(secondaryAdapter), [secondaryRoute, secondaryRoute]);
    assert.equal(secondary.session.snapshotEvents().filter(event => event.type === "assistant/attempt").length, 2);
    secondaryAdapter.rateLimitModels.clear();
    fixture.adapter.unavailableModels.clear();
    await runFixtureTurn(secondary);
    assert.deepEqual(routes(fixture.adapter), Array(4).fill(primary), "the admitted secondary channel never wraps back to primary");
    assert.deepEqual(routes(secondaryAdapter), [secondaryRoute, secondaryRoute, secondaryRoute]);
    assert.deepEqual(headerRoutes(secondary), [secondaryRoute]);
    assert.equal(secondary.session.snapshotEvents().filter(event => event.type === "turn/end").at(-1)?.data.reason.kind, "completed");
    assert.equal([...agent.session.snapshotEvents()].reverse().find((event) => event.type === "turn/end")?.data.reason.kind, "completed");
    assert.equal(tools, 1);
    assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "tool/call").length, 1);
    assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "tool/result").length, 1);
  } finally { await fixture.dispose(); }
});
