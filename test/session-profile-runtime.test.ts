import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { getTraceable, symbols } from "@deepseek-ai/cordis";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import type { ToolRuntime } from "@deepseek-ai/dsh-tools";
import { AgentToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";
import { ApprovalService } from "@deepseek-ai/dsh-user-approval";
import { ReasoningEffortId, ToolCallId } from "@deepseek-ai/dsh-llm";
import { SessionId, SessionLogOffset } from "@deepseek-ai/dsh-session";
import { AgentRegistry } from "@deepseek-ai/dsh-agent";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { SessionRequestId } from "@deepseek-ai/dsh-api-session-controller";
import { SubagentRuntime } from "@deepseek-ai/dsh-subagent";
import type { SubagentActivation, SubagentProvider } from "@deepseek-ai/dsh-subagent";
import type { FixtureSelection as ModelSelectionRef } from "./native-routing-fixture.ts";
import type { DshAgent, DshContext } from "../src/dsh-types.js";
import { createProfileRuntime, DsmmProfileRuntime } from "../src/profile-runtime.js";
import { ProfileStore } from "../src/profile-store.js";
import type { SessionProfileSelectRequest } from "../src/profile-types.js";
import { resolveConfig } from "../src/settings.js";
import { DsmmProfileError } from "../src/profiles.js";
import { DsmmDeploymentConfig } from "../src/deployment-config.js";
import { readDelegationCeiling } from "../src/session-metadata.js";
import { executeFixtureTool, headerRoutes, nativeRoutingFixture as nativeHostFixture, runFixtureTurn, VisionFixtureAdapter } from "./native-routing-fixture.ts";
import { assertFixtureImage, fixturePng } from "./native-controller-fixture.ts";

function nativeRoutingFixture(...[config, options]: Parameters<typeof nativeHostFixture>) {
  return nativeHostFixture(config, { nativePermissionSettings: true, ...options });
}

const route = (model: string) => ({ provider: "fixture", model, reasoningEffort: "high" });
const profile = (id: string, model: string) => JSON.stringify({ version: 1, id, settings: { defaultActive: true,
  roleRouting: { "dsmm-orchestrator": { primary: route(model) }, "dsmm-reviewer": { primary: route(`${model}-review`) } } } });
const structural = (agent: Agent) => agent as unknown as DshAgent;
const identity = (value: object): object => Reflect.get(value, symbols.original) ?? value;
function runtimeOf(f: Awaited<ReturnType<typeof nativeRoutingFixture>>) { return f.ctx.get("dsmmProfileRuntime") as unknown as DsmmProfileRuntime; }
function centralStore(f: Awaited<ReturnType<typeof nativeRoutingFixture>>) {
  return ProfileStore.fromCentral(f.home, f.profileDir, runtimeOf(f).admission().deployment!.entryId);
}
async function request(runtime: DsmmProfileRuntime, agent: Agent, id: string | null, revision?: string): Promise<SessionProfileSelectRequest> {
  const state = await runtime.getSession(structural(agent));
  return { sessionId: agent.id, id, ...(revision === undefined ? {} : { expectedRevision: revision }), expectedSelectionRevision: state.selection.selectionRevision, expectedAdmissionEpoch: state.admissionEpoch };
}
function gate() { let release!: () => void; const promise = new Promise<void>((done) => { release = done; }); return { promise, release }; }
async function hasDeepworkSection(agent: Agent): Promise<boolean> {
  const prompt = agent.ctx.get("agentPresets")!.serviceFor(agent, "systemPrompt") ?? agent.ctx.get("systemPrompt")!;
  return (await prompt.assemble({ scope: agent, agent })).sections.some(section => section.name === "dsmm:deepwork" && section.text.length > 0);
}
async function residentChild(f: Awaited<ReturnType<typeof nativeRoutingFixture>>, parent: Agent) {
  let id: SessionId;
  if (parent.session.header.agentPreset === "standard") {
    const activation = await f.subagents.startActivation({ provider: "spawn", label: "Standard descendant", delivery: "caller",
      parent, agentPreset: "standard", signal: new AbortController().signal, prompt: [{ type: "text", text: "Complete the local fixture" }] });
    assert.equal((await activation.result).stopReason, "completed");
    id = activation.childId;
  } else {
    const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", parent);
    await f.releaseAuxiliary(child);
    id = child.id;
  }
  // An interrupted turn with queued input stays resident after the Host unloads settled activations.
  f.adapter.beforeStream = async options => {
    if (options.sessionId !== id) return;
    const child = f.agents.get(id)!;
    child.steer(createUserMessage({ content: [{ type: "text", text: "Queued continuation" }], source: { kind: "user" } }));
    child.cancel({ kind: "parent" }, { keepInbox: true });
  };
  try {
    await f.subagents.sendMessage(parent, id, [{ type: "text", text: "Resume" }], { signal: new AbortController().signal });
    await f.subagents.waitForTreeWork(f.subagents.rootOf(parent));
    const child = f.agents.get(id);
    assert.ok(child); assert.equal(child.status, "idle");
    return child;
  } finally { f.adapter.beforeStream = undefined; }
}

test("started idle root switches A to B and baseline for actual requests and new delegated routes", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f);
    const a = await runtime.save({ id: "idle-a", content: profile("idle-a", "a-model"), expectedRevision: null });
    const document = JSON.parse(profile("idle-b", "b-model"));
    document.settings.locale = "ja"; document.settings.workflow = { policy: "legacy", reviewCap: 2 };
    const b = await runtime.save({ id: "idle-b", content: JSON.stringify(document), expectedRevision: null });
    await runtime.select({ id: a.id, expectedRevision: a.revision, expectedSelectionRevision: (await runtime.describe()).selectionRevision });
    const agent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const session = agent.session, options = structuredClone(agent.options);
    await runFixtureTurn(agent);
    assert.equal(agent.status, "idle");
    const history = agent.session.snapshotEvents();
    const before = await runtime.getSession(structural(agent));
    assert.equal(before.canApplyOverlay, true);
    const switched = await runtime.selectSession(await request(runtime, agent, b.id, b.revision), structural(agent));
    assert.notEqual(switched.admissionEpoch, before.admissionEpoch);
    assert.equal(agent.session, session); assert.deepEqual(agent.session.snapshotEvents(), history);
    assert.deepEqual(agent.options, options);
    assert.equal((await runtime.describe()).selectedId, a.id);
    await runFixtureTurn(agent);
    assert.match(JSON.stringify(f.adapter.calls.at(-1)?.messages), /reviewCap: 2/u);
    assert.match(JSON.stringify(f.adapter.calls.at(-1)?.messages), /capturedLocale\\":\\"ja/u);
    assert.equal(headerRoutes(agent).at(-1)?.model, "native-default");
    const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", agent);
    await runFixtureTurn(child);
    assert.equal(headerRoutes(child).at(-1)?.model, "b-model-review");
    await f.releaseAuxiliary(child);
    const baseline = await runtime.selectSession(await request(runtime, agent, null), structural(agent));
    assert.equal(baseline.scope, "deployment-baseline");
    await runFixtureTurn(agent);
    assert.equal(await hasDeepworkSection(agent), baseline.deepwork!.active);
    assert.equal(headerRoutes(agent).at(-1)?.model, "native-default");
    const baselineChild = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", agent);
    await runFixtureTurn(baselineChild);
    assert.equal(headerRoutes(baselineChild).at(-1)?.model, "native-default");
    await f.releaseAuxiliary(baselineChild);
  } finally { await f.dispose(); }
});

test("the same cold reviewer follows manual root A, B and baseline without changing its original ceiling", async () => {
  const f = await nativeRoutingFixture({ locale: "en" }, { nativeFs: true });
  try {
    const runtime = runtimeOf(f);
    const document = JSON.parse(profile("cold-a", "a-model"));
    document.settings.roleRouting["dsmm-reviewer"].levels = { high: route("a-high") };
    const a = await runtime.save({ id: "cold-a", content: JSON.stringify(document), expectedRevision: null });
    const b = await runtime.save({ id: "cold-b", content: profile("cold-b", "b-model"), expectedRevision: null });
    await runtime.select({ id: a.id, expectedRevision: a.revision, expectedSelectionRevision: "absent" });
    let root = await f.create({ agentPreset: "dsmm-orchestrator" });
    await runtime.selectSession(await request(runtime, root, a.id, a.revision), structural(root));
    const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", root, { level: "high" });
    await runFixtureTurn(child);
    const ceiling = readDelegationCeiling(child.session);
    assert.equal(ceiling?.level, "high");
    assert.equal(ceiling?.profileId, a.id); assert.equal(ceiling?.readOnly, true);
    await f.releaseAuxiliary(child);
    const probe = join(f.profileDir, "cold-review.txt");
    writeFileSync(probe, "original");
    const observed: (string | null)[] = [];
    f.ctx.on("agent/request", async (frame, next) => {
      if (frame.agent.id === child.id) {
        observed.push(runtime.admission(structural(frame.agent)).profile?.id ?? null);
        assert.deepEqual(readDelegationCeiling(frame.agent.session), ceiling);
        const write = await executeFixtureTool(frame.agent.ctx.tools, { agent: frame.agent, name: "write", arguments: { file_path: probe, content: "changed" },
          callId: ToolCallId(`readonly-${observed.length}`), signal: frame.signal });
        assert.equal(write.isError, true);
      }
      return next();
    }, { global: true });
    for (const choice of [b, null]) {
      await runtime.selectSession(await request(runtime, root, choice?.id ?? null, choice?.revision), structural(root));
      root = await f.restartRoot(root);
      assert.equal(f.agents.get(child.id), undefined);
      await f.subagents.sendMessage(root, child.id, [{ type: "text", text: "Continue review" }], { signal: new AbortController().signal });
      await f.subagents.waitForTreeWork(root); await root.whenIdle();
    }
    assert.deepEqual(observed, [b.id, null]);
    assert.deepEqual(f.adapter.calls.filter(call => call.sessionId === child.id).map(call => call.model), ["a-high", "b-model-review", "native-default"]);
    assert.equal(readFileSync(probe, "utf8"), "original");
  } finally { await f.dispose(); }
});

test("Agent-scope locale rebind changes only the selected root and disposal cannot pollute a foreign root", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, locale: "en" });
  try {
    const runtime = runtimeOf(f), root = await f.create({ agentPreset: "standard" }), foreign = await f.create({ agentPreset: "standard" });
    const foreignAdmission = runtime.admission(structural(foreign));
    const saved = await runtime.save({ id: "locale-ja", expectedRevision: null,
      content: JSON.stringify({ version: 1, id: "locale-ja", settings: { defaultActive: true, locale: "ja" } }) });
    await runtime.selectSession(await request(runtime, root, saved.id, saved.revision), structural(root));
    assert.equal(runtime.admission(structural(root)).settings.locale, "ja");
    assert.equal(runtime.admission(structural(foreign)), foreignAdmission);
    await runFixtureTurn(root); await runFixtureTurn(foreign);
    const rootSystem = JSON.stringify(f.adapter.calls.filter(call => call.sessionId === root.id).at(-1)!.messages.filter(message => message.role === "system"));
    const foreignSystem = JSON.stringify(f.adapter.calls.filter(call => call.sessionId === foreign.id).at(-1)!.messages.filter(message => message.role === "system"));
    assert.match(rootSystem, /capturedLocale\\":\\"ja/u);
    assert.match(foreignSystem, /capturedLocale\\":\\"en/u);
    assert.equal(rootSystem.split("<dsmm-visible-output-language>").length - 1, 1);
    assert.equal(foreignSystem.split("<dsmm-visible-output-language>").length - 1, 1);
    await f.disposeAgent(root);
    await runFixtureTurn(foreign);
    const afterDispose = JSON.stringify(f.adapter.calls.filter(call => call.sessionId === foreign.id).at(-1)!.messages.filter(message => message.role === "system"));
    assert.match(afterDispose, /capturedLocale\\":\\"en/u);
    assert.equal(afterDispose.split("<dsmm-visible-output-language>").length - 1, 1);
  } finally { await f.dispose(); }
});

test("persisted root with a fresh activation epoch switches against its observed disk revision", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f), original = await f.create({ agentPreset: "dsmm-orchestrator" });
    const a = await runtime.save({ id: "restore-a", content: profile("restore-a", "a-model"), expectedRevision: null });
    const document = JSON.parse(profile("restore-b", "b-model")); document.settings.locale = "ja";
    const b = await runtime.save({ id: "restore-b", content: JSON.stringify(document), expectedRevision: null });
    const chosen = await runtime.selectSession(await request(runtime, original, a.id, a.revision), structural(original));
    await runFixtureTurn(original); await f.ctx.sessionPersistence.flush();
    const history = original.session.snapshotEvents(), options = structuredClone(original.options);
    await f.disposeAgent(original);
    const restored = await f.agents.resume({ resumeSessionId: original.id, agentOptions: options,
      async setup(scope) { await f.ctx.agentPresets.mount(scope, original.session.header.agentPreset); } });
    try {
      const agent = restored.agent, before = await runtime.getSession(structural(agent));
      assert.equal(agent.id, original.id); assert.notEqual(before.admissionEpoch, chosen.admissionEpoch);
      assert.equal(before.selection.selectionRevision, chosen.selection.selectionRevision);
      assert.equal(before.canApplyOverlay, true);
      await assert.rejects(runtime.selectSession({ ...await request(runtime, agent, b.id, b.revision), expectedAdmissionEpoch: chosen.admissionEpoch }, structural(agent)), { code: "conflict" });
      const selected = await runtime.selectSession(await request(runtime, agent, b.id, b.revision), structural(agent));
      assert.notEqual(selected.admissionEpoch, before.admissionEpoch);
      assert.deepEqual(agent.session.snapshotEvents().slice(0, history.length), history);
      await runFixtureTurn(agent);
      assert.match(JSON.stringify(f.adapter.calls.at(-1)!.messages.filter(message => message.role === "system")), /capturedLocale\\":\\"ja/u);
      assert.equal(headerRoutes(agent).at(-1)?.model, "native-default");
      const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", agent);
      await runFixtureTurn(child); assert.equal(headerRoutes(child).at(-1)?.model, "b-model-review");
      await f.releaseAuxiliary(child);
    } finally { await restored.dispose(); }
  } finally { await f.dispose(); }
});

test("successful idle publication clears command memory only for its exact subtree while failed selection retains it", async () => {
  let bodies = 0, asks = 0;
  const counter: Parameters<ToolRuntime["register"]>[0] = {
    name: "pwsh", description: "Counter only, never runs a process", parameters: { command: { type: "string", required: true }, description: { type: "string", required: true } },
    output: { schema: { type: "string" }, render: () => [] }, async execute() { bodies++; return "counted"; },
  };
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePermissionSettings: true, fixtureTools: [counter] });
  try {
    await f.ctx.plugin(ApprovalService, { policy: "ask" }).await();
    f.ctx.on("approval/request", async () => { asks++; return "allowed-once"; }, { global: true });
    const runtime = runtimeOf(f);
    const root = await f.create({ agentPreset: "dsmm-orchestrator" }, undefined, { setup(scope, agent) {
      const tools = scope.get("agentPresets")!.serviceFor(agent, "tools") ?? scope.get("tools")!;
      getTraceable(scope, tools).register(counter);
    } });
    const other = await f.create({ agentPreset: "standard" });
    const probe = async (agent: Agent) => {
      const results: Awaited<ReturnType<typeof executeFixtureTool>>[] = [];
      const remove = f.ctx.on("agent/pre-step", async (frame, next) => {
        if (frame.agent === agent) {
          remove();
          for (let index = 0; index < 2; index++) results.push(await executeFixtureTool(agent.ctx.tools, { agent, name: "pwsh", callId: ToolCallId(`memory-${bodies}-${index}`), signal: frame.signal,
            arguments: { command: "git commit -m counted-not-executed", description: "Counter-only approval" } }));
        }
        return next();
      }, { global: true });
      try { await runFixtureTurn(agent); assert.deepEqual(results.map(result => result.isError), [false, false], JSON.stringify(results)); }
      finally { remove(); }
    };
    await probe(root); await probe(other); assert.equal(asks, 2);
    const document = JSON.parse(profile("memory-invalid", "memory-model"));
    document.settings.subagents = { toolTopology: "parameterized" };
    const invalid = await runtime.save({ id: document.id, content: JSON.stringify(document), expectedRevision: null });
    const register = AgentToolRegistry.prototype.register;
    let failed = false;
    const fault = mock.method(AgentToolRegistry.prototype, "register", function (this: AgentToolRegistry, definition: Parameters<AgentToolRegistry["register"]>[0]) {
      if (definition.name === "dsmm_role") { failed = true; throw new Error("Fixture installation failure"); }
      return register.call(this, definition);
    });
    try {
      await assert.rejects(runtime.selectSession(await request(runtime, root, invalid.id, invalid.revision), structural(root)), { code: "activation" });
      assert.equal(failed, true);
    } finally { fault.mock.restore(); }
    await probe(root); assert.equal(asks, 2, "failed selection must retain valid memory");
    const bodiesBeforeSwitch = bodies;
    const saved = await runtime.save({ id: "memory-b", content: profile("memory-b", "memory-b"), expectedRevision: null });
    await runtime.selectSession(await request(runtime, root, saved.id, saved.revision), structural(root));
    await probe(root); assert.equal(asks, 3); assert.ok(bodies > bodiesBeforeSwitch);
    const bodiesAfterRoot = bodies;
    await probe(other); assert.equal(asks, 3); assert.ok(bodies > bodiesAfterRoot);
  } finally { await f.dispose(); }
});

test("native approval wait and its open turn prevent switching until the actual tool result and driver idle", async () => {
  const entered = gate(), blocked = gate();
  let bodies = 0;
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePermissionSettings: true, fixtureTools: [{
    name: "pwsh", description: "Approval counter, no process", parameters: { command: { type: "string", required: true }, description: { type: "string", required: true } },
    output: { schema: { type: "string" }, render: () => [] }, async execute() { bodies++; return "counted"; },
  }] });
  try {
    await f.ctx.plugin(ApprovalService, { policy: "ask" }).await();
    f.ctx.on("approval/request", async () => { entered.release(); await blocked.promise; return "allowed-once"; }, { global: true });
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "standard" }), choice = await request(runtime, agent, null);
    let result: boolean | undefined;
    const remove = f.ctx.on("agent/pre-step", async (frame, next) => {
      if (frame.agent === agent) {
        remove();
        result = (await executeFixtureTool(agent.ctx.tools, { agent, name: "pwsh", callId: ToolCallId("profile-approval-pending"), signal: frame.signal,
          arguments: { command: "git commit -m counted-not-executed", description: "Counter-only approval" } })).isError === true;
      }
      return next();
    }, { global: true });
    const turn = runFixtureTurn(agent); await entered.promise;
    assert.equal(bodies, 0);
    assert.equal((await runtime.getSession(structural(agent))).applyOverlayUnavailableReason, "busy");
    await assert.rejects(runtime.selectSession(choice, structural(agent)), { code: "busy" });
    blocked.release(); await turn;
    assert.equal(result, false); assert.equal(bodies, 1);
    assert.equal((await runtime.selectSession(choice, structural(agent))).scope, "deployment-baseline");
  } finally { blocked.release(); await f.dispose(); }
});

test("native cold resume and agents.resume persistence windows admit after commit or refuse before publication", async t => {
  for (const entrance of ["cold-resume", "agents-resume"] as const) for (const completion of ["during", "after"] as const) await t.test(`${entrance}-${completion}`, async () => {
    const f = await nativeRoutingFixture({ defaultActive: true, locale: "en" });
    const loading = gate(), allowLoad = gate(), selectingEntered = gate(), allowSelect = gate();
    let load: ReturnType<typeof mock.method> | undefined, store: ReturnType<typeof mock.method> | undefined;
    let resumedHandle: Awaited<ReturnType<typeof f.agents.resume>> | undefined;
    try {
      const runtime = runtimeOf(f), original = await f.create({ agentPreset: "dsmm-orchestrator" });
      const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", original);
      await runFixtureTurn(child); await f.releaseAuxiliary(child);
      const parent = await f.restartRoot(original);
      assert.equal(f.agents.get(child.id), undefined);
      const saved = await runtime.save({ id: "resume-b", expectedRevision: null, content: JSON.stringify({ version: 1, id: "resume-b", settings: {
        defaultActive: true, locale: "ja", roleRouting: { "dsmm-reviewer": { primary: route("resume-b-review") } },
      } }) });
      const choice = await request(runtime, parent, saved.id, saved.revision);
      const persistence = f.ctx.sessionPersistence, open = persistence.open.bind(persistence);
      load = mock.method(persistence, "open", async (...args: Parameters<typeof persistence.open>) => {
        if (args[0] === child.id) { loading.release(); await allowLoad.promise; }
        return open(...args);
      });
      const continuation = entrance === "cold-resume"
        ? f.subagents.sendMessage(parent, child.id, [{ type: "text", text: "Cold continuation" }], { signal: new AbortController().signal })
        : f.agents.resume({ resumeSessionId: child.id, agentOptions: child.options,
          async setup(scope, agent) {
            await f.ctx.agentPresets.mount(scope, parent.session.header.agentPreset);
            assert.equal((await executeFixtureTool(scope.tools, { agent, name: "read", arguments: {}, callId: ToolCallId("before-child-admission"), signal: new AbortController().signal })).isError, true,
              "an unpublished native Agent cannot execute before final admission");
          } }).then(handle => { resumedHandle = handle; return handle; });
      const observed = continuation.then(value => ({ value }), error => ({ error }));
      await loading.promise;
      assert.equal(f.agents.get(child.id), undefined, "the public persistence await precedes registry and admission");
      const selectSession = ProfileStore.prototype.selectSession;
      store = mock.method(ProfileStore.prototype, "selectSession", function (this: ProfileStore, ...[request, epoch, validate, commit]: Parameters<ProfileStore["selectSession"]>) {
        return selectSession.call(this, request, epoch, async document => { selectingEntered.release(); await allowSelect.promise; return validate(document); }, commit);
      });
      const selecting = runtime.selectSession(choice, structural(parent));
      await selectingEntered.promise;
      const calls = f.adapter.calls.length;
      const admitted: string[] = [];
      f.ctx.on("agent/request", async (frame, next) => {
        if (frame.agent.id === child.id) {
          admitted.push(runtime.admission(structural(frame.agent)).settings.locale!);
          assert.equal((await executeFixtureTool(frame.agent.ctx.tools, { agent: frame.agent, name: "write", arguments: {}, callId: ToolCallId("cold-readonly"), signal: frame.signal })).isError, true);
        }
        return next();
      }, { global: true });
      if (completion === "after") { allowSelect.release(); await selecting; }
      allowLoad.release();
      const result = await observed;
      if (completion === "during") {
        assert.ok("error" in result);
        assert.equal(f.agents.get(child.id), undefined);
      } else if ("error" in result) throw result.error;
      else if (entrance === "agents-resume") {
        assert.ok(resumedHandle);
        const resumed = resumedHandle.agent;
        assert.throws(() => f.subagents.rootOf(resumed), { code: "UNAUTHORIZED" });
        assert.throws(() => runtime.admission(structural(resumed)), { code: "activation" });
      } else await f.subagents.waitForTreeWork(parent);
      if (completion === "during" || entrance === "agents-resume") {
        assert.deepEqual(admitted, []);
        assert.equal(f.adapter.calls.length, calls);
      } else {
        assert.deepEqual(admitted, ["ja"]);
        assert.equal(f.adapter.calls.filter(call => call.sessionId === child.id).at(-1)?.model, "resume-b-review");
      }
      allowSelect.release();
      const selected = await selecting;
      assert.equal(f.ctx.dsmmNativeAdmission.get(parent)?.epoch, selected.admissionEpoch);
      assert.equal(runtime.admission(structural(parent)).settings.locale, "ja");
    } finally {
      allowLoad.release(); allowSelect.release(); load?.mock.restore(); store?.mock.restore();
      await resumedHandle?.dispose(); await f.dispose();
    }
  });
});

test("ordinary native mode writes survive future-default changes and reopen without model selection", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true });
  try {
    const runtime = runtimeOf(f);
    const ordinary = await f.create({ agentPreset: "standard" });
    const before = await runtime.getSession(structural(ordinary));
    assert.equal(before.deepwork!.active, true); assert.equal(before.deepwork!.explicit, false);
    const toggle = (state: Awaited<ReturnType<DsmmProfileRuntime["getSession"]>>, active: boolean) => ({ sessionId: state.sessionId, active, expectedModeRevision: state.deepwork!.revision, expectedAdmissionEpoch: state.admissionEpoch });
    const nativeChoice = structuredClone(ordinary.options);
    const disabled = await runtime.selectMode(toggle(before, false), structural(ordinary));
    assert.equal(disabled.deepwork!.active, false); assert.equal(disabled.deepwork!.explicit, true); assert.deepEqual(ordinary.options, nativeChoice);
    await runFixtureTurn(ordinary);
    assert.equal(await hasDeepworkSection(ordinary), false);
    assert.equal(headerRoutes(ordinary).at(-1)?.model, "native-default");
    const saved = await runtime.save({ id: "mode-off-default", content: '{"version":1,"id":"mode-off-default","settings":{"defaultActive":false}}', expectedRevision: null });
    await runtime.select({ id: saved.id, expectedRevision: saved.revision, expectedSelectionRevision: (await runtime.describe()).selectionRevision });
    const future = await f.create({ agentPreset: "standard" });
    const futureState = await runtime.getSession(structural(future));
    assert.equal(futureState.deepwork!.active, false); assert.equal(futureState.deepwork!.explicit, false);
    assert.equal(futureState.canApplyOverlay, true); assert.equal(futureState.applyOverlayUnavailableReason, undefined);
    assert.equal((await runtime.getSession(structural(ordinary))).deepwork!.active, false, "existing admission remains immutable");
    const enabled = await runtime.selectMode(toggle(disabled, true), structural(ordinary));
    assert.equal(enabled.deepwork!.active, true); assert.equal(enabled.deepwork!.explicit, true);
    await runFixtureTurn(ordinary);
    assert.equal(await hasDeepworkSection(ordinary), true);
    assert.equal(f.ctx.dsmmNativeAdmission.policy.identity(ordinary).role, undefined);
    assert.equal(headerRoutes(ordinary).at(-1)?.model, "native-default");
    const seed = ordinary.session.snapshotEvents();
    const resumed = await f.create({ agentPreset: "standard" }, undefined, { seed });
    assert.equal((await runtime.getSession(structural(resumed))).deepwork!.active, true);
    assert.equal((await runtime.getSession(structural(resumed))).deepwork!.explicit, true);
    assert.equal(ordinary.session.snapshotEvents().filter((event) => event.type === "model/selection").length, 0);
    const dw = await f.create({ agentPreset: "dsmm-orchestrator" });
    const managed = await runtime.getSession(structural(dw));
    assert.equal(managed.deepwork!.active, true); assert.equal(managed.deepwork!.locked, false);
    const dwOff = await runtime.selectMode(toggle(managed, false), structural(dw));
    assert.equal(dwOff.deepwork!.active, false); assert.equal(dwOff.deepwork!.explicit, true);
    await runFixtureTurn(dw);
    assert.equal(await hasDeepworkSection(dw), false);
  } finally { await f.dispose(); }
});

test("native maintenance race leaves the accepted mode and model unchanged", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true });
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "standard" });
    const structuralAgent = structural(agent), before = await runtime.getSession(structuralAgent);
    const input = { sessionId: before.sessionId, active: false, expectedModeRevision: before.deepwork!.revision, expectedAdmissionEpoch: before.admissionEpoch };
    const barrier = gate(); const maintenance = agent.runMaintenance(() => barrier.promise);
    try { await assert.rejects(runtime.selectMode(input, structuralAgent), { code: "maintenance" }); }
    finally { barrier.release(); await maintenance; }
    assert.deepEqual((await runtime.getSession(structuralAgent)).deepwork, before.deepwork);
    assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "deepwork/mode").length, 0);
  } finally { await f.dispose(); }
});

test("an unscoped root displays its exact captured global profile after the future-root default changes", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f);
    await f.create();
    const a = await runtime.save({ id: "a", content: profile("a", "captured-a"), expectedRevision: null });
    const b = await runtime.save({ id: "b", content: profile("b", "future-b"), expectedRevision: null });
    await runtime.select({ id: "a", expectedRevision: a.revision, expectedSelectionRevision: "absent" });
    const captured = await f.create({ agentPreset: "dsmm-orchestrator" });
    const admission = runtime.admission(structural(captured));
    await runtime.select({ id: "b", expectedRevision: b.revision, expectedSelectionRevision: (await runtime.describe()).selectionRevision });
    const snapshot = await runtime.getSession(structural(captured));
    assert.equal(snapshot.scope, "global-default");
    assert.equal(snapshot.selection.selectionRevision, "absent", "display identity cannot overwrite the actual sidecar CAS state");
    assert.equal(snapshot.admittedSelection?.selectedId, "a");
    assert.equal(snapshot.admittedSelection?.sourceRevision, a.revision);
    assert.equal(snapshot.globalDefault.selectedId, "b");
    assert.deepEqual(snapshot.profileModel, route("captured-a"), "explicit model action metadata comes from the captured admission, not future global B");
    assert.equal(snapshot.admissionEpoch, admission.epoch);
    await runFixtureTurn(captured);
    assert.equal(headerRoutes(captured).at(-1)?.model, "native-default", "profile metadata never implicitly applies a main model");
  } finally { await f.dispose(); }
});

test("profile model metadata follows the admitted ordinary root role without changing native selection or locks", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f);
    const nativeSelection: ModelSelectionRef = { current: { provider: "fixture", model: "native-tab", reasoningEffort: ReasoningEffortId("low") }, assembled: undefined };
    const draft = await runtime.save({ id: "metadata", expectedRevision: null, content: JSON.stringify({ version: 1, id: "metadata", settings: {
      defaultActive: false, roleRouting: {
        "dsmm-orchestrator": { primary: { provider: "fixture", model: "declared-main", reasoningEffort: "max" }, fallbackRoutes: [route("not-the-primary")] },
      },
    } }) });
    await runtime.select({ id: draft.id, expectedRevision: draft.revision, expectedSelectionRevision: (await runtime.describe()).selectionRevision });
    const root = await f.create({ agentPreset: "dsmm-orchestrator" }, nativeSelection);
    const selected = await runtime.getSession(structural(root));
    assert.deepEqual(selected.profileModel, { provider: "fixture", model: "declared-main", reasoningEffort: "max" });
    assert.deepEqual(nativeSelection.current, { provider: "fixture", model: "native-tab", reasoningEffort: "low" });
    await runFixtureTurn(root);
    assert.deepEqual(headerRoutes(root).at(-1), { provider: "fixture", model: "native-tab", reasoningEffort: "low" });
    let resolutions = 0;
    const resolve = f.adapter.resolveModel.bind(f.adapter);
    f.adapter.resolveModel = async (provider, model) => { resolutions++; return resolve(provider, model); };
    const events = JSON.stringify(root.session.snapshotEvents());
    const first = await runtime.getSession(structural(root));
    const next = await runtime.getSession(structural(root));
    assert.deepEqual(first.rolePolicy, next.rolePolicy, "read-only metadata does not reset any route/counter lock");
    assert.deepEqual(first.rolePolicy?.route, { provider: "fixture", model: "native-tab", reasoningEffort: "low" });
    assert.equal(JSON.stringify(root.session.snapshotEvents()), events);
    assert.equal(resolutions, 0, "describe does no LLM preflight or catalog work");
    first.profileModel!.model = "caller-edited-copy";
    assert.equal((await runtime.getSession(structural(root))).profileModel?.model, "declared-main");
    root.session.append("agent-preset/selected", { agentPreset: "dsmm-planner" });
    assert.deepEqual((await runtime.getSession(structural(root))).profileModel, { provider: "fixture", model: "declared-main", reasoningEffort: "max" }, "history labels do not replace the current native role");
    const ordinary = await f.create({ agentPreset: "standard" });
    assert.equal((await runtime.getSession(structural(ordinary))).profileModel, undefined, "inactive non-DW roots do not infer an orchestrator model");
    ordinary.session.append("agent-preset/selected", { agentPreset: "dsmm-planner" });
    const ordinarySnapshot = await runtime.getSession(structural(ordinary));
    assert.equal(ordinarySnapshot.profileModel, undefined, "history labels cannot activate a role on an ordinary native root");
    assert.equal(ordinarySnapshot.deepwork!.active, false);
    ordinary.session.append("deepwork/mode", { active: true });
    const ordinaryActive = await runtime.getSession(structural(ordinary));
    assert.equal(ordinaryActive.deepwork!.active, true);
    assert.equal(ordinaryActive.profileModel, undefined);
    assert.equal(f.ctx.dsmmNativeAdmission.policy.identity(ordinary).role, undefined);
    await runFixtureTurn(ordinary);
    assert.equal(headerRoutes(ordinary).at(-1)?.model, "native-default");
    const noPrimary = await runtime.save({ id: "no-primary", expectedRevision: null, content: JSON.stringify({ version: 1, id: "no-primary", settings: { roleRouting: { "dsmm-orchestrator": { fallbackRoutes: [route("fallback-only")] } } } }) });
    await runtime.select({ id: noPrimary.id, expectedRevision: noPrimary.revision, expectedSelectionRevision: (await runtime.describe()).selectionRevision });
    assert.equal((await runtime.getSession(structural(root))).profileModel?.model, "declared-main", "future defaults cannot replace an immutable admission");
    const future = await f.create({ agentPreset: "dsmm-orchestrator" });
    assert.equal((await runtime.getSession(structural(future))).profileModel, undefined, "fallbacks and actual native routes never become a declared profile primary");
    const noEffort = await runtime.save({ id: "no-effort", expectedRevision: null, content: JSON.stringify({ version: 1, id: "no-effort", settings: { roleRouting: { "dsmm-orchestrator": { primary: { provider: "fixture", model: "declared-main" } } } } }) });
    await runtime.select({ id: noEffort.id, expectedRevision: noEffort.revision, expectedSelectionRevision: (await runtime.describe()).selectionRevision });
    const omittedEffort = await f.create({ agentPreset: "dsmm-orchestrator" });
    assert.deepEqual((await runtime.getSession(structural(omittedEffort))).profileModel, { provider: "fixture", model: "declared-main" }, "omitted effort is not replaced by an adapter default");
    assert.deepEqual(nativeSelection.current, { provider: "fixture", model: "native-tab", reasoningEffort: "low" });
  } finally { await f.dispose(); }
});

test("blank A/B/default choices drive the first native prompt and delegated route without changing future defaults or native model intent", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "standard" });
    const nativeChoice = structuredClone(agent.options), global = await runtime.describe();
    const a = await runtime.save({ id: "a", content: profile("a", "a-model"), expectedRevision: null });
    const document = JSON.parse(profile("b", "b-model"));
    document.settings.locale = "zh-Hans"; document.settings.subagents = { toolTopology: "parameterized" };
    document.settings.workflow = { policy: "legacy", reviewCap: 2 };
    const b = await runtime.save({ id: "b", content: JSON.stringify(document), expectedRevision: null });
    const choose = async (id: string | null, revision?: string) => runtime.selectSession(await request(runtime, agent, id, revision), structural(agent));
    assert.equal((await runtime.getSession(structural(agent))).canApplyOverlay, true);
    assert.equal((await choose(a.id, a.revision)).admittedSelection?.selectedId, "a");
    const selected = await choose(b.id, b.revision);
    assert.equal(selected.admittedSelection?.selectedId, "b");
    assert.equal(selected.admittedSelection?.refreshRequired, undefined);
    assert.equal(selected.deepwork?.active, true);
    await assert.rejects(runtime.selectSession({ ...await request(runtime, agent, b.id, b.revision), expectedSelectionRevision: "absent" }, structural(agent)), { code: "conflict" });
    assert.equal(f.ctx.dsmmNativeAdmission.policy.identity(agent).role, undefined);
    const baseline = await choose(null);
    assert.equal(baseline.scope, "deployment-baseline"); assert.equal(baseline.deepwork?.active, false);
    assert.equal((await choose(b.id, b.revision)).admittedSelection?.selectedId, "b");
    const admitted = runtime.admission(structural(agent));
    assert.equal(f.ctx.get("dsmmNativeAdmission")!.get(agent), admitted);
    assert.equal((await runtime.describe()).selectionRevision, global.selectionRevision);
    assert.deepEqual(agent.options, nativeChoice);
    const skillRegistry = agent.ctx.get("agentPresets")!.serviceFor(agent, "skills") ?? agent.ctx.get("skills")!;
    const skills = await skillRegistry.list({ scope: agent });
    assert.ok(skills.some(skill => skill.name === "brainstorming"));
    await f.ctx.get("agentPresets")!.select(agent, "dsmm-orchestrator");
    await f.ctx.get("dsmmNativeAdmission")!.ensure(agent);
    assert.equal(runtime.admission(structural(agent)), admitted, "blank preset recomposition keeps the accepted current configuration");
    assert.equal(agent.ctx.tools.get("dsmm_role", agent)?.name, "dsmm_role");
    assert.equal(agent.ctx.tools.get("dsmm_reviewer", agent), undefined);
    await runFixtureTurn(agent);
    assert.equal(headerRoutes(agent)[0]?.model, "native-default");
    assert.match(JSON.stringify(f.adapter.calls[0]?.messages), /reviewCap: 2/u);
    assert.match(JSON.stringify(f.adapter.calls[0]?.messages), /zh-Hans/u);
    const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", agent);
    await runFixtureTurn(child);
    assert.equal(headerRoutes(child)[0]?.model, "b-model-review");
    assert.equal(runtime.admission(structural(child)).epoch, admitted.epoch);
    assert.equal(runtime.admission(structural(child)).settings.locale, "zh-Hans");
    await f.releaseAuxiliary(child);
    assert.equal((await runtime.getSession(structural(agent))).canApplyOverlay, true);
    await choose(a.id, a.revision);
    assert.notEqual(runtime.admission(structural(agent)), admitted);
  } finally { await f.dispose(); }
});

test("a blank Profile switch preserves the native vision choice and the first text and image payload", async () => {
  const f = await nativeRoutingFixture({}, { controller: true, adapter: new VisionFixtureAdapter() });
  try {
    const agent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const sessionId = agent.id, controller = f.ctx.sessionController, runtime = runtimeOf(f);
    await controller.selectModel({ sessionId, provider: "fixture", model: "vision" });
    const saved = await runtime.save({ id: "review", content: profile("review", "text"), expectedRevision: null });
    const selected = await runtime.selectSession(await request(runtime, agent, saved.id, saved.revision), structural(agent));
    assert.equal(selected.admittedSelection?.selectedId, saved.id);
    assert.equal(f.adapter.calls.length, 0);
    const text = { type: "text", text: "Review @example.ts\nCompare with the attached image." } as const;
    await controller.prompt({ sessionId, mode: "queue", requestId: crypto.randomUUID() as SessionRequestId,
      content: [text, fixturePng] }, new AbortController().signal);
    await agent.whenIdle();
    assert.deepEqual(f.adapter.calls.map(call => [call.sessionId, call.model]), [[sessionId, "vision"]]);
    const input = await assertFixtureImage(f.ctx.attachments, f.adapter.calls[0]);
    assert.deepEqual(input.content.filter(part => part.type === "text"), [text]);
  } finally { await f.dispose(); }
});

test("blank selection cannot cross a native preset reservation, cancelled request or disposed exact owner", async t => {
  for (const race of ["preset", "cancelled", "disposed"] as const) await t.test(race, async () => {
    const f = await nativeRoutingFixture(), entered = gate(), blocked = gate();
    const original = ProfileStore.prototype.selectSession;
    let interception: ReturnType<typeof mock.method> | undefined;
    try {
      const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "standard" });
      const saved = await runtime.save({ id: "race", content: profile("race", "race-model"), expectedRevision: null });
      const before = runtime.admission(structural(agent)), choice = await request(runtime, agent, saved.id, saved.revision);
      interception = mock.method(ProfileStore.prototype, "selectSession", function (this: ProfileStore, ...[request, epoch, validate, commit]: Parameters<ProfileStore["selectSession"]>) {
        return original.call(this, request, epoch, async document => { entered.release(); await blocked.promise; return validate(document); }, commit);
      });
      const cancellation = new AbortController();
      const selecting = runtime.selectSession(choice, structural(agent), cancellation.signal);
      await entered.promise;
      if (race === "preset") {
        const refused = assert.rejects(selecting, error => error instanceof DsmmProfileError && ["cancelled", "conflict"].includes(error.code));
        await f.ctx.get("agentPresets")!.select(agent, "dsmm-orchestrator");
        blocked.release();
        await refused;
        await f.ctx.get("dsmmNativeAdmission")!.ensure(agent);
        assert.equal(runtime.admission(structural(agent)), before);
        assert.equal((await centralStore(f).loadSessionSelection(agent.id)).admissionEpoch, null);
        assert.equal(f.ctx.get("agentPresets")!.composedPreset(agent.ctx), "dsmm-orchestrator");
        assert.equal((await runtime.getSession(structural(agent))).canApplyOverlay, true);
      } else {
        const refused = assert.rejects(selecting, error => error instanceof DsmmProfileError);
        const disposal = race === "disposed" ? f.disposeAgent(agent) : undefined;
        if (race === "cancelled") cancellation.abort();
        blocked.release(); await refused; await disposal;
        assert.equal((await centralStore(f).loadSessionSelection(agent.id)).admissionEpoch, null);
        if (race !== "disposed") assert.equal(runtime.admission(structural(agent)), before);
      }
    } finally { blocked.release(); interception?.mock.restore(); await f.dispose(); }
  });
});

test("native pre-execute occupancy begins before the admission await and survives downstream failure until result", async () => {
  const blocked = gate();
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "standard" });
    await runFixtureTurn(agent);
    const choice = await request(runtime, agent, null);
    const remove = f.ctx.on("tools/pre-execute", async (exec, next) => {
      if (exec.agent === agent && exec.name === "read") { await blocked.promise; throw new Error("Native pre-execute failure"); }
      return next();
    }, { global: true });
    try {
      const execution = executeFixtureTool(agent.ctx.tools, { agent, name: "read", arguments: {}, callId: ToolCallId("admission-await"), signal: new AbortController().signal });
      await assert.rejects(runtime.selectSession(choice, structural(agent)), error => error instanceof DsmmProfileError && ["busy", "conflict"].includes(error.code));
      blocked.release(); assert.equal((await execution).isError, true);
      assert.equal((await runtime.selectSession(choice, structural(agent))).scope, "deployment-baseline");
    } finally { remove(); }
  } finally { blocked.release(); await f.dispose(); }
});

test("tool occupancy covers out-of-turn execution and awaited admission guard before a real result", async t => {
  for (const phase of ["out-of-turn", "admission-guard"] as const) await t.test(phase, async () => {
    const entered = gate(), blocked = gate();
    const f = await nativeRoutingFixture({}, phase === "out-of-turn" ? { fixtureTools: [{
      name: "blank_busy_tool", description: "Isolated pending execution", parameters: {},
      output: { schema: { type: "string" }, render: () => [{ type: "text", text: "done" }] },
      async execute() { entered.release(); await blocked.promise; return "done"; },
    }] } : undefined);
    let guard: ReturnType<typeof mock.method> | undefined;
    try {
      const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "standard" }), choice = await request(runtime, agent, null);
      const owner = f.ctx.dsmmNativeAdmission;
      if (phase === "admission-guard") {
        const ensure = owner.ensure.bind(owner);
        guard = mock.method(owner, "ensure", async (actor: Agent) => { if (actor === agent) { entered.release(); await blocked.promise; } return ensure(actor); });
      }
      const execution = executeFixtureTool(agent.ctx.tools, { agent, name: phase === "out-of-turn" ? "blank_busy_tool" : "read", arguments: {}, callId: ToolCallId(`pending-${phase}`), signal: new AbortController().signal });
      await entered.promise;
      if (phase === "out-of-turn") assert.equal(agent.status, "idle");
      else assert.equal(owner.blankReason(agent), "busy");
      await assert.rejects(runtime.selectSession(choice, structural(agent)), { code: "busy" });
      blocked.release(); assert.equal((await execution).isError, false);
      guard?.mock.restore(); guard = undefined;
      assert.equal((await runtime.selectSession(choice, structural(agent))).scope, "deployment-baseline");
    } finally { blocked.release(); guard?.mock.restore(); await f.dispose(); }
  });
});

test("resident child maintenance preserves captured admission and ceilings and releases queued input after publication or rollback", async t => {
  for (const failure of [false, true]) await t.test(failure ? "rollback" : "publication", async () => {
    const f = await nativeRoutingFixture({ defaultActive: true, locale: "en" }, { nativeFs: true });
    const entered = gate(), blocked = gate();
    const childStarted = gate(), finishChild = gate();
    let interception: ReturnType<typeof mock.method> | undefined;
    try {
      const runtime = runtimeOf(f), parent = await f.create({ agentPreset: "dsmm-orchestrator" });
      await runFixtureTurn(parent);
      const child = await residentChild(f, parent), captured = runtime.admission(structural(child));
      const before = runtime.admission(structural(parent)), events = child.session.snapshotEvents();
      const saved = await runtime.save({ id: "resident-b", expectedRevision: null, content: JSON.stringify({ version: 1, id: "resident-b", settings: {
        defaultActive: true, locale: "ja", roleRouting: { "dsmm-reviewer": { primary: route("resident-b-review") } },
      } }) });
      const choice = await request(runtime, parent, saved.id, saved.revision);
      assert.equal((await runtime.getSession(structural(parent))).canApplyOverlay, true);
      const original = ProfileStore.prototype.selectSession;
      interception = mock.method(ProfileStore.prototype, "selectSession", function (this: ProfileStore, ...[request, epoch, validate, commit]: Parameters<ProfileStore["selectSession"]>) {
        return original.call(this, request, epoch, async document => { entered.release(); await blocked.promise; return validate(document); }, commit);
      });
      let authorized = true;
      const selecting = runtime.selectSession(choice, structural(parent), undefined, () => { if (!authorized) throw new DsmmProfileError("not-owned", "Operator retired"); });
      const failed = failure ? assert.rejects(selecting, { code: "not-owned" }) : undefined;
      await entered.promise;
      const requestsBefore = f.adapter.calls.length;
      // A settled child can be unloaded and wake its parent before both whenIdle() calls resolve.
      f.adapter.beforeStream = async options => {
        if (options.sessionId !== child.id) return;
        childStarted.release();
        await finishChild.promise;
      };
      parent.followup(createUserMessage({ content: [{ type: "text", text: "Queued parent" }], source: { kind: "user" } }));
      child.steer(createUserMessage({ content: [{ type: "text", text: "Queued child" }], source: { kind: "user" } }));
      assert.equal(parent.status, "idle"); assert.equal(child.status, "idle");
      assert.equal(f.adapter.calls.length, requestsBefore);
      const file_path = join(f.profileDir, "review.txt");
      writeFileSync(file_path, "review fixture");
      const runTool = (name: "read" | "write", id: string) => executeFixtureTool(child.ctx.tools, {
        agent: child, name, arguments: name === "read" ? { file_path } : { file_path, content: "replacement" },
        callId: ToolCallId(id), signal: new AbortController().signal });
      assert.equal((await runTool("read", "during-maintenance")).isError, true);
      if (failure) authorized = false;
      blocked.release();
      if (failed) await failed; else await selecting;
      await Promise.race([childStarted.promise, child.whenIdle()]);
      assert.equal(child.status, "running", "queued child did not start");
      await parent.whenIdle();
      assert.equal(runtime.admission(structural(child)), captured);
      assert.deepEqual(child.session.snapshotEvents().slice(0, events.length), events);
      assert.equal(runtime.admission(structural(parent)) === before, failure);
      const queued = f.adapter.calls.slice(requestsBefore);
      assert.equal(queued.length, 2);
      for (const [agent, text, locale] of [[parent, "Queued parent", failure ? "en" : "ja"], [child, "Queued child", "en"]] as const) {
        const call = queued.find(call => call.sessionId === agent.id);
        assert.ok(call);
        const parts = (role: "user" | "system") => call.messages.filter(message => message.role === role).flatMap(message => message.content);
        assert.ok(parts("user").some(part => part.type === "text" && part.text === text));
        assert.ok(parts("system").some(part => part.type === "text" && part.text.includes(`"capturedLocale":"${locale}"`)));
      }
      const read = await runTool("read", "after-maintenance");
      assert.equal(read.isError, false, JSON.stringify(read));
      assert.equal((await runTool("write", "resident-readonly")).isError, true);
      finishChild.release();
      await f.subagents.waitForTreeWork(parent);
      await parent.whenIdle();
      const notices = parent.session.snapshotEvents().flatMap(event => event.type === "user/message" && event.data.source.kind === "subagent-settled"
        ? [[event.data.source.senderSessionId, event.data.source.stopReason]] : []);
      assert.deepEqual(notices, [[child.id, "completed"]]);
      assert.deepEqual(f.adapter.calls.slice(requestsBefore + queued.length).map(call => call.sessionId), [parent.id]);
    } finally { blocked.release(); finishChild.release(); f.adapter.beforeStream = undefined; interception?.mock.restore(); await f.dispose(); }
  });
});

test("running, open-turn, grandchild and separately reserved resident descendants refuse a root switch", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePermissionSettings: true });
  const blocked = gate();
  try {
    const runtime = runtimeOf(f), parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const child = await residentChild(f, parent), choice = await request(runtime, parent, null);
    const maintenance = child.runMaintenance(() => blocked.promise);
    await assert.rejects(runtime.selectSession(choice, structural(parent)), { code: "maintenance" });
    blocked.release(); await maintenance;
    const childEntered = gate(), childBlocked = gate();
    f.adapter.beforeStream = async options => { if (options.sessionId === child.id) { childEntered.release(); await childBlocked.promise; } };
    try {
      const turn = runFixtureTurn(child); await childEntered.promise;
      await assert.rejects(runtime.selectSession(choice, structural(parent)), { code: "busy" });
      childBlocked.release(); await turn;
    } finally { childBlocked.release(); f.adapter.beforeStream = undefined; }
    child.session.append("turn/start", { turn: 100 });
    await assert.rejects(runtime.selectSession(choice, structural(parent)), { code: "busy" });
    child.session.append("turn/end", { turn: 100, reason: { kind: "completed" } });
    assert.equal((await runtime.selectSession(choice, structural(parent))).scope, "deployment-baseline");

    const standardRoot = await f.create({ agentPreset: "standard" });
    const stdChild = await residentChild(f, standardRoot);
    const grandchild = await residentChild(f, stdChild);
    const childCapture = runtime.admission(structural(stdChild)), grandchildCapture = runtime.admission(structural(grandchild));
    const stdChoice = await request(runtime, standardRoot, null);
    const grandEntered = gate(), grandBlocked = gate();
    f.adapter.beforeStream = async options => { if (options.sessionId === grandchild.id) { grandEntered.release(); await grandBlocked.promise; } };
    try {
      const running = runFixtureTurn(grandchild); await grandEntered.promise;
      await assert.rejects(runtime.selectSession(stdChoice, structural(standardRoot)), { code: "busy" });
      grandBlocked.release(); await running;
    } finally { grandBlocked.release(); f.adapter.beforeStream = undefined; }
    await runtime.selectSession(stdChoice, structural(standardRoot));
    assert.equal(runtime.admission(structural(stdChild)), childCapture);
    assert.equal(runtime.admission(structural(grandchild)), grandchildCapture);
  } finally { blocked.release(); await f.dispose(); }
});

test("an idle resident descendant with a parked inbox after parent interrupt does not keep the root busy", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, locale: "en" }, { nativePermissionSettings: true });
  const entered = gate();
  try {
    const runtime = runtimeOf(f), root = await f.create({ agentPreset: "standard" });
    const child = await residentChild(f, root);
    const grandchild = await residentChild(f, child);
    const childCapture = runtime.admission(structural(child)), grandchildCapture = runtime.admission(structural(grandchild));
    const saved = await runtime.save({ id: "after-interrupt", expectedRevision: null, content: JSON.stringify({ version: 1, id: "after-interrupt", settings: { defaultActive: true, locale: "ja" } }) });
    f.adapter.beforeStream = async options => {
      if (options.sessionId !== grandchild.id) return;
      await new Promise<void>(resolve => {
        options.signal!.addEventListener("abort", () => resolve(), { once: true });
        entered.release();
      });
    };
    const interruptedTurn = runFixtureTurn(grandchild);
    await entered.promise;
    grandchild.steer(createUserMessage({ content: [{ type: "text", text: "Stop and hand over" }], source: { kind: "user" } }));
    grandchild.cancel({ kind: "parent" }, { keepInbox: true });
    await interruptedTurn; await grandchild.whenIdle();
    f.adapter.beforeStream = undefined;
    assert.equal(grandchild.status, "idle");
    assert.equal(grandchild.inbox.nextStep.length, 1);

    const state = await runtime.getSession(structural(root));
    assert.equal(state.canApplyOverlay, true);
    assert.equal(state.applyOverlayUnavailableReason, undefined);
    const callsBefore = f.adapter.calls.length;
    await runtime.selectSession(await request(runtime, root, saved.id, saved.revision), structural(root));
    assert.equal(grandchild.status, "idle");
    assert.equal(grandchild.inbox.nextStep.length, 1);
    assert.equal(f.adapter.calls.length, callsBefore, "root switch must not wake a parked descendant inbox");
    assert.equal(runtime.admission(structural(child)), childCapture);
    assert.equal(runtime.admission(structural(grandchild)), grandchildCapture);
    await runFixtureTurn(root);
    assert.match(JSON.stringify(f.adapter.calls.filter(call => call.sessionId === root.id).at(-1)?.messages), /capturedLocale\\":\\"ja/u);
  } finally { f.adapter.beforeStream = undefined; await f.dispose(); }
});

test("profile changes expose only available DSMM providers and refuse replacement at dispatch", async t => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f), root = await f.create({ agentPreset: "dsmm-orchestrator" });
    const saved = await runtime.save({ id: "partial", expectedRevision: null, content: JSON.stringify({ version: 1, id: "partial", settings: {
      locale: "ja", subagents: { toolTopology: "parameterized" }, roleRouting: { "dsmm-reviewer": { primary: route("partial-review") } },
    } }) });
    const get = f.subagents.getProvider.bind(f.subagents);
    const foreign = { ...get("dsmm-role-code-search")! };
    let replaceReviewer = false, missingSpawn = false;
    const lookup = t.mock.method(f.subagents, "getProvider", (name: string) => {
      if (name === "dsmm-role-doc-search" || missingSpawn && name === "spawn") return undefined;
      if (name === foreign.name) return foreign;
      if (replaceReviewer && name === "dsmm-role-reviewer") return { ...get(name)! };
      return get(name);
    });
    await runtime.selectSession(await request(runtime, root, saved.id, saved.revision), structural(root));
    const schema = root.ctx.tools.get("dsmm_role", root)!;
    const roles = (schema.parameters as { properties: { role: { enum: string[] } } }).properties.role.enum;
    assert.ok(roles.includes("dsmm-reviewer"));
    assert.equal(roles.includes("dsmm-doc-search"), false);
    assert.equal(roles.includes("dsmm-code-search"), false);
    const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", root);
    await runFixtureTurn(child); await f.releaseAuxiliary(child);
    assert.equal(headerRoutes(child).at(-1)?.model, "partial-review");
    replaceReviewer = true;
    const calls = f.adapter.calls.length;
    const denied = await executeFixtureTool(root.ctx.tools, { agent: root, name: "dsmm_role", arguments: { role: "dsmm-reviewer", description: "Replaced provider", prompt: "Must not execute" },
      callId: ToolCallId("replaced-provider"), signal: new AbortController().signal });
    assert.equal(denied.isError, true); assert.equal(f.adapter.calls.length, calls);
    missingSpawn = true;
    await runtime.selectSession(await request(runtime, root, null), structural(root));
    assert.equal(root.ctx.tools.get("dsmm_reviewer", root), undefined);
    assert.equal(root.ctx.tools.get("dsmm_category", root), undefined);
    await runFixtureTurn(root); assert.equal(headerRoutes(root).at(-1)?.model, "native-default");
    lookup.mock.restore();
  } finally { await f.dispose(); }
});

test("native services without provider enumeration switch idle roots to B and baseline for subsequent requests", async t => {
  for (const service of ["resolved", "isolated"] as const) await t.test(service, async () => {
    const f = await nativeRoutingFixture({ defaultActive: true }, { async beforeDsmm(ctx) {
      let native = ctx.subagents;
      if (service === "isolated") {
        const fiber = ctx.isolate("subagents").plugin(SubagentRuntime, {});
        await fiber.await();
        native = fiber.ctx.subagents;
      }
      Object.defineProperty(identity(native), "list", { value: undefined, configurable: true });
    } });
    try {
      const runtime = runtimeOf(f), root = await f.create({ agentPreset: "dsmm-orchestrator" });
      await runFixtureTurn(root);
      assert.equal((await runtime.getSession(structural(root))).canApplyOverlay, true);
      const saved = await runtime.save({ id: "no-list-b", expectedRevision: null,
        content: JSON.stringify({ version: 1, id: "no-list-b", settings: { defaultActive: true, locale: "ja" } }) });
      await runtime.selectSession(await request(runtime, root, saved.id, saved.revision), structural(root));
      await runFixtureTurn(root);
      assert.match(JSON.stringify(f.adapter.calls.at(-1)?.messages), /capturedLocale\\":\\"ja/u);
      assert.equal(headerRoutes(root).at(-1)?.model, "native-default");
      const child = await residentChild(f, root), captured = runtime.admission(structural(child));
      assert.equal(f.subagents.rootOf(child), root);
      assert.equal(child.session.header.parentSession, root.id);
      const baseline = await runtime.selectSession(await request(runtime, root, null), structural(root));
      assert.equal(baseline.scope, "deployment-baseline");
      assert.equal(runtime.admission(structural(child)), captured);
      await runFixtureTurn(root);
      assert.equal(runtime.admission(structural(root)).settings.locale, undefined);
      assert.equal(headerRoutes(root).at(-1)?.model, "native-default");
    } finally { await f.dispose(); }
  });
});

test("a foreign local preparation reaches current native admission after maintenance without a provider-name whitelist", async () => {
  const f = await nativeRoutingFixture();
  const entered = gate(), blocked = gate();
  let starting: Promise<SubagentActivation> | undefined, removeProvider: (() => void | Promise<void>) | undefined;
  try {
    const runtime = runtimeOf(f), root = await f.create({ agentPreset: "standard" });
    const provider: SubagentProvider = { name: "foreign-deferred", capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false }, inheritsParentContext: false,
      continuable: true };
    const create = f.agents.create.bind(f.agents);
    const preparation = mock.method(f.agents, "create", async (...args: Parameters<typeof create>) => {
      if (args[0].meta?.parentSession === root.id) { entered.release(); await blocked.promise; }
      return create(...args);
    });
    removeProvider = f.subagents.registerProvider(provider);
    starting = f.subagents.startActivation({ provider: provider.name, label: "Local native lifecycle", delivery: "caller", signal: new AbortController().signal,
      parent: root, prompt: [{ type: "text", text: "Complete the local fixture" }] });
    await Promise.race([entered.promise, starting]);
    preparation.mock.restore();
    assert.equal((await runtime.getSession(structural(root))).canApplyOverlay, true);
    const saved = await runtime.save({ id: "local-b", expectedRevision: null, content: JSON.stringify({ version: 1, id: "local-b", settings: { locale: "ja" } }) });
    const selected = await runtime.selectSession(await request(runtime, root, saved.id, saved.revision), structural(root));
    const observed: Array<{ epoch: string; locale: string | undefined }> = [];
    const removeRequest = f.ctx.on("agent/request", async (frame, next) => {
      if (frame.agent.session.header.parentSession === root.id && f.subagents.rootOf(frame.agent) === root) {
        const admission = f.ctx.dsmmNativeAdmission.assert(frame.agent);
        observed.push({ epoch: admission.epoch, locale: admission.settings.locale });
      }
      return next();
    }, { global: true });
    try {
      blocked.release(); const activation = await starting; await activation.result;
      assert.deepEqual(observed, [{ epoch: selected.admissionEpoch, locale: "ja" }]);
      assert.equal(f.adapter.calls.filter(call => call.sessionId === activation.childId).at(-1)?.model, "native-default");
      assert.equal((await runtime.getSession(structural(root))).canApplyOverlay, true);
    } finally { removeRequest(); }
  } finally { blocked.release(); await starting?.then(activation => activation.result); await removeProvider?.(); await f.dispose(); }
});

test("opaque providers on an independent Agent registry do not restrict an admitted root", async () => {
  const f = await nativeRoutingFixture();
  const scope = f.ctx.isolate("agents").isolate("subagents"), registry = scope.plugin(AgentRegistry);
  await registry.await();
  const service = scope.plugin(SubagentRuntime, {}); await service.await();
  let removeProvider: (() => void | Promise<void>) | undefined, starts = 0;
  try {
    const runtime = runtimeOf(f), root = await f.create({ agentPreset: "standard" }), native = service.ctx.get("subagents")!;
    assert.ok(identity(service.ctx.get("agents")!) !== identity(f.agents));
    removeProvider = native.registerProvider({ name: "foreign-independent", capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false }, inheritsParentContext: false,
      async start() { starts++; throw new Error("An unrelated parent must not reach the provider"); } });
    await assert.rejects(native.startActivation({ provider: "foreign-independent", label: "Independent registry", delivery: "caller", signal: new AbortController().signal,
      parent: root, prompt: [] }), { code: "UNAUTHORIZED" });
    assert.equal(starts, 0);
    assert.equal((await runtime.getSession(structural(root))).canApplyOverlay, true);
    await runtime.selectSession(await request(runtime, root, null), structural(root));
    await removeProvider(); removeProvider = undefined;
    assert.equal((await runtime.getSession(structural(root))).canApplyOverlay, true);
    await runFixtureTurn(root); assert.equal(f.adapter.calls.at(-1)?.model, "native-default");
  } finally { await removeProvider?.(); await service.dispose(); await registry.dispose(); await f.dispose(); }
});

test("blank choices read current deployment values but cannot mount runtime or permission capabilities above startup", async () => {
  const f = await nativeRoutingFixture({}, { async beforeDsmm(ctx) {
    const deployment = new DsmmDeploymentConfig(ctx as DshContext, {});
    await deployment.store.save(JSON.stringify({ modules: { deepwork: { enabled: false } }, permissionControl: { enabled: false } }), (await deployment.readGlobal()).revision, () => {});
  } });
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "standard" });
    const deployment = f.ctx.get("dsmmDeploymentConfig")!;
    await deployment.store.save(JSON.stringify({ defaultActive: true, locale: "ja", modules: { deepwork: { enabled: true } }, permissionControl: { enabled: true }, subagents: { allowRouteOverride: true } }), (await deployment.readGlobal()).revision, () => {});
    const selected = await runtime.selectSession(await request(runtime, agent, null), structural(agent));
    const admission = runtime.admission(structural(agent));
    assert.equal(admission.settings.locale, "ja");
    assert.equal(admission.settings.modules.deepwork.enabled, false);
    assert.equal(admission.settings.permissionControl.enabled, false);
    assert.equal(admission.settings.subagents.allowRouteOverride, false);
    assert.equal(selected.deepwork?.active, false);
    assert.ok(selected.configuration?.restartRequired.includes("modules.deepwork.enabled"));
    assert.ok(selected.configuration?.restartRequired.includes("permissionControl.enabled"));
    await runFixtureTurn(agent);
    assert.equal(await hasDeepworkSection(agent), false);
    assert.equal(headerRoutes(agent)[0]?.model, "native-default");
  } finally { await f.dispose(); }
});

test("blank choices defer unavailable delegated models until the role is invoked", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const saved = await runtime.save({ id: "missing-route", content: profile("missing-route", "missing-model"), expectedRevision: null });
    f.adapter.unavailableModels.add("missing-model-review");
    const selected = await runtime.selectSession(await request(runtime, agent, saved.id, saved.revision), structural(agent));
    assert.equal(selected.admittedSelection?.selectedId, saved.id);
    assert.equal((await centralStore(f).loadSessionSelection(agent.id)).admissionEpoch, selected.admissionEpoch);
    assert.equal(f.adapter.calls.length, 0);
    await runFixtureTurn(agent);
    assert.equal(await hasDeepworkSection(agent), true);
    assert.equal(headerRoutes(agent)[0]?.model, "native-default");
    const result = await executeFixtureTool(agent.ctx.tools, { agent, name: "dsmm_reviewer", callId: ToolCallId("missing-review-route"),
      arguments: { description: "Unavailable reviewer", prompt: "Review" }, signal: new AbortController().signal });
    assert.equal(result.isError, true);
    if (result.isError) assert.equal(result.error.info?.code, "UNKNOWN_MODEL");
    assert.equal(f.adapter.calls.length, 1);
  } finally { await f.dispose(); }
});

test("blank choices preserve unused effort levels and validate only the invoked level", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const document = JSON.parse(profile("unused-level", "configured-model"));
    document.settings.roleRouting["dsmm-plan-critic"] = {
      primary: route("critic-model"), levels: { low: { reasoningEffort: "medium" } },
    };
    const saved = await runtime.save({ id: document.id, content: JSON.stringify(document), expectedRevision: null });
    const resolution = mock.method(f.adapter, "resolveModel");
    try {
      await runtime.selectSession(await request(runtime, agent, saved.id, saved.revision), structural(agent));
      assert.equal(resolution.mock.callCount(), 0);
      assert.equal(runtime.admission(structural(agent)).settings.roleRouting["dsmm-plan-critic"]?.levels?.low?.reasoningEffort, "medium");
    } finally { resolution.mock.restore(); }
    const invoke = (level: "normal" | "low") => executeFixtureTool(agent.ctx.tools, { agent, name: "dsmm_plan_critic", callId: ToolCallId(`critic-${level}`),
      arguments: { description: "Configured critic", prompt: "Review", level }, signal: new AbortController().signal });
    const unsupported = await invoke("low");
    assert.equal(unsupported.isError, true);
    if (unsupported.isError) assert.equal(unsupported.error.info?.code, "UNSUPPORTED_REASONING_EFFORT");
    assert.equal(f.adapter.calls.length, 0);
    const supported = await invoke("normal");
    assert.equal(supported.isError, false, JSON.stringify(supported));
    assert.equal(f.adapter.calls.at(-1)?.model, "critic-model");
    assert.equal(f.adapter.calls.at(-1)?.reasoningEffort, "high");
  } finally { await f.dispose(); }
});

test("blank maintenance orders a queued first prompt after the committed choice and rejects competing/stale choices", async () => {
  const f = await nativeRoutingFixture();
  const original = ProfileStore.prototype.selectSession;
  let interception: ReturnType<typeof mock.method> | undefined;
  const entered = gate(), blocked = gate();
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "standard" });
    const saved = await runtime.save({ id: "queued", content: profile("queued", "queued-model"), expectedRevision: null });
    const choice = await request(runtime, agent, saved.id, saved.revision);
    interception = mock.method(ProfileStore.prototype, "selectSession", function (this: ProfileStore, ...[request, epoch, validate, commit]: Parameters<ProfileStore["selectSession"]>) {
      return original.call(this, request, epoch, async document => { entered.release(); await blocked.promise; return validate(document); }, commit);
    });
    const selecting = runtime.selectSession(choice, structural(agent));
    await entered.promise;
    const firstTurn = runFixtureTurn(agent);
    assert.equal(agent.status, "idle"); assert.equal(f.adapter.calls.length, 0);
    await assert.rejects(runtime.selectSession(choice, structural(agent)), { code: "maintenance" });
    blocked.release();
    const selected = await selecting;
    await firstTurn;
    assert.equal(selected.admittedSelection?.selectedId, saved.id);
    assert.equal(await hasDeepworkSection(agent), true);
    assert.equal(headerRoutes(agent)[0]?.model, "native-default");
    await assert.rejects(runtime.selectSession(choice, structural(agent)), { code: "conflict" });
    assert.equal((await centralStore(f).loadSessionSelection(agent.id)).admissionEpoch, selected.admissionEpoch);
  } finally { blocked.release(); interception?.mock.restore(); await f.dispose(); }
});

test("selection refuses preexisting input and running children but accepts seeded idle history", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f), queued = await f.create({ agentPreset: "standard" });
    const choice = await request(runtime, queued, null);
    queued.inject(createUserMessage({ content: [{ type: "text", text: "Already submitted" }], source: { kind: "user" } }));
    assert.equal((await runtime.getSession(structural(queued))).applyOverlayUnavailableReason, "busy");
    await assert.rejects(runtime.selectSession(choice, structural(queued)), { code: "busy" });
    const source = await f.create({ agentPreset: "standard" });
    await runFixtureTurn(source);
    const seed = source.session.snapshotEvents();
    const seeded = await f.create({ agentPreset: "standard", isSeeded: true }, undefined, { seed, inheritedEventCount: SessionLogOffset(seed.length) });
    assert.equal(seeded.session.header.isSeeded, true);
    assert.equal((await runtime.getSession(structural(seeded))).canApplyOverlay, true);
    assert.equal((await runtime.selectSession(await request(runtime, seeded, null), structural(seeded))).scope, "deployment-baseline");
    const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", parent);
    assert.equal(parent.session.snapshotEvents().some(event => event.type === "turn/start"), false);
    await assert.rejects(runtime.selectSession(await request(runtime, parent, null), structural(parent)), { code: "busy" });
    await f.releaseAuxiliary(child);
  } finally { await f.dispose(); }
});

test("failed idle installation restores the old prompt and callable definitions for the next actual turn", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, locale: "en" });
  let fault: ReturnType<typeof mock.method> | undefined;
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "dsmm-orchestrator" });
    await runFixtureTurn(agent);
    const before = runtime.admission(structural(agent));
    const saved = await runtime.save({ id: "broken", expectedRevision: null, content: JSON.stringify({ version: 1, id: "broken", settings: {
      defaultActive: true, locale: "ja", subagents: { toolTopology: "parameterized" },
    } }) });
    const register = AgentToolRegistry.prototype.register;
    let failed = false;
    fault = mock.method(AgentToolRegistry.prototype, "register", function (this: AgentToolRegistry, definition: Parameters<AgentToolRegistry["register"]>[0]) {
      if (definition.name === "dsmm_role" && !failed) { failed = true; throw new Error("Fixture installation failure"); }
      return register.call(this, definition);
    });
    await assert.rejects(runtime.selectSession(await request(runtime, agent, saved.id, saved.revision), structural(agent)), { code: "activation" });
    assert.equal(failed, true);
    assert.equal(runtime.admission(structural(agent)), before);
    assert.equal((await centralStore(f).loadSessionSelection(agent.id)).admissionEpoch, null);
    assert.equal(agent.ctx.tools.get("dsmm_reviewer", agent)?.name, "dsmm_reviewer");
    assert.equal(agent.ctx.tools.get("dsmm_role", agent), undefined);
    await runFixtureTurn(agent);
    assert.match(JSON.stringify(f.adapter.calls.at(-1)?.messages.filter(message => message.role === "system")), /capturedLocale\\":\\"en/u);
    const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", agent);
    await runFixtureTurn(child);
    assert.equal(runtime.admission(structural(child)).epoch, before.epoch);
    await f.releaseAuxiliary(child);
  } finally { fault?.mock.restore(); await f.dispose(); }
});

test("failed restoration on a started root keeps execution fail-closed without affecting another root", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, locale: "en" });
  let fault: ReturnType<typeof mock.method> | undefined;
  try {
    const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "dsmm-orchestrator" }), other = await f.create({ agentPreset: "standard" });
    await runFixtureTurn(agent);
    const before = runtime.admission(structural(agent));
    const saved = await runtime.save({ id: "restore-fault", expectedRevision: null, content: JSON.stringify({ version: 1, id: "restore-fault", settings: {
      defaultActive: true, locale: "ja", subagents: { toolTopology: "parameterized" },
    } }) });
    const register = AgentToolRegistry.prototype.register, faults: string[] = [];
    fault = mock.method(AgentToolRegistry.prototype, "register", function (this: AgentToolRegistry, definition: Parameters<AgentToolRegistry["register"]>[0]) {
      if (["dsmm_role", "dsmm_reviewer"].includes(definition.name)) { faults.push(definition.name); throw new Error("Installation unavailable"); }
      return register.call(this, definition);
    });
    await assert.rejects(runtime.selectSession(await request(runtime, agent, saved.id, saved.revision), structural(agent)), { code: "activation" });
    assert.ok(faults.includes("dsmm_role") && faults.includes("dsmm_reviewer"));
    fault.mock.restore(); fault = undefined;
    assert.equal(runtime.admission(structural(agent)), before);
    assert.equal((await centralStore(f).loadSessionSelection(agent.id)).admissionEpoch, null);
    const calls = f.adapter.calls.length;
    await runFixtureTurn(agent); assert.equal(f.adapter.calls.length, calls);
    assert.equal((await executeFixtureTool(agent.ctx.tools, { agent, name: "read", arguments: {}, callId: ToolCallId("failed-restoration"), signal: new AbortController().signal })).isError, true);
    await runFixtureTurn(other); assert.equal(f.adapter.calls.length, calls + 1);
  } finally { fault?.mock.restore(); await f.dispose(); }
});

test("idle transaction reports durable observation failure and rolls back rename, operator or provider failures", async t => {
  for (const failure of ["rename", "observe", "operator", "provider"] as const) await t.test(failure, async t => {
    const f = await nativeRoutingFixture({ defaultActive: true, locale: "en" });
    let interception: ReturnType<typeof mock.method> | undefined;
    try {
      const runtime = runtimeOf(f), agent = await f.create({ agentPreset: "dsmm-orchestrator" });
      await runFixtureTurn(agent);
      const before = runtime.admission(structural(agent)), original = ProfileStore.prototype.selectSession;
      const saved = await runtime.save({ id: "transaction", expectedRevision: null, content: JSON.stringify({ version: 1, id: "transaction", settings: {
        defaultActive: true, locale: "ja", subagents: { toolTopology: "parameterized" },
      } }) });
      let observed = false, authorized = true;
      const store = ProfileStore.fromCentral(f.home, f.profileDir, before.deployment!.entryId, {
        rename(source, destination) { if (failure === "rename" && destination.includes(".sessions")) throw new Error("Fixture rename failure"); renameSync(source, destination); },
        observe(path) {
          if (failure !== "observe" || !path.includes(".sessions")) return;
          observed = true;
          assert.notEqual(runtime.admission(structural(agent)), before);
          assert.equal(f.ctx.get("dsmmNativeAdmission")!.get(agent), runtime.admission(structural(agent)));
          throw new Error("Fixture post-commit observation failure");
        },
      });
      interception = mock.method(ProfileStore.prototype, "selectSession", function (...[_request, epoch, validate, commit]: Parameters<ProfileStore["selectSession"]>) {
        return original.call(store, _request, epoch, validate, { ...commit, async prepare(selection, prepared) {
          await commit.prepare?.(selection, prepared);
          if (failure === "operator") authorized = false;
          if (failure === "provider") {
            const get = f.subagents.getProvider.bind(f.subagents);
            t.mock.method(f.subagents, "getProvider", (name: string) => name === "dsmm-role-doc-search" ? undefined : get(name));
          }
        } });
      });
      const choice = await request(runtime, agent, saved.id, saved.revision);
      const selecting = runtime.selectSession(choice, structural(agent), undefined, () => { if (!authorized) throw new DsmmProfileError("not-owned", "Fixture operator retired"); });
      if (failure === "observe") {
        const result = await selecting;
        assert.equal(observed, true); assert.equal(result.refreshRequired, true);
        assert.equal(result.admittedSelection?.selectedId, saved.id);
        assert.equal((await store.loadSessionSelection(agent.id)).admissionEpoch, result.admissionEpoch);
        const confirmed = await runtime.getSession(structural(agent));
        assert.equal(confirmed.admittedSelection?.selectedId, saved.id);
        assert.equal(confirmed.admittedSelection?.refreshRequired, undefined);
        assert.equal(confirmed.admittedSelection?.selectionRevision, confirmed.selection.selectionRevision);
        await assert.rejects(runtime.selectSession(choice, structural(agent)), { code: "conflict" });
      } else {
        await assert.rejects(selecting, { code: failure === "rename" ? "io" : failure === "provider" ? "conflict" : "not-owned" });
        assert.equal(runtime.admission(structural(agent)), before);
        assert.equal((await store.loadSessionSelection(agent.id)).admissionEpoch, null);
        assert.equal(agent.ctx.tools.get("dsmm_reviewer", agent)?.name, "dsmm_reviewer");
        assert.equal(agent.ctx.tools.get("dsmm_role", agent), undefined);
        if (failure === "provider") assert.equal(agent.ctx.tools.get("dsmm_doc_search", agent), undefined);
      }
      await runFixtureTurn(agent);
      assert.match(JSON.stringify(f.adapter.calls.at(-1)?.messages.filter(message => message.role === "system")), failure === "observe" ? /capturedLocale\\":\\"ja/u : /capturedLocale\\":\\"en/u);
    } finally { interception?.mock.restore(); await f.dispose(); }
  });
});

test("explicit store startup lock contention still refuses, while strict legacy startup reads never contend or write locks", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsmm-startup-lock-"));
  try {
    const storeDir = join(root, "dsmm-profiles");
    const store = new ProfileStore(storeDir);
    const saved = await store.save({ id: "a", content: profile("a", "startup-a"), expectedRevision: null });
    await store.select({ id: "a", expectedRevision: saved.revision, expectedSelectionRevision: "absent" });
    const pointer = readFileSync(join(storeDir, ".selection.json"));
    writeFileSync(join(storeDir, ".lock"), "preexisting-init-owner");
    let listeners = 0;
    const explicit = new DsmmProfileRuntime({ on() { listeners++; } }, resolveConfig(), store);
    await assert.rejects(explicit.initialize(), { code: "lock-timeout" });
    assert.equal(listeners, 0);
    const legacy = await createProfileRuntime({ get: (name) => (name === "profileContext" ? { dir: root } : undefined) as never }, resolveConfig());
    assert.equal(legacy.admission().sourceRevision, saved.revision);
    assert.equal((await legacy.describe()).readOnly, true);
    assert.equal(readFileSync(join(storeDir, ".selection.json")).equals(pointer), true);
    assert.equal(readFileSync(join(storeDir, ".lock"), "utf8"), "preexisting-init-owner");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("an exact native entered Agent cannot bypass its sidecar through a synchronous getter before serial created admission", async () => {
  const f = await nativeRoutingFixture();
  try {
    const runtime = runtimeOf(f);
    let setupObserved = false, enteredObserved = false;
    f.ctx.on("agent/created", async ({ agent }) => {
      if (agent.id !== "dsmm-entered-before-created") return;
      enteredObserved = true;
      assert.throws(() => runtime.getSettings(structural(agent)), { code: "activation" });
      await assert.rejects(runtime.getSession(structural(agent)), { code: "activation" });
    }, { prepend: true, global: true });
    const early = await f.create({}, undefined, {
      sessionId: SessionId("dsmm-entered-before-created"),
      async setup(_agentCtx, agent) {
        setupObserved = true;
        assert.throws(() => runtime.getSettings(structural(agent)), { code: "activation" }, "unpublished native setup cannot establish a default binding either");
        await assert.rejects(runtime.getSession(structural(agent)), { code: "not-owned" }, "setup has not published an owned Agent yet");
        return { commit() { assert.throws(() => runtime.getSettings(structural(agent)), { code: "activation" }); } };
      }
    });
    assert.equal(setupObserved, true);
    assert.equal(enteredObserved, true);
    assert.equal(runtime.admission(structural(early)).scope, "global-default");
  } finally { await f.dispose(); }
});
