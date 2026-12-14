import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeRootLlmFixture, loadNative } from "./native-root-llm-fixture.mjs";
import { classifyDsmmAgent, runtimeAdmissionView } from "../src/runtime-integration.ts";
import { appendModeRecord } from "../src/session-metadata.ts";
import { executePermissionTool } from "./permission-fixture.ts";

const unavailable = process.platform !== "win32" || !process.env.DSMM_TEST_DSH_ENTRY;

test("native Allow completes only the original delegation while admission publication waits for quiescence", {
  skip: unavailable || process.env.DSMM_TEST_DEFERRED_APPROVAL !== "1",
  timeout: 45000,
}, async t => {
  const f = await nativeRootLlmFixture(t, { defaultActive: true, subagents: { toolTopology: "per-role" } }, { approvalPolicy: "ask" });
  const { ToolCallId } = await loadNative("@deepseek-ai/dsh-llm");
  const { symbols } = await loadNative("@deepseek-ai/cordis");
  const root = await f.create("dsmm-orchestrator"); root.session.append("turn/start", { turn: 1 });
  const runtime = f.ctx.get("dsmmProfileRuntime"), owner = f.ctx.dsmmNativeAdmission;
  const coreOwner = f.ctx.get("dsmmCoreLlmOwner");
  const tools = root.ctx.tools, realm = Reflect.get(tools, symbols.original) ?? tools;
  const definition = tools.get("dsmm_reviewer", root), execute = definition.execute;
  const provider = f.ctx.subagents.getProvider("dsmm-role-reviewer");
  const before = runtime.admission(root);
  const saved = await runtime.save({ id: "pending-native-approval", expectedRevision: null, content: JSON.stringify({
    version: 1, id: "pending-native-approval", settings: { workflow: { reviewCap: 2 } },
  }) });
  const select = async () => {
    const snapshot = await runtime.getSession(root);
    return runtime.selectSession({ sessionId: root.id, id: saved.id, expectedRevision: saved.revision,
      expectedSelectionRevision: snapshot.selection.selectionRevision, expectedAdmissionEpoch: snapshot.admissionEpoch }, root);
  };
  let approvals = 0;
  f.ctx.on("tools/pre-execute", async (exec, next) => {
    const decision = await next();
    return exec.agent === root && exec.name === definition.name && decision.kind === "allow"
      ? { kind: "ask", reason: "Approve this exact owned delegation" } : decision;
  }, { prepend: true, global: true });
  f.ctx.on("approval/request", async () => {
    if (++approvals > 1) return "rejected";
    await assert.rejects(select(), { code: "busy" });
    assert.equal(owner.assert(root), before);
    assert.equal(f.ctx.agents.get(root.id), root);
    assert.equal(f.ctx.dsmmNativeAdmission, owner);
    assert.equal(f.ctx.get("dsmmCoreLlmOwner"), coreOwner);
    assert.equal(Reflect.get(root.ctx.tools, symbols.original) ?? root.ctx.tools, realm);
    assert.equal(root.ctx.tools.get(definition.name, root), definition); assert.equal(definition.execute, execute);
    assert.equal(f.ctx.subagents.getProvider("dsmm-role-reviewer"), provider);
    assert.equal(f.bodies.length, 0);
    appendModeRecord(root.session, false);
    return "allowed-once";
  }, { global: true });
  const prompt = "Complete the single native-approved review";
  const invoke = id => executePermissionTool(tools, { agent: root, name: definition.name, arguments: { description: "Admission publication review", prompt },
    callId: ToolCallId(id), signal: new AbortController().signal });
  const first = await invoke("approval-across-admission-epoch");
  assert.equal(approvals, 1, JSON.stringify(first));
  assert.notEqual(first.isError, true, JSON.stringify(first));
  assert.equal(first.value.kind, "foreground");
  assert.ok(first.value.output.some(block => block.type === "text" && block.text === "native root completed"));
  assert.equal(f.bodies.length, 1); assert.equal(f.bodies[0].body.model, "root-model");
  assert.ok(f.bodies[0].body.messages.some(message => JSON.stringify(message.content).includes(prompt)));
  assert.equal((await invoke("unapproved-next-delegation")).isError, true);
  assert.equal(approvals, 2); assert.equal(f.bodies.length, 1); assert.deepEqual(f.errors, []);
  root.session.append("turn/end", { turn: 1, reason: { kind: "completed" } });
  const selected = await select(), published = owner.assert(root);
  assert.notEqual(published, before); assert.notEqual(published.epoch, before.epoch);
  assert.equal(selected.admissionEpoch, published.epoch);
  assert.equal(selected.selection.selectedId, saved.id);
});

async function foreignContinuableFixture(t, name) {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const f = await nativeRootLlmFixture(t, { defaultActive: false, roles: { "dsmm-coding": false } }, {
    approvalPolicy: "ask", beforeRespond() { entered.resolve(); return release.promise; }, cleanup: release.resolve,
  });
  const { setSandboxMode } = await loadNative("@deepseek-ai/dsh-sandbox-policy");
  const owner = f.ctx.dsmmNativeAdmission, runtime = f.ctx.get("dsmmProfileRuntime");
  assert.equal(runtimeAdmissionView(f.ctx).deliveryFenceReady, true);
  const root = await f.create();
  setSandboxMode(root.session, "danger-full-access");
  assert.equal(runtime.getSettings(root).modules.deepwork.enabled, true);
  assert.equal((await runtime.getSession(root)).deepwork.active, false);
  assert.equal(classifyDsmmAgent(root), "native");
  assert.ok(f.ctx.subagents.getProvider("dsmm-role-reviewer"));
  await assert.rejects(f.ctx.subagents.startActivation({ provider: "dsmm-role-reviewer", label: "Owned inactive role stays denied", delivery: "parent",
    parent: root, prompt: [], signal: new AbortController().signal }), { code: "UNAUTHORIZED" });
  assert.equal(f.bodies.length, 0);
  assert.equal(f.ctx.subagents.getProvider(name), undefined);
  if (name === "dsmm-role-coding") await assert.rejects(f.ctx.subagents.startActivation({ provider: name, label: "Missing native provider", delivery: "parent",
    parent: root, prompt: [], signal: new AbortController().signal }), { code: "NO_PROVIDER" });
  const spawn = f.ctx.subagents.getProvider("spawn");
  assert.equal(spawn.continuable, true);
  const foreign = { name, capabilities: spawn.capabilities, inheritsParentContext: false, continuable: true };
  const unregister = f.ctx.subagents.registerProvider(foreign); t.after(unregister);
  assert.equal(f.ctx.subagents.getProvider(name), foreign);
  return { f, root, owner, runtime, foreign, entered, release };
}

async function startAndDeliverForeignChild(t, name) {
  const { f, root, owner, runtime, foreign, entered, release } = await foreignContinuableFixture(t, name);
  const prompt = "Return a native response from the live foreign continuable provider";
  const starts = [];
  f.ctx.on("subagent/start", info => { if (info.provider === name) starts.push(info); }, { global: true });
  const started = await f.ctx.subagents.startActivation({ provider: name, label: "Foreign native continuation", delivery: "parent",
    parent: root, prompt: [{ type: "text", text: prompt }], agentOptions: { provider: "local", model: "root-model" }, signal: t.signal });
  const child = f.ctx.agents.get(started.childId);
  try {
    assert.ok(child);
    await Promise.race([entered.promise, started.result.then(result => assert.fail(JSON.stringify(result)))]);
    assert.equal(starts.length, 1); assert.equal(starts[0].id, child.id); assert.equal(starts[0].parentSessionId, root.id);
    assert.equal(f.ctx.subagents.getProvider(name), foreign);
    assert.equal(child.session.header.parentSession, root.id); assert.equal(child.session.header.origin, "subagent");
    assert.equal(f.ctx.subagents.rootOf(child), root);
    assert.equal(classifyDsmmAgent(child), "native"); assert.equal(runtime.hasAdmission(child), true);
    assert.equal(owner.assert(child), owner.assert(root));
    assert.equal(owner.invocation(child), undefined);
    assert.equal(owner.policy.identity(child).role, undefined);
    const { foldSubagentDescriptor } = await loadNative("@deepseek-ai/dsh-subagent");
    const descriptor = foldSubagentDescriptor(child.session.snapshotEvents());
    assert.equal(descriptor.provider, name); assert.equal(descriptor.mode, "continuable");
    assert.deepEqual(f.errors, []); assert.equal(f.bodies.length, 1); assert.equal(f.bodies[0].body.model, "root-model");
    assert.ok(f.bodies[0].body.messages.some(message => JSON.stringify(message.content).includes(prompt)));
    const observation = await f.ctx.sessionQuery.observeSession(child.id, { signal: new AbortController().signal, projectionMode: "none" });
    try {
      assert.equal(observation.header.version, 4); assert.equal(observation.header.id, child.id);
      assert.equal(observation.header.parentSession, root.id); assert.equal(observation.header.origin, "subagent");
      assert.ok(Number.isSafeInteger(observation.inheritedEventCount));
      assert.ok(observation.inheritedEventCount >= 0 && observation.inheritedEventCount <= observation.events.length);
      const own = observation.events.slice(observation.inheritedEventCount);
      assert.equal(own.filter(event => event.type === "subagent/descriptor").length, 1);
      assert.equal(foldSubagentDescriptor(own).provider, name);
      assert.equal(own.some(event => event.type === "plugin:dsmm/role-policy"
        || event.type === "plugin:dsmm/mode" && event.data.active === true
        || event.type === "agent-preset/selected" && event.data.agentPreset?.startsWith("dsmm-")), false);
    } finally { observation[Symbol.dispose](); }
    const followup = "Deliver the second native turn through the real parent-child boundary";
    await f.ctx.subagents.sendMessage(root, child.id, [{ type: "text", text: followup }], { signal: t.signal });
    let checkedFollowup = false;
    child.ctx.on("agent/pre-step", async (_frame, next) => {
      if (name === "dsmm-role-foreign-native") appendModeRecord(child.session, true);
      assert.equal(classifyDsmmAgent(child), "native");
      assert.equal(owner.assert(child), owner.assert(root));
      assert.throws(() => owner.policy.assertDelegation(child, "dsmm-reviewer"), { code: "UNAUTHORIZED" });
      assert.equal(child.ctx.tools.get("dsmm_reviewer", child), undefined);
      assert.equal(owner.invocation(child), undefined);
      checkedFollowup = true;
      return next();
    }, { prepend: true });
    release.resolve();
    const result = await started.result;
    assert.equal(result.stopReason, "completed", JSON.stringify(result));
    assert.ok(child.session.snapshotEvents().some(event => JSON.stringify(event.data).includes("native root completed")));
    assert.ok(f.bodies[1].body.messages.some(message => JSON.stringify(message.content).includes(followup)));
    assert.equal(checkedFollowup, true);
    assert.equal(starts.length, 1);
    assert.equal(f.requests.filter(request => request.sessionId === child.id).length, 2);
  } finally { release.resolve(); await started.dispose(); }
  await root.whenIdle();
  const notices = root.session.snapshotEvents().filter(event => event.type === "user/message" && event.data.source.kind === "subagent-settled");
  assert.deepEqual(notices.map(event => event.data.source.senderSessionId), [child.id]);
  const postDrainDispatches = f.bodies.length;
  assert.equal(f.ctx.agents.get(started.childId), undefined);
  assert.equal(runtime.hasAdmission(child), false);
  await assert.rejects(owner.guardExecution(child));
  if (name === "dsmm-role-coding") {
    assert.equal(f.ctx.subagents.getProvider(name), foreign);
    await assert.rejects(f.ctx.subagents.sendMessage(root, started.childId, [{ type: "text", text: "Refuse role impersonation" }],
      { signal: t.signal }), { code: "UNAUTHORIZED" });
    assert.equal(f.bodies.length, postDrainDispatches);
    await t.test("native delivery evidence refuses a real same-ID replacement from another registry", async replacementTest => {
      const second = await nativeRootLlmFixture(replacementTest, { defaultActive: false }, { approvalPolicy: "ask" });
      const replacement = await second.ctx.agents.create({ sessionId: started.childId, meta: { cwd: second.workspace },
        agentOptions: { provider: "local", model: "root-model" } });
      replacementTest.after(() => replacement.dispose());
      const detach = f.ctx.agents.enter(replacement.agent);
      try {
        assert.equal(f.ctx.agents.get(started.childId), replacement.agent);
        assert.throws(() => owner.assert(replacement.agent), { code: "UNAUTHORIZED" });
        await assert.rejects(owner.guardExecution(child));
        await assert.rejects(f.ctx.subagents.sendMessage(root, started.childId, [{ type: "text", text: "Reject replacement" }],
          { signal: replacementTest.signal }));
        assert.equal(f.bodies.length, postDrainDispatches); assert.equal(second.bodies.length, 0);
      } finally { detach(); }
      await assert.rejects(owner.guardExecution(child));
    });
  }
  assert.deepEqual(f.errors, []);
}

test("installed inactive Deepwork preserves an exact foreign dsmm-role-coding continuable provider in full access", { skip: unavailable, timeout: 45000 }, async t => {
  await startAndDeliverForeignChild(t, "dsmm-role-coding");
});

test("native child delivery accepts live foreign continuable provenance despite a role-like provider prefix", { skip: unavailable, timeout: 45000 }, async t => {
  await startAndDeliverForeignChild(t, "dsmm-role-foreign-native");
});

test("installed inactive Deepwork preserves ordinary foreign native continuation and parent delivery", { skip: unavailable, timeout: 45000 }, async t => {
  await startAndDeliverForeignChild(t, "foreign-native");
});
