import assert from "node:assert/strict";
import { test } from "node:test";
import { registerRolePresets } from "../lib/preset-registry.js";
import { DSMM_ROLES } from "../lib/roles.js";
import type { RolePluginRow } from "../lib/roles.js";
import { DEFAULT_DSMM_SETTINGS, isRootRoleEnabled, resolveConfig } from "../lib/settings.js";
import type { DsmmSettings } from "../lib/settings.js";
import type { DshContext } from "../lib/dsh-types.js";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { executeFixtureTool, nativeRoutingFixture, headerRoutes, runFixtureTurn } from "./native-routing-fixture.ts";

type PresetDefinition = { id: string; name?: string; plugins?: RolePluginRow[] };

async function installRegistry(settings: DsmmSettings) {
  const definitions: PresetDefinition[] = [];
  let installer: ((ctx: DshContext) => unknown) | undefined;
  registerRolePresets({ inject(dependencies, callback) { assert.deepEqual(dependencies, ["agentPresets"]); installer = callback; } }, () => settings);
  assert.ok(installer);
  await installer({
    get: (name) => (name === "agentPresets" ? {
      async register(definition: PresetDefinition) { definitions.push(definition); return async () => {}; },
      composedPreset() { return undefined; }
    } : name === "agents" ? { list: () => [], get: () => undefined } : { guard: () => () => {} }) as never,
    on() {}
  });
  return definitions;
}

test("native DSH registration exposes only selectable compositions while delegated children keep role behavior", async () => {
  const definitions = await installRegistry(DEFAULT_DSMM_SETTINGS);

  const enabledDefinitions = DSMM_ROLES.filter((role) => isRootRoleEnabled(DEFAULT_DSMM_SETTINGS, role.id));
  assert.deepEqual(definitions.map((item) => item.id), enabledDefinitions.map((role) => role.id));
  assert.deepEqual(definitions.map((item) => item.name), enabledDefinitions.map((role) => role.name));
  assert.equal(enabledDefinitions.length, 1);
  const orchestrator = definitions.find((item) => item.id === "dsmm-orchestrator")!;
  assert.ok(orchestrator.plugins);
  assert.equal(orchestrator.plugins.some((item) => item.name === "@dsmm/dsmm/permission-fs"), true);
  assert.equal("roots" in orchestrator, false);
  const f = await nativeRoutingFixture();
  try {
    // Delegation roles are not registered presets, so forcing one as a root
    // fails closed at the native registry before any admission runs.
    await assert.rejects(f.create({ agentPreset: "dsmm-reviewer" }), /not-found|Unknown agent preset|not eligible.*root/iu);
    const root = await f.create({ agentPreset: "dsmm-orchestrator" });
    const enabled = DSMM_ROLES.filter(role => role.id !== "dsmm-orchestrator" && DEFAULT_DSMM_SETTINGS.roles[role.id]);
    const schemas = root.ctx.tools.getAll(root).filter(row => row.name.startsWith("dsmm_"));
    assert.deepEqual(schemas.map(row => row.name).sort(), [
      ...enabled.filter(role => role.kind === "role").map(role => role.id.replace(/-/gu, "_")), "dsmm_category"
    ].sort());
    const category = schemas.find(row => row.name === "dsmm_category")!;
    assert.deepEqual((category.parameters as { properties: { category: { enum: string[] } } }).properties.category.enum,
      enabled.filter(role => role.kind === "category").map(role => role.id));
    for (const schema of schemas) {
      const parameters = schema.parameters as { required: string[]; properties: Record<string, unknown> };
      assert.ok(parameters.required.includes("description") && parameters.required.includes("prompt"));
      assert.equal(Object.hasOwn(parameters.properties, "route"), false);
      assert.equal(Object.hasOwn(parameters.properties, "run_in_background"), false);
    }
    const child = await f.createAuxiliary("dsmm-plan-critic", undefined, "one-shot", root);
    try {
      const names = child.ctx.tools.getAll(child).map(schema => schema.name);
      assert.ok(names.includes("read") && names.includes("dsmm_code_search"));
      assert.equal((await executeFixtureTool(child.ctx.tools, { agent: child, name: "write", arguments: {}, callId: ToolCallId("registry-readonly"), signal: new AbortController().signal })).isError, true);
      await runFixtureTurn(child);
    } finally { await f.releaseAuxiliary(child); }
  } finally { await f.dispose(); }
});

test("dispatcher roots retain all other tools when the Host omits userQuestions", async () => {
  const inventories: string[][] = [];
  for (const withoutUserQuestions of [false, true]) {
    const f = await nativeRoutingFixture({}, { withoutUserQuestions });
    try {
      assert.equal(f.ctx.get("userQuestions") === undefined, withoutUserQuestions);
      const preset = await f.ctx.agentPresets.resolve("dsmm-orchestrator");
      assert.equal(preset.broken, undefined);
      const root = await f.create({ agentPreset: preset.id });
      assert.equal(f.ctx.agentPresets.composedPreset(root.ctx), preset.id);
      const names = root.ctx.tools.getAll(root).map(tool => tool.name);
      assert.equal(names.includes("ask_user_question"), !withoutUserQuestions);
      inventories.push(names.filter(name => name !== "ask_user_question").sort());
    } finally { await f.dispose(); }
  }
  assert.deepEqual(inventories[1], inventories[0]);
});

test("read-only restriction follows native blank preset switches without sticking to a write role", async () => {
  const events = new Map<string, (...args: any[]) => unknown>();
  let installer: ((ctx: DshContext) => unknown) | undefined;
  let selected: string = "dsmm-builder";
  const registry = {
    async register() { return async () => {}; },
    composedPreset() { return selected; }
  };
  const filters: unknown[] = [];
  let active = 0;
  const agent = { ctx: { tools: {
    get(name: string) { return ["write", "edit"].includes(name) ? {} : undefined; },
    restrict(filter: unknown) { filters.push(filter); active++; return () => { active--; }; }
  } } };
  registerRolePresets({ inject(_deps, callback) { installer = callback; } }, () => DEFAULT_DSMM_SETTINGS);
  assert.ok(installer);
  await installer({
    get: (name) => (name === "agentPresets" ? registry : name === "agents" ? { list: () => [agent], get: () => agent } : undefined) as never,
    on(event, callback, options) {
      assert.deepEqual(options, event === "tools/pre-execute" ? { global: true, prepend: true } : { global: true });
      events.set(event, callback);
    }
  });
  assert.deepEqual([...events.keys()].sort(), ["agent-preset/selected", "agent/created", "agent/disposed", "tools/change", "tools/pre-execute"]);
  events.get("agent/created")?.({ agent });
  assert.equal(active, 0);
  selected = "dsmm-plan-critic";
  events.get("tools/change")?.();
  assert.deepEqual(filters, [{ deny: ["write", "edit"] }]);
  assert.equal(active, 1);
  const preExecute = events.get("tools/pre-execute") as (execution: { name: string; agent: typeof agent }, next: () => Promise<{ kind: string }>) => Promise<{ kind: string }>;
  const allowed = async () => ({ kind: "allow" });
  assert.equal((await preExecute({ name: "write", agent }, allowed)).kind, "deny");
  assert.equal((await preExecute({ name: "dsmm_builder", agent }, allowed)).kind, "deny");
  assert.equal((await preExecute({ name: "read", agent }, allowed)).kind, "allow");
  events.get("agent-preset/selected")?.("session-id");
  assert.equal(active, 1, "duplicate signals cannot stack restrictions");
  selected = "dsmm-builder";
  events.get("tools/change")?.();
  assert.equal(active, 0, "returning to builder lifts the prior read-only mask");
  assert.equal((await preExecute({ name: "write", agent }, allowed)).kind, "allow");
  selected = "dsmm-reviewer";
  agent.ctx = {} as typeof agent.ctx;
  assert.throws(() => events.get("tools/change")?.());
  events.get("agent/disposed")?.({ agent });
});

test("native preset child inventory is profile-invariant, selectable-only and retains deployment disablement", async () => {
  const primary = { provider: "fixture", model: "review-primary", reasoningEffort: "max" };
  const settings = resolveConfig({ roles: { "dsmm-builder": false }, roleRouting: {
    "dsmm-reviewer": { primary }, "dsmm-builder": { primary: { provider: "fixture", model: "disabled-policy" } }
  } });
  const definitions = await installRegistry(settings);
  assert.deepEqual(definitions.map((definition) => definition.id), ["dsmm-orchestrator"]);
  // Delegation targets share their parent's standing composition even when
  // enabled, so they register no preset and no callable tool row.
  const enabled = await installRegistry(resolveConfig({ roles: { "dsmm-orchestrator": true, "dsmm-planner": true, "dsmm-builder": true, "dsmm-oracle": false } }));
  assert.deepEqual(enabled.map((definition) => definition.id), ["dsmm-orchestrator"]);
  assert.equal(enabled[0]!.plugins?.some((item) => !Array.isArray(item.config) && (item.config?.toolName === "dsmm_builder" || item.config?.toolName === "dsmm_oracle")), false);
  for (const toolTopology of ["per-role", "parameterized"] as const) {
    const f = await nativeRoutingFixture({ roles: { "dsmm-builder": false, "dsmm-oracle": false },
      subagents: { toolTopology }, roleRouting: settings.roleRouting });
    try {
      const root = await f.create({ agentPreset: "dsmm-orchestrator" });
      const tools = root.ctx.tools;
      const schemas = tools.getAll(root);
      if (toolTopology === "per-role") {
        assert.ok(tools.get("dsmm_reviewer", root));
        assert.equal(tools.get("dsmm_builder", root), undefined);
        assert.equal(tools.get("dsmm_oracle", root), undefined);
        assert.equal(tools.get("dsmm_cleanup_auditor", root), undefined);
      } else {
        const schema = schemas.find(row => row.name === "dsmm_role")!;
        const targets = (schema.parameters as { properties: { role: { enum: string[] } } }).properties.role.enum;
        assert.ok(targets.includes("dsmm-reviewer"));
        assert.equal(targets.includes("dsmm-builder") || targets.includes("dsmm-oracle"), false);
        assert.equal(targets.includes("dsmm-cleanup-auditor"), false);
      }
      const name = toolTopology === "per-role" ? "dsmm_reviewer" : "dsmm_role";
      const result = await executeFixtureTool(tools, { agent: root, name, arguments: { description: "Registry route admission", prompt: "Return useful local output",
        ...(toolTopology === "parameterized" ? { role: "dsmm-reviewer" } : {}) }, callId: ToolCallId("registry-review"), signal: new AbortController().signal });
      assert.equal(result.isError, false);
      assert.deepEqual(f.adapter.calls.map(({ provider, model, reasoningEffort }) => ({ provider, model, reasoningEffort })), [primary]);
      assert.deepEqual(headerRoutes(root), [], "child route admission does not modify the native root route");
      for (const role of ["dsmm-builder", "dsmm-oracle", "dsmm-cleanup-auditor"]) {
        await assert.rejects(f.subagents.startActivation({ provider: `dsmm-role-${role.slice(5)}`, label: "Disabled role", delivery: "caller", signal: new AbortController().signal,
          parent: root, prompt: [] }));
        const denied = await executeFixtureTool(tools, { agent: root, name: toolTopology === "per-role" ? role.replace(/-/gu, "_") : "dsmm_role",
          arguments: { description: "Disabled role", prompt: "No publication", role }, callId: ToolCallId(role), signal: new AbortController().signal });
        assert.equal(denied.isError, true);
      }
      assert.equal(f.adapter.calls.length, 1, "disabled roles cannot dispatch through aliases or providers");
      assert.deepEqual(f.agents.list(), [root]);
    } finally { await f.dispose(); }
  }
});
