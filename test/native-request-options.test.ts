import assert from "node:assert/strict";
import { test } from "node:test";
import { ReasoningEffortId, ToolCallId } from "@deepseek-ai/dsh-llm";
import * as subagent from "@deepseek-ai/dsh-subagent";
import { executeFixtureTool, nativeRoutingFixture } from "./native-routing-fixture.ts";

test("foreground delegation inherits the current selection before the parent requests it and returns output blocks", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, subagents: { allowRouteOverride: true } });
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    parent.model.select({ provider: "fixture", model: "next-selection", reasoningEffort: ReasoningEffortId("max") });
    for (const route of [undefined, { provider: "fixture", model: "explicit-selection" }]) {
      const result = await executeFixtureTool(parent.ctx.tools, { agent: parent, name: "dsmm_category",
        callId: ToolCallId(`foreground-${f.adapter.calls.length}`), signal: new AbortController().signal,
        arguments: { category: "dsmm-quick", description: "Route check", prompt: "Return text", route } });
      assert.equal(result.isError, false, JSON.stringify(result.content));
      assert.deepEqual(result.content, [{ type: "text", text: "fixture complete" }]);
      assert.equal(f.adapter.calls.at(-1)?.model, route?.model ?? "next-selection");
      assert.equal(f.adapter.calls.at(-1)?.reasoningEffort, route ? "high" : "max");
    }
    assert.equal(f.adapter.calls.length, 2);
  } finally { await f.dispose(); }
});

test("official activation enforces depth and consumes exact route and output options", async () => {
  const f = await nativeRoutingFixture({ defaultActive: false }, { nativePresets: true });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  try {
    const parent = await f.create(), signal = new AbortController().signal;
    const request = { parent, agentPreset: "standard", prompt: [{ type: "text" as const, text: "Return an approved result" }],
      agentOptions: { provider: "fixture", model: "request-options", reasoningEffort: ReasoningEffortId("low"), maxTokens: 30 } };
    await assert.rejects(f.subagents.startActivation({ provider: "spawn", label: "Depth bound", delivery: "caller", signal,
      ...request, maxDepth: 0 }), subagent.SubagentDepthError);
    assert.equal(f.adapter.calls.length, 0);
    assert.equal(f.agents.list().length, 1);
    f.adapter.beforeStream = async options => { entered(); options.signal?.addEventListener("abort", release, { once: true }); await held; };
    const name = "STRUCTURED_OUTPUT_TOOL" in subagent ? subagent.STRUCTURED_OUTPUT_TOOL : undefined;
    if (typeof name === "string") f.adapter.streamChunks = async function* () {
      const id = ToolCallId("native-options-structured");
      yield { type: "block-start", index: 0, blockType: "tool-call" };
      yield { type: "tool-call-delta", index: 0, id, name, argumentsDelta: '{"approved":true}' };
      yield { type: "block-end", index: 0, block: { type: "tool-call", id, name, arguments: '{"approved":true}' } };
      yield { type: "finish", reason: { kind: "tool-calls" } };
    };
    const activation = await f.subagents.startActivation({ provider: "spawn", label: "Native options", delivery: "caller", signal,
      ...request, maxDepth: 2, ...(typeof name === "string" ? { outputSchema: { type: "object" as const, properties: { approved: { type: "boolean" as const } }, required: ["approved"], additionalProperties: false as const } } : {}) });
    try {
      await ready;
      const child = f.agents.get(activation.childId)!;
      assert.ok(child);
      assert.equal(f.subagents.rootOf(child), parent);
      assert.equal(child.session.header.delegationDepth, 1);
      assert.equal(f.ctx.agentPresets.composedPreset(child.ctx), "standard");
      const call = f.adapter.calls[0];
      assert.equal(call.model, "request-options");
      assert.equal(call.reasoningEffort, "low");
      assert.equal(call.maxTokens, 30);
      release();
      const result = await activation.result;
      assert.equal(result.stopReason, "completed");
      if (typeof name === "string") assert.deepEqual("structured" in result && result.structured, { approved: true });
      else assert.deepEqual(result.output, [{ type: "text", text: "fixture complete" }]);
    } finally { release(); await activation.dispose(); }
  } finally { release(); await f.dispose(); }
});

test("accepted native activation is owned by its receipt rather than the creation signal", async () => {
  const f = await nativeRoutingFixture({ defaultActive: false }, { nativePresets: true });
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  try {
    const parent = await f.create(), creation = new AbortController();
    f.adapter.beforeStream = async options => { entered(); await new Promise<void>(resolve => {
      if (options.signal?.aborted) resolve(); else options.signal?.addEventListener("abort", () => resolve(), { once: true });
    }); };
    const activation = await f.subagents.startActivation({ provider: "spawn", label: "Receipt lifetime", delivery: "caller", signal: creation.signal,
      parent, agentPreset: "standard", prompt: [{ type: "text", text: "Wait for explicit receipt cancellation" }] });
    try {
      await ready;
      creation.abort();
      assert.equal(f.adapter.calls[0].signal?.aborted, false);
      assert.ok(f.agents.get(activation.childId));
      await activation.dispose();
      assert.equal(f.agents.get(activation.childId), undefined);
      assert.notEqual((await activation.result).stopReason, "completed");
      assert.equal(f.adapter.calls.length, 1);
    } finally { await activation.dispose(); }
  } finally { await f.dispose(); }
});
