import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { Context, symbols } from "@deepseek-ai/cordis";
import * as AgentInstructions from "@deepseek-ai/dsh-agent-instructions";
import * as Persona from "@deepseek-ai/dsh-persona";
import { createScope } from "@deepseek-ai/dsh-scope";
import { PersistedSessionDataService } from "@deepseek-ai/dsh-session-data-persisted";
import { SessionProjectionRegistry } from "@deepseek-ai/dsh-session-projection";
import { SystemPrompt, renderPrompt } from "@deepseek-ai/dsh-system-prompt";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { DSMM_ROLES, rolePluginRows, renderAgentCordis } from "../lib/roles.js";
import { buildRoleIdentity } from "../src/prompt-content.js";
import { registerRoleHarnessIdentity } from "../src/role-identity.js";
import { agentScopeService } from "../src/native-scope.js";
import { counterTools, executeFixtureTool, nativeFixturePlugin, nativeRoutingFixture, runFixtureTurn } from "./native-routing-fixture.ts";

test("native entry-list YAML parses nested role groups and agrees with the installed SDK's exported standard defaults", async () => {
  const sdk = createRequire(process.env.DSMM_TEST_DSH_ENTRY ?? import.meta.url);
  const include = await nativeFixturePlugin("@deepseek-ai/cordis-plugin-include", "@deepseek-ai/dsh-agent-preset-registry");
  const registry = await nativeFixturePlugin("@deepseek-ai/dsh-agent-preset-registry");
  const standard = include.parseEntryYaml(readFileSync(sdk.resolve("@deepseek-ai/dsh-web-app/presets/standard.patch.yml"), "utf8"))[0].insert[0].config.plugins;
  for (const role of DSMM_ROLES) {
    const parsed = include.parseEntryYaml(renderAgentCordis(role));
    assert.equal(registry.entryListProblem(parsed), undefined, role.id);
    // Only the two renderer-owned platform expressions are normalized. No
    // arbitrary YAML expression or installed standard expression is evaluated.
    for (const row of parsed) {
      if (row.id === "tool-bash" || row.id === "tool-pwsh") {
        assert.equal(row.disabled.__jsExpr, `process.platform ${row.id === "tool-bash" ? "===" : "!=="} 'win32'`);
        row.disabled = row.id === "tool-bash" ? process.platform === "win32" : process.platform !== "win32";
      }
    }
    assert.deepEqual(parsed, rolePluginRows(role), role.id);
  }
  const rows = rolePluginRows(DSMM_ROLES[0]);
  for (const id of ["compaction", "tool-ask-user", "tool-todo"]) assert.deepEqual(rows.find((row) => row.id === id), standard.find((row: { id: string }) => row.id === id));
  const planning = rows.find((row) => row.id === "planning")!;
  assert.ok(Array.isArray(planning.config));
  assert.ok(planning.config[0].config && !Array.isArray(planning.config[0].config));
});

test("built-in Chat native allow filters plugin calls and model guidance without affecting standard", async t => {
  const sdk = createRequire(process.env.DSMM_TEST_DSH_ENTRY ?? import.meta.url);
  const version = sdk("@deepseek-ai/dsh-web-app/package.json").version;
  if (["0.3.0-rc.1", "0.3.0-rc.2"].includes(version)) return t.skip("Chat tool filtering requires DSH 0.3.0-rc.3 or later");
  const include = await nativeFixturePlugin("@deepseek-ai/cordis-plugin-include", "@deepseek-ai/dsh-agent-preset-registry");
  const chat = include.parseEntryYaml(readFileSync(sdk.resolve("@deepseek-ai/dsh-web-app/presets/chat.patch.yml"), "utf8"))[0].insert[0].config;
  const plugins = ["team_task_list", "cua_run_code"];
  const calls: string[] = [];
  const f = await nativeRoutingFixture({}, {
    fixtureTools: counterTools(plugins, calls),
    async beforeDsmm(ctx) {
      ctx.provide("agentTeams", { isEnabled: () => true });
      ctx.provide("web", { searchReady: async () => true, fetchReady: async () => true });
      await ctx.agentPresets.register({ id: chat.id, name: "Chat", description: "Native Chat tools",
        plugins: chat.plugins.filter((row: { id: string }) => row.id === "tool-registry-native" || row.id === "tool-web") });
    }
  });
  try {
    const ordinary = await f.create({ agentPreset: "standard" });
    const agent = await f.create({ agentPreset: "chat" });
    const invoke = (caller: Agent, name: string) => executeFixtureTool(caller.ctx.tools, {
      agent: caller, name, arguments: {}, callId: ToolCallId(`${caller.id}-${name}`), signal: new AbortController().signal
    });
    for (const name of plugins) {
      assert.equal((await invoke(ordinary, name)).isError, false);
      assert.equal((await invoke(agent, name)).isError, true);
    }
    assert.deepEqual(calls, plugins);
    await runFixtureTurn(ordinary);
    await runFixtureTurn(agent);
    const [standardRequest, chatRequest] = f.adapter.calls;
    assert.match(JSON.stringify(standardRequest.messages), /<dsmm-native-teams>/);
    assert.deepEqual(chatRequest.tools?.map(tool => tool.name).sort(), ["web_fetch", "web_search"]);
    assert.doesNotMatch(JSON.stringify(chatRequest.messages), /<dsmm-native-teams>|team_task_list|cua_run_code|<dsmm-admitted-delegation>/);
  } finally { await f.dispose(); }
});

interface NativeCommands {
  list(agent: Agent): ReadonlyArray<{ name: string }>;
  execute(agent: Agent, line: string, attachments: [], signal: AbortSignal): Promise<{ result: { kind: string; text?: string } } | undefined>;
}
interface NativePlanMode {
  get(agent: Agent): { active: boolean; pending?: boolean };
  set(agent: Agent, active: boolean): string;
}
interface NativePruner {
  config: { thresholdChars: number; headChars: number; tailChars: number };
  pruneContent(blocks: Array<{ type: "text"; text: string }>): Array<{ type: "text"; text: string }> | null;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    planMode: NativePlanMode;
    toolResultPruner: NativePruner;
    compaction: object;
  }
}

test("native status commands project only this root's callable targets, routing and direct catalog", async () => {
  const f = await nativeRoutingFixture({ locale: "en", roles: { "dsmm-quick": true },
    subagents: { nativeModelRouting: { enabled: false } },
    roleRouting: {
      "dsmm-orchestrator": { primary: { provider: "fixture", model: "configured-only" } },
      "dsmm-quick": { levels: { high: { reasoningEffort: "high" } } }
    }
  });
  try {
    const commands = f.ctx.get("commands") as NativeCommands;
    const root = await f.create({ agentPreset: "dsmm-orchestrator" });
    const other = await f.create({ agentPreset: "standard" });
    const query = async (agent: Agent, view: string) => {
      const response = await commands.execute(agent, `/dsmm-status ${view}`, [], new AbortController().signal);
      assert.equal(response?.result.kind, "success", view);
      return response!.result.text!;
    };
    const checkPermissions = (text: string, preset: string, mode: string, policy: string) => {
      const lines = text.split("\n");
      assert.ok(lines.includes(`Native permission preset: ${preset}`));
      assert.ok(lines.includes(`Standing sandbox mode: ${mode}`));
      assert.ok(lines.includes(`Approval policy: ${policy}`));
      assert.ok(!text.includes(f.profileDir));
    };
    const brief = await query(root, "brief");
    assert.match(brief, /dsmm-orchestrator/);
    checkPermissions(brief, "unknown", "unknown", "unknown");
    const roles = await query(root, "roles");
    assert.match(roles, /dsmm_category.*dsmm-quick \(normal, high\)/);
    assert.doesNotMatch(roles, /dsmm-orchestrator/);
    assert.doesNotMatch(await query(other, "roles"), /dsmm-quick/);
    const runtime = f.ctx.dsmmSubagentRoutingRuntime;
    await runtime.updateSession(root, { sessionId: root.id, enabled: true }, f.ctx.dsmmNativeAdmission.assert(root).settings);
    const routing = await query(root, "routing");
    assert.equal(routing.split("configured-only").length, 2, "configuration is not an observed request");
    assert.match(routing, /: on\b/);
    assert.match(await query(other, "routing"), /: off\b/);
    assert.match(await query(root, "profiles"), /global-default/);
    assert.match(await query(root, "agents"), /: 0\b/);
    assert.equal(f.adapter.calls.length, 0);
    const child = await f.createAuxiliary("dsmm-quick", undefined, "continuable", root);
    try {
      assert.ok((await query(root, "agents")).includes(child.id));
      assert.ok(!(await query(other, "agents")).includes(child.id));
      f.ctx.provide("permissionPresets", { current: (session: Agent["session"]) => session === child.session ? "auto" : "custom" });
      f.ctx.provide("sandboxPolicy", { resolve: ({ session }: { session: Agent["session"] }) => ({
        mode: session === child.session ? "danger-full-access" : "workspace-write", workspaceRoot: f.profileDir
      }) });
      const config: { policy?: string } = {};
      f.ctx.provide("approval", { config, overrideOf: (session: Agent["session"]) => session === child.session ? "never" : undefined });
      checkPermissions(await query(root, "brief"), "custom", "workspace-write", "ask");
      config.policy = "ask";
      checkPermissions(await query(child, "brief"), "auto", "danger-full-access", "never");
      config.policy = "never";
      checkPermissions(await query(root, "brief"), "custom", "workspace-write", "never");
    } finally { await f.releaseAuxiliary(child); }
  } finally { await f.dispose(); }
});

test("first real DW compositions expose scoped native compact/plan/interaction without automatic model calls; children keep their own ceilings (planner read-only, quick native write)", async () => {
  const f = await nativeRoutingFixture({ roles: { "dsmm-planner": true, "dsmm-quick": true } }, { nativePresets: true, nativeFs: true, nativeJobs: true, async beforeDsmm(ctx) {
    const denied = async (): Promise<never> => { throw new Error("fixture forbids external web/shell/subprocess work"); };
    ctx.provide("web", { search: denied, fetch: denied });
    ctx.provide("subprocess", { spawn: denied });
    ctx.provide("shell", { execute: denied });
    ctx.provide("shellEnv", { resolve: denied });
  } });
  try {
    const presets = f.ctx.get("agentPresets")!;
    const commands = f.ctx.get("commands") as NativeCommands;
    const roots = await Promise.all(["dsmm-orchestrator", "dsmm-orchestrator"].map((agentPreset) => f.create({ agentPreset, cwd: f.profileDir })));
    const compactions: unknown[] = [];
    const planners: NativePlanMode[] = [];
    for (const agent of roots) {
      assert.equal((await presets.resolve(presets.composedPreset(agent.ctx))).broken, undefined);
      const tools = presets.serviceFor(agent, "tools") ?? agent.ctx.get("tools")!;
      const names = tools.getAll(agent).map((schema) => schema.name);
      assert.ok(names.includes("ask_user_question"));
      assert.equal(names.includes("exit_plan_mode"), false);
      assert.equal(names.includes("todo_write"), presets.composedPreset(agent.ctx) !== "dsmm-planner");
      assert.equal(names.includes("compact"), false, "/compact is a human command, not a model tool");
      for (const name of ["plan", "compact"]) assert.equal(commands.list(agent).filter((command) => command.name === name).length, 1);
      assert.deepEqual((await commands.execute(agent, "/compact", [], new AbortController().signal))?.result, { kind: "success", text: "No compactable history yet." });
      assert.equal(agent.session.snapshotEvents().filter((event) => event.type === "command/run" && event.data.name === "compact").length, 1);
      const pruner = presets.serviceFor(agent, "toolResultPruner") as NativePruner | undefined;
      assert.ok(pruner);
      assert.deepEqual(pruner.config, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 });
      assert.equal(pruner.pruneContent([{ type: "text", text: "x".repeat(8192) }]), null);
      const pruned = pruner.pruneContent([{ type: "text", text: "H".repeat(4096) + "M".repeat(4096) + "T".repeat(1024) }])!;
      assert.equal(pruned[0].text, "H".repeat(4096) + "\n\n[... tool result middle pruned ...]\n\n" + "T".repeat(1024));
      compactions.push(presets.serviceFor(agent, "compaction"));
      planners.push(presets.serviceFor(agent, "planMode") as NativePlanMode);
    }
    assert.ok(compactions.every(Boolean));
    const implementation = (service: object) => Reflect.get(service, symbols.original) ?? service;
    assert.equal(new Set(compactions.map((service) => implementation(service as object))).size, 1, "one dispatcher preset realm, shared by both roots without leaking to the Host");
    assert.equal(new Set(planners.map(implementation)).size, 1);
    assert.equal(f.ctx.get("compaction"), undefined, "no compaction service leaks to the Host realm");
    assert.equal(f.ctx.get("planMode"), undefined, "no plan service leaks to the Host realm");
    const [first, second] = roots;
    const todos = [
      { content: "[preset] [inspect] to [scope defaults] - expect [native rows]", status: "in_progress" },
      { content: "[preset] [verify] to [retain authority] - expect [no mutation]", status: "in_progress" }
    ];
    const tools = presets.serviceFor(first, "tools") ?? first.ctx.get("tools")!;
    const result = await executeFixtureTool(tools, { agent: first, name: "todo_write", arguments: { todos }, callId: ToolCallId("native-default-todo"), signal: new AbortController().signal });
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.deepEqual(first.session.snapshotEvents().filter((event) => event.type === "todo/write").at(-1)?.data.todos, todos);
    assert.equal(second.session.snapshotEvents().some((event) => event.type === "todo/write"), false, "shared preset never shares the session's todo list");
    await commands.execute(first, "/plan", [], new AbortController().signal);
    assert.equal(planners[0].get(first).active, true);
    assert.equal(planners[1].get(second).active, false);
    assert.ok(tools.get("exit_plan_mode", first));
    assert.equal(tools.get("exit_plan_mode", second), undefined);
    assert.equal(f.adapter.calls.length, 0, "human commands/pruning/todo do not invoke an LLM");
    const planner = await f.createAuxiliary("dsmm-planner", undefined, "one-shot", first);
    try {
      const plannerTools = presets.serviceFor(planner, "tools") ?? planner.ctx.get("tools")!;
      const sentinel = join(f.profileDir, "planner-denied-sentinel");
      const denied = await executeFixtureTool(plannerTools, { agent: planner, name: "write", arguments: { file_path: sentinel, content: "must not execute" }, callId: ToolCallId("native-default-planner-denied"), signal: new AbortController().signal });
      assert.equal(denied.isError, true);
      assert.equal(existsSync(sentinel), false);
    } finally { await f.releaseAuxiliary(planner); }
    const quick = await f.createAuxiliary("dsmm-quick", undefined, "one-shot", first);
    try {
      assert.equal(presets.composedPreset(quick.ctx), presets.composedPreset(first.ctx), "a delegation child shares its parent's standing composition");
      assert.notEqual(presets.serviceFor(quick, "compaction"), undefined, "the shared standing composition serves every delegated child alike");
      const path = join(f.profileDir, "quick-write-proof");
      const written = await executeFixtureTool(quick.ctx.tools, { agent: quick, name: "write", arguments: { file_path: path, content: "QUICK_WRITE_PROOF" }, callId: ToolCallId("native-default-quick-write"), signal: new AbortController().signal });
      assert.equal(written.isError, false, JSON.stringify(written));
      assert.equal(readFileSync(path, "utf8"), "QUICK_WRITE_PROOF");
      await runFixtureTurn(quick);
      assert.deepEqual(f.adapter.calls.map(call => call.sessionId), [planner.id, quick.id]);
    } finally { await f.releaseAuxiliary(quick); }
    const offers: boolean[] = [];
    f.adapter.beforeStream = async () => {
      planners[1].set(second, true);
      offers.push(tools.get("exit_plan_mode", second) !== undefined);
      planners[1].set(second, false);
      offers.push(tools.get("exit_plan_mode", second) !== undefined);
    };
    await runFixtureTurn(second);
    assert.deepEqual(offers, [true, false], "cancelling a pending first entry withdraws the native exit tool");
    assert.ok(tools.get("exit_plan_mode", first));
  } finally { await f.dispose(); }
});

test("dispatcher inherits Host-wide Goal without a standard declaration or a second registration", async () => {
  const sdk = createRequire(process.env.DSMM_TEST_DSH_ENTRY ?? import.meta.url);
  const web = createRequire(sdk.resolve("@deepseek-ai/dsh-web-app/package.json"));
  const command = web.resolve("@deepseek-ai/dsh-command-goal");
  const f = await nativeRoutingFixture({}, { nativeFs: true, async beforeDsmm(ctx) {
    const service = await nativeFixturePlugin("@deepseek-ai/dsh-goal", command);
    await ctx.plugin(service.default, { defaultMaxGoalRounds: 17 }).await();
    await ctx.plugin(await nativeFixturePlugin(web.resolve("@deepseek-ai/dsh-tool-goal")), {}).await();
    ctx.plugin(await nativeFixturePlugin(command));
  } });
  try {
    const root = await f.create({ agentPreset: "dsmm-orchestrator" });
    const commands = f.ctx.get("commands") as NativeCommands;
    assert.equal(commands.list(root).filter(row => row.name === "goal").length, 1);
    assert.equal((await commands.execute(root, "/goal Verify the dispatcher", [], new AbortController().signal))?.result.kind, "success");
    let step = 0;
    f.adapter.streamChunks = async function* () {
      if (step++ === 0) {
        const id = ToolCallId("read-inherited-goal");
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id, name: "get_goal", arguments: "{}" } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else {
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "block-end", index: 0, block: { type: "text", text: "Done" } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    };
    await runFixtureTurn(root);
    const result = root.session.snapshotEvents().find(row => row.type === "tool/result" && row.data.message.toolCallId === "read-inherited-goal");
    assert.ok(result?.type === "tool/result" && !result.data.message.isError);
    const content = result.data.message.content[0];
    assert.equal(content.type, "text");
    const { goal } = JSON.parse(content.text);
    assert.deepEqual([goal.objective, goal.maxGoalRounds], ["Verify the dispatcher", 17]);
  } finally { await f.dispose(); }
});

test("globally disabled DW module adds no role presets or standard capability groups", async () => {
  const f = await nativeRoutingFixture({}, { nativePresets: true, spawn: false, async beforeDsmm(ctx) {
    const profile = ctx.get("profileContext") as { home: string };
    const directory = join(profile.home, "plugins", "dsmm");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "config.json"), JSON.stringify({ modules: { deepwork: { enabled: false } } }), { flag: "wx" });
  } });
  try {
    assert.deepEqual((await f.ctx.get("agentPresets")!.list()).map((preset) => preset.id), ["standard"]);
    const agent = await f.create({ agentPreset: "standard" });
    const names = f.tools.getAll(agent).map((schema) => schema.name);
    for (const name of ["todo_write", "ask_user_question", "exit_plan_mode"]) assert.equal(names.includes(name), false);
    assert.equal((f.ctx.get("commands") as NativeCommands).list(agent).some((command) => command.name === "compact" || command.name === "plan"), false);
    assert.equal(f.adapter.calls.length, 0);
  } finally { await f.dispose(); }
});

test("native role persona and instruction compositions accept required Config fields and assemble one shadowable identity", async () => {
  const ctx = new Context();
  try {
    await ctx.plugin(PersistedSessionDataService).await();
    await ctx.plugin(SessionProjectionRegistry).await();
    await ctx.plugin(SystemPrompt, {}).await();
    const ordinaryKey = {};
    const ordinary = createScope(ctx, ordinaryKey);
    await ordinary.ctx.plugin(Persona, { prefix: "Ordinary native persona" }).await();
    const nativePrompt = renderPrompt(await ctx.systemPrompt.assemble({ scope: ordinaryKey }));
    ctx.systemPrompt.section({ name: "fixture:tool-guidance", order: 1000, text: "Native tool guidance" });
    for (const role of DSMM_ROLES) {
      const key = { ctx: undefined as unknown as Context };
      const scope = createScope(ctx, key);
      key.ctx = scope.ctx;
      const rows = rolePluginRows(role);
      const persona = rows.find((row) => row.id === "persona");
      const instructions = rows.find((row) => row.id === "agent-instructions");
      assert.ok(persona && instructions);
      const personaFiber = scope.ctx.plugin(Persona, persona.config as unknown as Persona.Config);
      const instructionsFiber = scope.ctx.plugin(AgentInstructions, instructions.config as unknown as AgentInstructions.Config);
      const activation = await Promise.allSettled([personaFiber.await(), instructionsFiber.await()]);
      const failures = activation.flatMap((result) => result.status === "rejected" ? [String(result.reason)] : []);
      assert.deepEqual(failures, [], `${role.id} native composition failed Config validation or activation`);
      scope.ctx.get("systemPrompt")!.section({ name: "fixture:workspace-instructions", order: 50, text: "Native workspace instructions" });
      const disposeIdentity = registerRoleHarnessIdentity(scope.ctx.get("systemPrompt")!, role.id);
      const prompt = await ctx.systemPrompt.assemble({ scope: key });
      assert.equal(prompt.sections[0]?.name, "harness:identity");
      assert.equal(prompt.sections[0]?.text, `You are ${role.name}.`);
      assert.ok(renderPrompt(prompt).startsWith(buildRoleIdentity(role)));
      assert.equal(renderPrompt(prompt).split(buildRoleIdentity(role)).length - 1, 1, `${role.id} identity must be assembled once`);
      assert.equal(prompt.sections.find((section) => section.name === Persona.PERSONA_PREFIX_SECTION)?.text, role.persona);
      assert.ok(renderPrompt(prompt).includes("Native workspace instructions"));
      assert.ok(renderPrompt(prompt).includes("Native tool guidance"));
      assert.equal(renderPrompt(await ctx.systemPrompt.assemble({ scope: ordinaryKey })), `${nativePrompt}\n\nNative tool guidance`);
      const childRole = DSMM_ROLES[(DSMM_ROLES.indexOf(role) + 1) % DSMM_ROLES.length]!;
      const child = { ctx: undefined as unknown as Context };
      child.ctx = createScope(scope.ctx, child, { parent: key }).ctx;
      const generation = child.ctx.plugin((scope: Context) => {
        registerRoleHarnessIdentity(agentScopeService(scope, "systemPrompt")!, childRole.id, true);
      });
      await generation.await();
      const childPrompt = await ctx.systemPrompt.assemble({ scope: child });
      assert.equal(childPrompt.sections[0]?.text, `You are ${childRole.name}.`);
      assert.equal(childPrompt.sections.find((section) => section.name === Persona.PERSONA_PREFIX_SECTION)?.text, childRole.persona);
      assert.equal(renderPrompt(childPrompt).split(buildRoleIdentity(childRole)).length - 1, 1, `${childRole.id} child identity must be assembled once`);
      assert.equal(renderPrompt(childPrompt).includes(buildRoleIdentity(role)), false, "child must shadow the parent identity");
      assert.equal(renderPrompt(await ctx.systemPrompt.assemble({ scope: key })), renderPrompt(prompt), "child registration must not change the parent");
      await generation.dispose();
      assert.equal(renderPrompt(await ctx.systemPrompt.assemble({ scope: child })), renderPrompt(prompt), "retiring the generation restores inherited sections on the same child");
      disposeIdentity();
      const restored = await ctx.systemPrompt.assemble({ scope: key });
      assert.equal(restored.sections[0]?.text, (await ctx.systemPrompt.assemble()).sections[0]?.text);
    }
  } finally {
    await ctx.fiber.dispose();
  }
});
