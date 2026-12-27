import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { renderPrompt } from "@deepseek-ai/dsh-system-prompt";
import { executeFixtureTool, nativeRoutingFixture } from "./native-routing-fixture.ts";
import type { DsmmProfileRuntime } from "../lib/profile-runtime.js";
import type { DshAgent } from "../lib/dsh-types.js";

test("headless dispatcher catalog is ready before assembly and retains role tools across idle Deepwork mode changes", async () => {
  const f = await nativeRoutingFixture({ defaultActive: true, roles: { "dsmm-cleanup-auditor": true } }, { headless: true });
  try {
    const agent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const admittedAgent = agent as unknown as DshAgent;
    const tools = agent.ctx.tools;
    const background = await executeFixtureTool(tools, { name: "dsmm_reviewer", callId: ToolCallId("default-background-rejected"), arguments: { description: "Explicit unsupported background", prompt: "No background permission", run_in_background: true }, agent, signal: new AbortController().signal });
    assert.equal(background.isError, true);
    assert.equal(f.agents.list().length, 1);
    const runtime = f.ctx.get("dsmmProfileRuntime") as DsmmProfileRuntime;
    const before = await runtime.getSession(admittedAgent);
    await runtime.selectMode({ sessionId: agent.id, active: false, expectedAdmissionEpoch: before.admissionEpoch, expectedModeRevision: before.deepwork!.revision }, admittedAgent);
    const hasAuditWorkflow = async () => renderPrompt(await f.ctx.systemPrompt.assemble({ scope: agent })).includes("<dsmm-cleanup-audit>");
    assert.equal(await hasAuditWorkflow(), false);
    assert.ok(tools.get("dsmm_cleanup_auditor", agent));
    assert.ok(tools.get("dsmm_reviewer", agent));
    const off = await runtime.getSession(admittedAgent);
    await runtime.selectMode({ sessionId: agent.id, active: true, expectedAdmissionEpoch: off.admissionEpoch, expectedModeRevision: off.deepwork!.revision }, admittedAgent);
    assert.equal(await hasAuditWorkflow(), true);
    assert.ok(tools.get("dsmm_reviewer", agent));
  } finally { await f.dispose(); }
});

test("native and headless dispatcher roots consume the same enabled role policy", async () => {
  const catalogs: string[][] = [];
  for (const headless of [false, true]) {
    const f = await nativeRoutingFixture({ defaultActive: true, roles: { "dsmm-builder": false } }, { headless });
    try {
      const agent = await f.create({ agentPreset: "dsmm-orchestrator" });
      const catalog = agent.ctx.tools.getAll(agent).map((tool) => tool.name).filter((name) => name.startsWith("dsmm_")).sort();
      assert.equal(catalog.includes("dsmm_builder"), false);
      const category = agent.ctx.tools.getAll(agent).find(row => row.name === "dsmm_category")!;
      assert.equal((category.parameters as { properties: { category: { enum: string[] } } }).properties.category.enum.includes("dsmm-cross-cutting"), false);
      catalogs.push(catalog);
    } finally { await f.dispose(); }
  }
  assert.deepEqual(catalogs[0], catalogs[1]);
});
