import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { installModelSelection } from "@deepseek-ai/dsh-agent";
import { LlmRuntime, createUserMessage } from "@deepseek-ai/dsh-llm";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { DsmmNativeLlmRuntime } from "@dsmm/dsmm/llm-runtime";
import { DSMM_TUI_CONTRIBUTIONS } from "./lib/tui-actions.js";
import { nativeIsOwnedBy } from "./lib/native-ownership.js";

export const inject = ["llm", "agents", "tools", "subagents", "dsmmProfileRuntime"];
const record = value => appendFileSync(process.env.DSMM_HOST_EVIDENCE, `${JSON.stringify(value)}\n`);

export async function apply(ctx, config) {
  assert.ok(ctx.llm instanceof LlmRuntime, "probe and Host must use the same anchor LLM class");
  const dsmm = ctx.llm instanceof DsmmNativeLlmRuntime;
  assert.equal(dsmm, config.owner === "dsmm", "actual LLM service identity must match the cold composition");
  record({ type: "owner", owner: dsmm ? "dsmm" : "official" });
  ctx.on("session/event", (session, event) => {
    if (event.type === "tool/result" && event.data.error) record({ type: "tool-error", sessionId: session.id,
      callId: event.data.message.toolCallId, code: event.data.error.code });
  });
  ctx.on("agent/created", async ({ agent }) => {
    if (agent.session.header.origin === "subagent") return;
    // Headless does not compose the registry's default preset on CLI roots.
    if (config.rootPreset) await ctx.get("agentPresets").mount(agent.ctx, config.rootPreset);
    await agent.ctx.plugin(ScopedProbe).await();
    if (config.requestControls) agent.ctx.on("agent/request", async (_frame, next) => ({ ...await next(), temperature: 0, maxTokens: 90 }));
    if (config.residentChild && typeof agent.model?.select === "function") await agent.ctx.plugin(ResidentChildProbe).await();
  }, { global: true, prepend: true });
  if (config.rootPreset) ctx.tools.register(defineTool({
    name: "host_boundary_resume", description: "Resume an isolated root session without a new model selection",
    parameters: { sessionId: { type: "string", required: true }, prompt: { type: "string", required: true } },
    output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
    async execute({ sessionId, prompt }) {
      const handle = await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: { provider: "local", model: "native-model" },
        setup(scope) { installModelSelection(scope, { current: undefined, assembled: undefined }); } });
      try {
        assert.equal(handle.agent.id, sessionId);
        handle.agent.followup(createUserMessage({ content: [{ type: "text", text: prompt }], source: { kind: "user" } }));
        await handle.agent.whenIdle();
        const terminal = handle.agent.session.snapshotEvents().findLast(event => event.type === "turn/end");
        assert.equal(terminal?.data.reason.kind, "completed", JSON.stringify(terminal));
        return sessionId;
      } finally { await handle.dispose(); }
    }
  }));
  if (!config.lifecycle) return;
  let command;
  const choices = [];
  ctx.provide("tuiDialogs", {
    async select({ options }) {
      const choice = choices.shift();
      const id = choice === "default" ? options[0]?.id : choice;
      assert.ok(options.some(option => option.id === id), `expected dialog option ${id}`);
      return id;
    },
    async confirm() { return true; },
    async input() { assert.fail("profile selection does not require free text"); }
  });
  ctx.provide("tuiPluginHost", {
    generationId: "host-boundaries", grants: { allows: (_ctx, permission, id) => permission === "commands.invoke" && id === DSMM_TUI_CONTRIBUTIONS.manage },
    registerCommand(_ctx, id, definition) {
      assert.equal(id, DSMM_TUI_CONTRIBUTIONS.manage);
      command = definition;
      return () => { command = undefined; };
    }
  });
  ctx.tools.register({
    name: "host_boundary_lifecycle", description: "Exercise isolated public SDK root lifecycle boundaries", parameters: {},
    output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
    async execute() {
      return lifecycle(ctx, async (agent, modelAction) => {
        assert.equal(command?.name, "dsmm");
        choices.push("session", "profile:0");
        if (modelAction) choices.push(modelAction);
        const result = await command.handler({ agent, rawInput: "profiles" });
        assert.equal(result.kind, "success", result.text);
        assert.equal(choices.length, 0);
      });
    }
  });
}

async function lifecycle(ctx, applyProfile) {
  const ref = { current: undefined, assembled: undefined };
  const handle = await ctx.agents.create({
    sessionId: `session-${randomUUID()}`, meta: { cwd: process.cwd() },
    agentOptions: { provider: "local", model: "native-model" },
    setup(scope) { installModelSelection(scope, ref); }
  });
  const agent = handle.agent;
  const profiles = ctx.get("dsmmProfileRuntime");
  const fixedSelection = typeof agent.model?.select === "function";
  const pick = model => {
    assert.equal(agent.status, "idle");
    const selection = { provider: "local", model };
    if (fixedSelection) agent.model.select(selection);
    else { ref.current = selection; agent.session.append("model/selection", selection); }
  };
  const turn = async label => {
    assert.equal(agent.status, "idle");
    agent.followup(createUserMessage({ content: [{ type: "text", text: `host-boundary-lifecycle:${label}` }], source: { kind: "user" } }));
    await agent.whenIdle();
    const terminal = agent.session.snapshotEvents().findLast(event => event.type === "turn/end");
    assert.equal(terminal?.data.reason.kind, "completed", JSON.stringify(terminal));
    record({ type: "lifecycle", label, sessionId: agent.id });
  };
  const mode = async active => {
    const state = await profiles.getSession(agent);
    const result = await profiles.selectMode({ sessionId: agent.id, active, expectedAdmissionEpoch: state.admissionEpoch,
      expectedModeRevision: state.deepwork.revision }, agent);
    assert.equal(result.deepwork.active, active);
  };
  try {
    await turn("initial");
    const saved = await profiles.save({ id: "host-boundary-profile", expectedRevision: null, content: JSON.stringify({
      version: 1, id: "host-boundary-profile", settings: { roleRouting: {
        "dsmm-orchestrator": { primary: { provider: "local", model: "fallback-model" } }
      } }
    }) });
    const before = await profiles.getSession(agent);
    record({ type: "lifecycle-capability", sessionId: agent.id, fixedSelection, canApplyOverlay: before.canApplyOverlay });
    if (before.canApplyOverlay) {
      await applyProfile(agent, fixedSelection ? "default" : undefined);
      const applied = await profiles.getSession(agent);
      assert.notEqual(applied.admissionEpoch, before.admissionEpoch);
      assert.equal(applied.selection.selectedId, saved.id);
      assert.equal(applied.profileModel.model, "fallback-model");
      await turn("profile-applied");
      if (fixedSelection) await applyProfile(agent, "apply-model");
      else pick("fallback-model");
    } else {
      assert.equal(before.applyOverlayUnavailableReason, "runtime-unavailable");
      await assert.rejects(profiles.selectSession({ sessionId: agent.id, id: saved.id, expectedRevision: saved.revision,
        expectedSelectionRevision: before.selection.selectionRevision, expectedAdmissionEpoch: before.admissionEpoch }, agent), { code: "unavailable" });
      assert.equal((await profiles.getSession(agent)).admissionEpoch, before.admissionEpoch);
      await turn("configuration-retained");
      pick("fallback-model");
    }
    await turn("profile-model");
    pick("child-model"); await turn("picker-next-turn");
    await mode(false); await turn("mode-off");
    await mode(true); await turn("mode-on");
    return "host-boundary-lifecycle-complete";
  } finally { await handle.dispose(); }
}

function ResidentChildProbe(ctx) {
  ctx.tools.register({
    name: "host_boundary_child_next_turn", description: "Select and continue the exact owned idle resident child", parameters: {},
    output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
    async execute(_args, exec) {
      const parent = exec.agent;
      assert.equal(ctx.agents.get(parent.id), parent);
      const children = ctx.agents.list().filter(child => nativeIsOwnedBy(ctx.agents, child.id, parent));
      assert.equal(children.length, 1, "the exact parent must own one real resident child");
      const child = children[0];
      await child.whenIdle();
      assert.equal(child.status, "idle");
      const first = child.session.snapshotEvents().findLast(event => event.type === "turn/end");
      assert.equal(first?.data.reason.kind, "completed", JSON.stringify(first));
      assert.equal(typeof child.model?.select, "function");
      child.model.select({ provider: "local", model: "fallback-model" });
      child.followup(createUserMessage({ content: [{ type: "text", text: "host-boundary-child-manual-next-turn" }], source: { kind: "user" } }));
      await child.whenIdle();
      const terminal = child.session.snapshotEvents().findLast(event => event.type === "turn/end");
      assert.notEqual(terminal.seq, first.seq, "the same resident child must settle a second turn");
      assert.equal(terminal.data.reason.kind, "completed", JSON.stringify(terminal));
      const answer = child.session.snapshotEvents().findLast(event => event.type === "assistant/message");
      assert.ok(answer?.data.message.content.some(block => block.type === "text" && block.text === "host-boundary-child-second-complete"));
      record({ type: "resident-child", parentId: parent.id, childId: child.id, completedTurns: 2 });
      return "host-boundary-child-manual-complete";
    }
  });
}

function ScopedProbe(ctx) {
  ctx.on("agent/status", ({ agent, status }) => {
    if (status !== "running") return;
    const fixedSelection = typeof agent.model?.select === "function";
    record({ type: "running", sessionId: agent.id, fixedSelection });
  });
}
