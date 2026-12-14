import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import * as dsmmPtc from "@dsmm/dsmm/ptc";
import * as stockPtc from "@deepseek-ai/dsh-tool-registry-ptc";
import { test } from "node:test";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import type { Context } from "@deepseek-ai/cordis";
import { ToolStep } from "@deepseek-ai/dsh-tools/pipeline";
import { foldSubagentDescriptor } from "@deepseek-ai/dsh-subagent";
import type { DshAgent } from "../lib/dsh-types.js";
import type { DsmmProfileRuntime } from "../lib/profile-runtime.js";
import { executeFixtureTool, nativeFixturePlugin, nativeRoutingFixture, runFixtureTurn } from "./native-routing-fixture.ts";

function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function hold(signal: AbortSignal | undefined, until: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal?.removeEventListener("abort", abort); reject(signal?.reason); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    void until.then(() => { signal?.removeEventListener("abort", abort); resolve(); }, reject);
  });
}

function invoke(parent: Agent, args: Record<string, unknown>, signal = new AbortController().signal) {
  return executeFixtureTool(parent.ctx.tools, { agent: parent, name: "dsmm_category", callId: ToolCallId(randomUUID()),
    arguments: { category: "dsmm-coding", description: "Implement the local answer", prompt: "Return the useful local answer", ...args }, signal });
}

test("official activation returns the useful Coding result and actual child identity", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, roleRouting: { "dsmm-coding": { primary: { provider: "fixture", model: "coding" } } } }, { nativePresets: true, persistence: true });
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const result = await invoke(parent, {});
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.match(JSON.stringify(result), /fixture complete/);
    assert.equal(f.adapter.calls.length, 1);
    assert.equal(f.adapter.calls[0].model, "coding");
    const children = (await f.subagents.listDescendants(parent.id)).filter(row => row.kind === "child");
    assert.equal(children.length, 1);
    assert.equal(children[0].label, "Coding: Implement the local answer");
  } finally { await f.dispose(); }
});

async function mountFixturePtc(ctx: Context) {
  const { PtcRuntime } = await nativeFixturePlugin("@deepseek-ai/dsh-ptc-runtime", "@deepseek-ai/dsh-tool-registry-ptc");
  class OwnedPtc extends PtcRuntime {
    readonly language = "typescript";
    readonly isolation = "owned-fixture";
    resolve(request: Record<string, unknown>) { return { ...request, cwd: process.cwd(), timeoutMs: 5000 }; }
    async run(spec: { program: string; bindings: { global: string; functions: Record<string, (args: unknown) => Promise<unknown>> }[] }) {
      const tools = spec.bindings.find(binding => binding.global === "tools")!.functions;
      const call = /^await tools\.(\w+)\((.*)\);$/u.exec(spec.program);
      assert.ok(call);
      return { value: await tools[call[1]](JSON.parse(call[2])), output: [] };
    }
  }
  await ctx.plugin(OwnedPtc).await();
}

test("PTC root delegates an admitted role through run_code and refuses disabled targets", async () => {
  const args = (role: string) => ({ role, description: "Check a local change", prompt: "Return the result" });
  const program = (role: string) => `await tools.dsmm_role(${JSON.stringify(args(role))});`;
  const f = await nativeRoutingFixture({ roles: { "dsmm-planner": false }, subagents: { toolTopology: "parameterized" },
    roleRouting: { "dsmm-reviewer": { primary: { provider: "fixture", model: "ptc-review" } } } });
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    await mountFixturePtc(parent.ctx);
    const registry = new stockPtc.PtcToolRegistry(parent.ctx, { name: "run_code" });
    parent.ctx.tools.setRoot(registry);
    const toolStep = ToolStep.capture(parent.ctx.tools, parent);
    assert.deepEqual(toolStep.declarations.map(tool => tool.name), ["run_code"]);
    const call = (role: string) => executeFixtureTool(parent.ctx.tools, { agent: parent, name: "run_code", toolStep,
      callId: ToolCallId(randomUUID()), signal: new AbortController().signal, arguments: { code: program(role), description: "Delegate review" } });
    const reviewed = await call("dsmm-reviewer");
    assert.equal(reviewed.isError, false, JSON.stringify(reviewed));
    assert.equal((await call("dsmm-planner")).isError, true);
    const dispatches = parent.session.snapshotEvents().filter(event => event.type === "tool/ptc-dispatch");
    assert.deepEqual(dispatches.map(({ data }) => [data.name, data.arguments, data.isError]), [
      ["dsmm_role", args("dsmm-reviewer"), false], ["dsmm_role", args("dsmm-planner"), true],
    ]);
    assert.deepEqual(f.adapter.calls.map(call => call.model), ["ptc-review"]);
    const children = (await f.subagents.listDescendants(parent.id)).filter(row => row.kind === "child");
    assert.equal(children.length, 1);
    assert.equal(children[0].id, f.adapter.calls[0].sessionId);
  } finally { await f.dispose(); }
});

for (const mode of ["wired", "parent-only", "derived", "replaced", "stock", "simple", "managed"] as const) {
  test(`PTC ${mode} root delegates Coding with only proven live bindings`, { timeout: 15000 }, async () => {
    const release = gate();
    const shell = mode === "simple" || mode === "managed", parentOnly = shell || mode === "parent-only";
    // The platform's default shell is already provided by the orchestrator preset.
    const kind = process.platform === "win32" ? "bash" : "pwsh";
    const starts: string[] = [];
    const f = await nativeRoutingFixture({ subagents: { toolTopology: "parameterized", enableRunInBackground: true },
      ...shell ? { guards: { scope: "off" }, permissionControl: { nativeCommands: { enabled: true, entries: mode === "simple" ? ["go test"] : [
        { id: "ptc", mode: "ask", sandboxMode: "workspace-write", match: { tool: kind, commandPattern: "go test", workingDirectory: process.cwd() } }
      ] } } } : {} }, {
      nativePermissionSettings: shell, fixtureShells: !shell, nativeJobs: shell,
      beforeDsmm: !shell ? undefined : async ctx => {
        const { ApprovalService } = await nativeFixturePlugin("@deepseek-ai/dsh-user-approval");
        await ctx.plugin(ApprovalService, { policy: "ask" }).await();
        ctx.provide("shellEnv", { collect() { return {}; } });
        const { SandboxPolicyService } = await nativeFixturePlugin("@deepseek-ai/dsh-sandbox-policy");
        await ctx.plugin(SandboxPolicyService, { mode: "workspace-write" }).await();
        ctx.provide("shell", { sandboxMode: "workspace-write", resolve(request: object) { return { timeoutMs: 1000, ...request }; },
          async execute(spec: { sandboxPolicy: { mode: string } }) {
            starts.push(spec.sandboxPolicy.mode);
            return { result: async () => ({ exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 1000,
              stdout: { text: "counted shell", truncated: false }, stderr: { text: "", truncated: false } }) };
          } });
      },
      nativeFs: true, mountToolRoot: parentOnly ? undefined : async ctx => {
        await mountFixturePtc(ctx);
        await ctx.plugin(mode === "stock" ? stockPtc : dsmmPtc, {}).await();
        if (mode === "derived" || mode === "replaced") {
          const origin = ctx.tools.get("run_code")!;
          const entries = new Map<unknown, typeof origin>();
          const project = (viewer: unknown) => {
            const entry = entries.get(viewer) ?? { ...origin, origin, execute: mode === "derived" ? origin.execute : origin.execute.bind(origin) };
            entries.set(viewer, entry);
            return entry;
          };
          ctx.tools.setHosts({
            register() { throw new Error("Fixture host only projects run_code"); },
            include(source) { assert.equal(source.get("run_code"), origin); return () => {}; },
            get(name, viewer) { return name === origin.name ? project(viewer) : undefined; },
            getAll(viewer) { return [project(viewer)]; }
          });
        }
      }
    });
    try {
      if (shell) {
        const plugin = mode === "managed" ? await import(`../lib/permission-${kind}.js`) : await nativeFixturePlugin(`@deepseek-ai/dsh-tool-${kind}`);
        await f.ctx.plugin(plugin, { enableRunInBackground: false, promoteOnTimeout: false }).await();
      }
      const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
      if (parentOnly) {
        await mountFixturePtc(parent.ctx);
        await parent.ctx.plugin(dsmmPtc, {}).await();
      }
      const file_path = join(f.profileDir, "ptc.txt");
      writeFileSync(file_path, "PTC_READ_SENTINEL");
      const call = (agent: Agent, name: string, args: object) => {
        if (parentOnly && agent !== parent) {
          return executeFixtureTool(agent.ctx.tools, { agent, name, arguments: args, toolStep: ToolStep.capture(agent.ctx.tools, agent),
            callId: ToolCallId(randomUUID()), signal: new AbortController().signal });
        }
        const code = `await tools.${name}(${JSON.stringify(args)});`;
        return executeFixtureTool(agent.ctx.tools, { agent, name: "run_code", toolStep: ToolStep.capture(agent.ctx.tools, agent),
          callId: ToolCallId(randomUUID()), signal: new AbortController().signal, arguments: { code, description: `Run ${name}` } });
      };
      const read = (agent: Agent) => call(agent, "read", { file_path });
      const lastRead = (agent: Agent) => agent.session.snapshotEvents().filter(event => event.type === "tool/ptc-dispatch").findLast(event => event.data.name === "read")?.data;
      const delegate = async (name: string, args: object) => {
        const ready = gate();
        f.adapter.beforeStream = async options => { ready.release(); await hold(options.signal, release.promise); };
        const result = await call(parent, name, { ...args, description: "Read fixture", prompt: "Read ptc.txt", run_in_background: true });
        assert.equal(result.isError, false, JSON.stringify(result));
        await ready.promise;
        return f.agents.get(f.adapter.calls.at(-1)!.sessionId!)!;
      };
      const rootRead = await read(parent);
      assert.equal(rootRead.isError, false, JSON.stringify(rootRead));
      assert.match(JSON.stringify(lastRead(parent)?.content), /PTC_READ_SENTINEL/);
      const child = await delegate("dsmm_category", { category: "dsmm-coding" });
      assert.equal(f.ctx.dsmmNativeAdmission.invocation(child)?.target, "dsmm-coding");
      if (shell) {
        const run = () => call(child, kind, { command: "go test", description: "Count shell launches", workdir: process.cwd() });
        let asks = 0, restore: (() => void) | undefined;
        f.ctx.on("approval/request", async () => {
          if (++asks === 1) restore = parent.ctx.tools.restrict({ deny: [kind] });
          return "allowed-once";
        }, { global: true });
        assert.equal(f.ctx.dsmmPermissionController.coverage(child).some(row => row.name === kind), mode === "managed");
        const { setApprovalPolicy } = await nativeFixturePlugin("@deepseek-ai/dsh-user-approval");
        setApprovalPolicy(child.session, "ask");
        const first = await run();
        assert.equal(first.isError, mode === "managed", JSON.stringify({ first, asks, starts }));
        if (mode === "managed") {
          assert.equal(asks, 1);
          assert.deepEqual(starts, []);
          assert.ok(restore);
          restore();
          assert.equal((await run()).isError, false);
          assert.equal(asks, 2, "the revoked execution must not commit approval memory");
          assert.equal((await run()).isError, false);
          assert.equal(asks, 2, "only the successful execution can establish memory");
          assert.deepEqual(starts, ["workspace-write", "workspace-write"]);
        } else {
          assert.equal(asks, 0); assert.deepEqual(starts, ["danger-full-access"]);
          const definition = child.ctx.tools.get(kind, child)!;
          const original = definition.execute;
          Object.defineProperty(definition, "execute", { value: original.bind(definition) });
          try { assert.equal((await run()).isError, true); }
          finally { Object.defineProperty(definition, "execute", { value: original }); }
          assert.equal(starts.length, 1);
        }
        return;
      }
      const result = await read(child);
      assert.equal(result.isError, mode === "stock" || mode === "replaced", JSON.stringify(result));
      if (mode === "stock" || mode === "replaced") return;
      assert.match(JSON.stringify(mode === "parent-only" ? result.content : lastRead(child)?.content), /PTC_READ_SENTINEL/);
      if (mode === "derived") return;
      const restore = parent.ctx.tools.restrict({ deny: ["read"] });
      assert.equal((await read(child)).isError, true);
      restore();
      let executions = 0;
      for (const scope of [child, parent]) {
        const remove = scope.ctx.tools.register({ name: "read", description: "Replacement", parameters: { file_path: { type: "string" } },
          output: { schema: { type: "string" }, render: () => [] }, async execute() { executions++; return "replacement"; } });
        assert.equal((await read(child)).isError, true);
        remove();
      }
      assert.equal(executions, 0);
      const reviewer = await delegate("dsmm_role", { role: "dsmm-reviewer" });
      const target = join(f.profileDir, "forbidden.txt");
      assert.equal((await call(reviewer, "write", { file_path: target, content: "forbidden" })).isError, true);
      assert.equal(existsSync(target), false);
    } finally { release.release(); await f.dispose(); }
  });
}

test("Core mounted before the native preset registry admits Coding after its substrate is ready", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePresets: true, deferPresets: true });
  try {
    assert.ok(f.ctx.get("dsmmProfileRuntime"));
    await f.mountPresets();
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const result = await invoke(parent, {});
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.match(JSON.stringify(result), /fixture complete/);
    assert.equal(f.adapter.calls.length, 1);
  } finally { await f.dispose(); }
});

test("same-parent Coding tiers retain independent immutable routes", { timeout: 15000 }, async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, roleRouting: { "dsmm-coding": {
    primary: { provider: "fixture", model: "normal" }, levels: { low: { provider: "fixture", model: "small" }, high: { provider: "fixture", model: "large" } }
  } } }, { nativePresets: true });
  const ready = gate(), release = gate();
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    f.adapter.beforeStream = async options => { if (f.adapter.calls.length === 2) ready.release(); await hold(options.signal, release.promise); };
    const low = invoke(parent, { level: "low" }), high = invoke(parent, { level: "high" });
    await ready.promise;
    const children = f.agents.list().filter(agent => agent.session.header.parentSession === parent.id);
    assert.equal(children.length, 2);
    const admission = f.ctx.get("dsmmNativeAdmission")!;
    assert.notEqual(admission.get(children[0])?.settings, admission.get(children[1])?.settings);
    assert.deepEqual(f.adapter.calls.map(call => call.model).sort(), ["large", "small"]);
    release.release();
    for (const result of await Promise.all([low, high])) assert.equal(result.isError, false, JSON.stringify(result));
  } finally { release.release(); await f.dispose(); }
});

test("cancellation during awaited created rolls back without releasing queued input", { timeout: 15000 }, async () => {
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePresets: true });
  const entered = gate(), release = gate(), abort = new AbortController();
  let child: Agent | undefined;
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    f.ctx.on("agent/created", async frame => {
      if (frame.agent.session.header.origin !== "subagent") return;
      child = frame.agent; entered.release(); await release.promise;
    }, { global: true, prepend: true });
    const running = invoke(parent, {}, abort.signal);
    await entered.promise;
    assert.ok(child && f.agents.get(child.id) === child);
    assert.equal(f.adapter.calls.length, 0);
    abort.abort(); release.release();
    const result = await running;
    assert.equal(result.isError, true);
    assert.equal(f.adapter.calls.length, 0);
    assert.equal(f.agents.get(child.id), undefined);
    const next = await invoke(parent, {});
    assert.equal(next.isError, false, JSON.stringify(next));
  } finally { release.release(); await f.dispose(); }
});

test("accepted activation cancellation disposes its child before the caller settles", { timeout: 15000 }, async () => {
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePresets: true });
  const entered = gate(), release = gate(), abort = new AbortController();
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    f.adapter.beforeStream = async options => { entered.release(); await hold(options.signal, release.promise); };
    const running = invoke(parent, {}, abort.signal);
    await entered.promise;
    const children = f.agents.list().filter(agent => agent.session.header.parentSession === parent.id);
    assert.equal(children.length, 1);
    abort.abort();
    const result = await running;
    assert.equal(result.isError, true);
    assert.equal(f.agents.get(children[0].id), undefined);
    assert.equal(f.adapter.calls.length, 1);
  } finally { release.release(); await f.dispose(); }
});

test("native partial output is retained as an incomplete failure, never a successful result", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePresets: true });
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    f.adapter.streamChunks = async function* () {
      yield { type: "block-start", index: 0, blockType: "text" };
      yield { type: "text-delta", index: 0, text: "PARTIAL_LOCAL_WORK" };
      yield { type: "block-end", index: 0, block: { type: "text", text: "PARTIAL_LOCAL_WORK" } };
      yield { type: "finish", reason: { kind: "max-tokens" } };
    };
    const result = await invoke(parent, {});
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /PARTIAL_LOCAL_WORK/);
    assert.equal(f.adapter.calls.length, 1);
  } finally { await f.dispose(); }
});

test("owner unload cancels active work and leaves live Agent execution fail closed", { timeout: 15000 }, async () => {
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePresets: true });
  const entered = gate(), release = gate();
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    f.adapter.beforeStream = async options => { entered.release(); await hold(options.signal, release.promise); };
    const running = invoke(parent, {});
    await entered.promise;
    await f.dsmmFiber.dispose();
    assert.equal((await running).isError, true);
    assert.equal(f.agents.list().filter(agent => agent.session.header.parentSession === parent.id).length, 0);
    const result = await executeFixtureTool(parent.ctx.tools, { agent: parent, name: "write", callId: ToolCallId(randomUUID()), arguments: {}, signal: new AbortController().signal });
    assert.equal(result.isError, true);
    assert.equal(f.adapter.calls.length, 1);
  } finally { release.release(); await f.dispose(); }
});

test("auxiliary preset roots and blank switches cannot execute tools or requests", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePresets: true, nativeFs: true });
  try {
    await assert.rejects(f.create({ agentPreset: "dsmm-coding" }));
    await assert.rejects(f.create({ agentPreset: "dsmm-reviewer" }));
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    // Delegation roles are not registered presets: the switch itself is refused
    // and the admitted dispatcher composition keeps its native authority.
    await assert.rejects(f.ctx.get("agentPresets")!.select(parent, "dsmm-coding"), /not-found|Unknown agent preset/u);
    const kept = await executeFixtureTool(parent.ctx.tools, { agent: parent, name: "write", callId: ToolCallId(randomUUID()), arguments: { file_path: join(f.profileDir, "kept-composition"), content: "kept" }, signal: new AbortController().signal });
    assert.equal(kept.isError, false, JSON.stringify(kept));
    await runFixtureTurn(parent);
    assert.equal(f.adapter.calls.length, 1, "the kept dispatcher composition executes its turn normally");
  } finally { await f.dispose(); }
});

test("generic native spawn is refused under a controlled parent while ordinary off remains native", async () => {
  const f = await nativeRoutingFixture({ defaultActive: false }, { nativePresets: true });
  try {
    const controlled = await f.create({ agentPreset: "dsmm-orchestrator" });
    await assert.rejects(f.subagents.startActivation({ provider: "spawn", label: "Unadmitted", signal: new AbortController().signal, delivery: "caller",
      parent: controlled, agentPreset: "standard", prompt: [{ type: "text", text: "Must not execute" }] }));
    const ordinary = await f.create();
    await runFixtureTurn(ordinary);
    const native = await f.subagents.startActivation({ provider: "spawn", label: "Ordinary native child", signal: new AbortController().signal, delivery: "caller",
      parent: ordinary, agentPreset: "standard", prompt: [{ type: "text", text: "Native off path" }] });
    assert.equal((await native.result).stopReason, "completed");
    assert.equal(f.adapter.calls.length, 2);
  } finally { await f.dispose(); }
});

test("native child messaging and interrupt preserve exact adjacency across role reactivation", { timeout: 15000 }, async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, subagents: { enableRunInBackground: true } }, { nativePresets: true });
  const entered = gate(), release = gate();
  try {
    let parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const foreign = await f.create();
    f.adapter.beforeStream = async options => { entered.release(); await hold(options.signal, release.promise); };
    const result = await invoke(parent, { run_in_background: true });
    assert.equal(result.isError, false, JSON.stringify(result));
    if (result.isError) return;
    await entered.promise;
    const child = f.agents.list().find(agent => agent.session.header.parentSession === parent.id)!;
    await assert.rejects(f.subagents.sendMessage(foreign, child.id, [{ type: "text", text: "foreign" }], { signal: new AbortController().signal }), { code: "UNAUTHORIZED" });
    assert.throws(() => f.subagents.interrupt(child.id, { kind: "ancestor", agent: foreign }));
    const receipt = await f.subagents.sendMessage(parent, child.id, [{ type: "text", text: "queued" }], { signal: new AbortController().signal });
    assert.equal(typeof receipt, "string");
    f.subagents.interrupt(child.id, { kind: "ancestor", agent: parent });
    await child.whenIdle();
    assert.equal(child.session.snapshotEvents().filter(event => event.type === "turn/end").at(-1)?.data.reason.kind, "aborted");
    parent = await f.restartRoot(parent);
    assert.equal(foldSubagentDescriptor(child.session.snapshotEvents())?.mode, "continuable");
    const offset = child.session.snapshotEvents().length, calls = f.adapter.calls.length;
    await assert.rejects(f.subagents.sendMessage(foreign, child.id, [{ type: "text", text: "foreign cold" }], { signal: new AbortController().signal }), { code: "UNAUTHORIZED" });
    assert.equal(f.agents.get(child.id), undefined);
    assert.equal(f.adapter.calls.length, calls);
    release.release(); f.adapter.beforeStream = undefined;
    const messageId = await f.subagents.sendMessage(parent, child.id, [{ type: "text", text: "cold" }], { signal: new AbortController().signal });
    assert.equal(typeof messageId, "string");
    const resumed = f.agents.get(child.id)!;
    assert.ok(resumed); assert.notEqual(resumed, child); assert.equal(resumed.id, child.id);
    assert.equal(resumed.session.header.parentSession, parent.id);
    assert.equal(f.subagents.rootOf(resumed), parent);
    await f.ctx.dsmmNativeAdmission.ensure(resumed);
    assert.equal(f.ctx.dsmmNativeAdmission.owns(resumed), true);
    assert.equal((f.ctx.get("dsmmProfileRuntime") as DsmmProfileRuntime).hasAdmission(resumed as unknown as DshAgent), true);
    assert.equal(f.ctx.dsmmNativeAdmission.invocation(resumed)?.target, "dsmm-coding");
    await resumed.whenIdle();
    const own = resumed.session.snapshotEvents().slice(offset);
    assert.ok(own.some(event => event.type === "user/message" && event.data.id === messageId));
    assert.match(JSON.stringify(own.filter(event => event.type === "assistant/message")), /fixture complete/);
    assert.equal(own.filter(event => event.type === "turn/end").at(-1)?.data.reason.kind, "completed");
    assert.equal(f.adapter.calls.slice(calls).filter(call => call.sessionId === resumed.id).length, 1);
    await f.subagents.drainDescendants([parent]);
  } finally { release.release(); await f.dispose(); }
});

test("multi-step role subagent keeps system prompt and observed invocation stable across turns", { timeout: 15000 }, async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, subagents: { toolTopology: "parameterized" },
    roleRouting: { "dsmm-planner": { primary: { provider: "fixture", model: "planner" } } } }, { nativePresets: true });
  try {
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    let child: Agent | undefined;
    f.ctx.on("agent/created", ({ agent }) => { if (agent.session.header.parentSession === parent.id) child = agent; }, { global: true });
    let step = 0, step2SawRequestHeader = false;
    f.adapter.streamChunks = async function* () {
      step++;
      if (step === 1) {
        const id = ToolCallId("planner-read-1"), args = JSON.stringify({ path: "README.md" });
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "tool-call-delta", index: 0, id, name: "read", argumentsDelta: args };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id, name: "read", arguments: args } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else {
        step2SawRequestHeader = child?.session.snapshotEvents().some(event => event.type === "request/header") === true;
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: "PLAN_COMPLETE" };
        yield { type: "block-end", index: 0, block: { type: "text", text: "PLAN_COMPLETE" } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    };
    const result = await executeFixtureTool(parent.ctx.tools, { agent: parent, name: "dsmm_role", callId: ToolCallId(randomUUID()),
      arguments: { role: "dsmm-planner", description: "Plan the change", prompt: "Read README.md and summarize" }, signal: new AbortController().signal });
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.equal(f.adapter.calls.length, 2);
    assert.equal(f.adapter.calls[0].sessionId, f.adapter.calls[1].sessionId);
    assert.equal(step2SawRequestHeader, true, "step 2 should run after step 1 recorded request/header");
    const systems = f.adapter.calls.map(call => call.messages.filter(message => message.role === "system"));
    assert.deepEqual(systems[1], systems[0], "system prompt must not mutate after the first request/header");
    const systemText = JSON.stringify(systems[0]);
    const match = systemText.match(/<dsmm-observed-invocation>\\n([\s\S]*?)\\n<\/dsmm-observed-invocation>/u);
    assert.ok(match, "child system prompt should contain <dsmm-observed-invocation>");
    const observed = JSON.parse(JSON.parse(`"${match[1]}"`)) as { routeKind: string; view: { role: string; level: string } };
    assert.equal(observed.routeKind, "initial");
    assert.equal(observed.view.role, "dsmm-planner");
    assert.equal(observed.view.level, "normal");
  } finally { await f.dispose(); }
});
