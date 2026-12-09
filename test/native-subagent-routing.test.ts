import assert from "node:assert/strict";
import { test } from "node:test";
import { Context } from "@deepseek-ai/cordis";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import * as ToolSubagent from "@deepseek-ai/dsh-tool-subagent";
import SubagentModelSelectionConfig from "@deepseek-ai/dsh-tool-subagent/model-selection-settings";
import { TypertGatewayService } from "@deepseek-ai/dsh-api-gateway";
import { RemoteAccessService } from "@deepseek-ai/dsh-api-remote-access";
import * as NativeConnection from "@deepseek-ai/dsh-client-connection";
import { TypertRegistry } from "@deepseek-ai/dsh-typert-registry";
import { createRequire } from "node:module";
import type { Service } from "@deepseek-ai/cordis";
import { DSMM_ROLES } from "../src/roles.ts";
import { createStarterSubagentRoutingProfile, formatSubagentRoutingProfileJsonc } from "../src/subagent-routing-profiles.ts";
import { SUBAGENT_ROUTING_HOST, SUBAGENT_ROUTING_REMOTE } from "../src/subagent-routing-remote.ts";
import { TYPERT_HOST } from "../src/profile-remote.ts";
import { ROLE_CONTROL_HOST } from "../src/role-control-remote.ts";
import { PERMISSION_HOST } from "../src/permission-remote.ts";
import { executeFixtureTool, nativeRoutingFixture, runFixtureTurn } from "./native-routing-fixture.ts";
import { nativeConfigRun } from "./native-config-fixture.ts";
import { resolveConfig } from "../src/settings.ts";

const orchestratorRole = DSMM_ROLES.find(role => role.id === "dsmm-orchestrator")!;

async function mountNativeSubagentTool(
  agentCtx: Context,
  agent: { session: Parameters<typeof ToolSubagent.apply>[2] },
  config: { provider: string; modelSelectionSettings: boolean; maxDepth: number },
) {
  const nativeConfig = {
    provider: config.provider,
    modelSelectionSettings: config.modelSelectionSettings,
    modelSelection: config.modelSelectionSettings,
    modelDiscovery: config.modelSelectionSettings,
    maxDepth: config.maxDepth,
  };
  await agentCtx.plugin({
    name: "test-tool-subagent",
    inject: ToolSubagent.inject,
    apply: (scopedCtx) => ToolSubagent.apply(scopedCtx, nativeConfig as never, agent.session),
  }).await();
}

async function installRoutingProfile(
  f: Awaited<ReturnType<typeof nativeRoutingFixture>>,
  id: string,
  quickChain: Array<{ provider: string; model: string; reasoningEffort?: string }>,
  notes?: string,
) {
  const runtime = f.ctx.dsmmSubagentRoutingRuntime;
  const doc = createStarterSubagentRoutingProfile(id, `Profile ${id}`);
  doc.categories.quick.chain = quickChain;
  doc.categories.quick.difficulties = {
    low: { reasoningEffort: "low" },
    high: { provider: "fixture", model: "allowed-strong", reasoningEffort: "high" },
  };
  if (notes) doc.notes = notes;
  const before = await runtime.describe();
  const saved = await runtime.save({
    id,
    content: formatSubagentRoutingProfileJsonc(doc),
    expectedRevision: before.profiles.find(p => p.id === id)?.revision ?? null,
  });
  await runtime.select({
    id,
    expectedRevision: saved.revision,
    expectedSelectionRevision: before.selectionRevision,
  });
  return saved;
}

test("non-role Agent injects DSH-filtered subagent routing guidance, freezes per-session capture, and respects DSH toggle", { timeout: 25000 }, async () => {
  const f = await nativeRoutingFixture(
    { defaultActive: false, subagents: { nativeModelRouting: { enabled: true, orchestratorEnabled: false } } },
    {
      async beforeDsmm(ctx) {
        await ctx.plugin(SubagentModelSelectionConfig, {
          enabled: true,
          allowedModels: [
            { provider: "fixture", model: "allowed-fast" },
            { provider: "fixture", model: "allowed-strong" },
          ],
        }).await();
      },
    },
  );
  try {
    await installRoutingProfile(f, "routing-v1", [
      { provider: "fixture", model: "disallowed-model" },
      { provider: "fixture", model: "allowed-fast", reasoningEffort: "low" },
    ], "V1_ROUTING_NOTE");

    const agent1 = await f.create({ agentPreset: "standard" }, undefined, {
      async setup(agentCtx, agent) {
        await mountNativeSubagentTool(agentCtx, agent, { provider: "spawn", modelSelectionSettings: true, maxDepth: 2 });
      },
    });
    await runFixtureTurn(agent1);
    const sys1 = JSON.stringify(f.adapter.calls.at(-1)!.messages.filter(m => m.role === "system"));
    assert.ok(sys1.includes("<dsmm-subagent-model-routing>"));
    assert.ok(sys1.includes("fixture/allowed-fast (reasoning_effort: low)"));
    assert.ok(sys1.includes("high=fixture/allowed-strong (reasoning_effort: high)"));
    assert.ok(sys1.includes("V1_ROUTING_NOTE"));
    assert.equal(sys1.includes("disallowed-model"), false, "disallowed routes must be filtered out");

    // Switch default routing profile to V2; existing agent1 keeps V1, new agent2 captures V2
    await installRoutingProfile(f, "routing-v2", [
      { provider: "fixture", model: "allowed-strong", reasoningEffort: "high" },
    ], "V2_ROUTING_NOTE");

    await runFixtureTurn(agent1);
    const sys1After = JSON.stringify(f.adapter.calls.at(-1)!.messages.filter(m => m.role === "system"));
    assert.ok(sys1After.includes("V1_ROUTING_NOTE"));
    assert.equal(sys1After.includes("V2_ROUTING_NOTE"), false);

    const agent2 = await f.create({ agentPreset: "standard" }, undefined, {
      async setup(agentCtx, agent) {
        await mountNativeSubagentTool(agentCtx, agent, { provider: "spawn", modelSelectionSettings: true, maxDepth: 2 });
      },
    });
    await runFixtureTurn(agent2);
    const sys2 = JSON.stringify(f.adapter.calls.at(-1)!.messages.filter(m => m.role === "system"));
    assert.ok(sys2.includes("V2_ROUTING_NOTE"));
    assert.equal(sys2.includes("V1_ROUTING_NOTE"), false);

    // Without DSH modelSelectionSettings active, guidance is never injected
    const agentNoSelection = await f.create({ agentPreset: "standard" }, undefined, {
      async setup(agentCtx, agent) {
        await mountNativeSubagentTool(agentCtx, agent, { provider: "spawn", modelSelectionSettings: false, maxDepth: 2 });
      },
    });
    await runFixtureTurn(agentNoSelection);
    const sysNoSelection = JSON.stringify(f.adapter.calls.at(-1)!.messages.filter(m => m.role === "system"));
    assert.equal(sysNoSelection.includes("<dsmm-subagent-model-routing>"), false);
  } finally {
    await f.dispose();
  }
});

test("session routing changes preserve the committed system prompt and emit nonrepeating reminders", { timeout: 30000 }, async () => {
  const config = { defaultActive: false, subagents: { nativeModelRouting: { enabled: false, orchestratorEnabled: false } } };
  const settings = resolveConfig(config);
  const f = await nativeRoutingFixture(config, {
    async beforeDsmm(ctx) {
      await ctx.plugin(SubagentModelSelectionConfig, {
        enabled: true,
        allowedModels: [{ provider: "fixture", model: "allowed-fast" }, { provider: "fixture", model: "allowed-strong" }],
      }).await();
    },
  });
  try {
    await installRoutingProfile(f, "session-v1", [{ provider: "fixture", model: "allowed-fast" }], "SESSION_V1");
    const agent = await f.create({ agentPreset: "standard" }, undefined, {
      async setup(agentCtx, current) {
        await mountNativeSubagentTool(agentCtx, current, { provider: "spawn", modelSelectionSettings: true, maxDepth: 2 });
      },
    });
    const runtime = f.ctx.dsmmSubagentRoutingRuntime;
    const initial = await runtime.describeSession(agent, settings);
    assert.equal(initial.enabled, false);
    await runtime.updateSession(agent, { sessionId: agent.id, enabled: true, expectedRevision: initial.revision }, settings);

    await runFixtureTurn(agent);
    const firstSystem = JSON.stringify(f.adapter.calls.at(-1)!.messages.filter(message => message.role === "system"));
    assert.ok(firstSystem.includes("SESSION_V1"));
    const notices = () => agent.session.snapshotEvents().filter(event => event.type === "user/message"
      && (event.data as { source?: { kind?: string } }).source?.kind === "dsmm/subagent-routing-update");
    assert.equal(notices().length, 0);

    await installRoutingProfile(f, "session-v2", [{ provider: "fixture", model: "allowed-strong" }], "SESSION_V2");
    const beforeProfile = await runtime.describeSession(agent, settings);
    const selected = await runtime.updateSession(agent, {
      sessionId: agent.id, profileScope: "selected", profileId: "session-v2", expectedRevision: beforeProfile.revision,
    }, settings);
    assert.equal(selected.profileId, "session-v2");

    await runFixtureTurn(agent);
    const secondCall = f.adapter.calls.at(-1)!;
    const secondSystem = JSON.stringify(secondCall.messages.filter(message => message.role === "system"));
    assert.ok(secondSystem.includes("SESSION_V1"));
    assert.equal(secondSystem.includes("SESSION_V2"), false);
    const secondUsers = JSON.stringify(secondCall.messages.filter(message => message.role === "user"));
    assert.ok(secondUsers.includes("<system-reminder>"));
    assert.ok(secondUsers.includes("SESSION_V2"));
    assert.equal(notices().length, 1);

    await runFixtureTurn(agent);
    assert.equal(notices().length, 1, "an unchanged turn must not deliver another reminder");

    const beforeDisable = await runtime.describeSession(agent, settings);
    await runtime.updateSession(agent, { sessionId: agent.id, enabled: false, expectedRevision: beforeDisable.revision }, settings);
    await runFixtureTurn(agent);
    const disabledUsers = JSON.stringify(f.adapter.calls.at(-1)!.messages.filter(message => message.role === "user"));
    assert.ok(disabledUsers.includes("routing guidance is now disabled"));
    assert.equal(notices().length, 2);
    const disabledSystem = JSON.stringify(f.adapter.calls.at(-1)!.messages.filter(message => message.role === "system"));
    assert.ok(disabledSystem.includes("SESSION_V1"));
    assert.equal(disabledSystem.includes("SESSION_V2"), false);

    await runFixtureTurn(agent);
    assert.equal(notices().length, 2, "the disabled state must also remain idempotent");
  } finally {
    await f.dispose();
  }
});

test("Orchestrator gates native subagent by orchestratorEnabled, allows local continuable child with stripped persona, and denies external non-continuable backend", { timeout: 30000 }, async () => {
  // 1) orchestratorEnabled: false -> no guidance, native subagent call denied
  const fOff = await nativeRoutingFixture(
    { defaultActive: true, subagents: { nativeModelRouting: { enabled: true, orchestratorEnabled: false } } },
    {
      async beforeDsmm(ctx) {
        await ctx.plugin(SubagentModelSelectionConfig, {
          enabled: true,
          allowedModels: [{ provider: "fixture", model: "allowed-fast" }],
        }).await();
      },
    },
  );
  try {
    await installRoutingProfile(fOff, "orch-off", [{ provider: "fixture", model: "allowed-fast" }]);
    const orchOff = await fOff.create({ agentPreset: "dsmm-orchestrator" }, undefined, {
      async setup(agentCtx, agent) {
        await mountNativeSubagentTool(agentCtx, agent, { provider: "spawn", modelSelectionSettings: true, maxDepth: 2 });
      },
    });
    await runFixtureTurn(orchOff);
    const offSys = JSON.stringify(fOff.adapter.calls.at(-1)!.messages.filter(m => m.role === "system"));
    assert.equal(offSys.includes("<dsmm-subagent-model-routing>"), false);

    const offTools = orchOff.ctx.get("tools")!;
    const denied = await executeFixtureTool(offTools, {
      agent: orchOff,
      name: "subagent",
      callId: ToolCallId("call-off-1"),
      arguments: { description: "test", prompt: "say hi", provider: "fixture", model: "allowed-fast" },
      signal: new AbortController().signal,
    });
    assert.equal(denied.isError, true);
    assert.ok(JSON.stringify(denied.content).includes("Use admitted DSMM role tools"));
  } finally {
    await fOff.dispose();
  }

  // 2) orchestratorEnabled: true + allowRouteOverride: true + local continuable spawn provider
  const fOn = await nativeRoutingFixture(
    {
      defaultActive: true,
      subagents: {
        allowRouteOverride: true,
        toolTopology: "parameterized",
        nativeModelRouting: { enabled: true, orchestratorEnabled: true },
      },
    },
    {
      nativeSubagents: { maxDepth: 2 },
      async beforeDsmm(ctx) {
        await ctx.plugin(SubagentModelSelectionConfig, {
          enabled: true,
          allowedModels: [
            { provider: "fixture", model: "allowed-fast" },
            { provider: "fixture", model: "allowed-strong" },
          ],
        }).await();
      },
    },
  );
  try {
    await installRoutingProfile(fOn, "orch-on", [{ provider: "fixture", model: "allowed-fast", reasoningEffort: "low" }]);
    const orch = await fOn.create({ agentPreset: "dsmm-orchestrator" }, undefined, {
      async setup(agentCtx, agent) {
        await mountNativeSubagentTool(agentCtx, agent, { provider: "spawn", modelSelectionSettings: true, maxDepth: 2 });
      },
    });
    await runFixtureTurn(orch);
    const parentSys = JSON.stringify(fOn.adapter.calls.at(-1)!.messages.filter(m => m.role === "system"));
    assert.ok(parentSys.includes("<dsmm-subagent-model-routing>"));
    assert.ok(parentSys.includes("DSMM delegation route override (`route`)"));
    assert.ok(parentSys.includes(JSON.stringify(orchestratorRole.persona).slice(1, -1)));

    const orchTools = orch.ctx.get("tools")!;
    const callsBefore = fOn.adapter.calls.length;
    const res = await executeFixtureTool(orchTools, {
      agent: orch,
      name: "subagent",
      callId: ToolCallId("call-on-1"),
      arguments: {
        description: "fast lookup",
        prompt: "Reply with OK.",
        provider: "fixture",
        model: "allowed-fast",
        reasoning_effort: "low",
      },
      signal: new AbortController().signal,
    });
    assert.equal(res.isError, false, `Expected subagent delegation to succeed, got: ${JSON.stringify(res.content)}`);
    const value = res.value as { kind: string; subagentId?: string; name?: string };
    assert.equal(value.kind, "activation");
    const child = value.subagentId
      ? fOn.ctx.agents.get(value.subagentId as never)
      : fOn.ctx.agents.list().find(a => a.id !== orch.id);
    assert.ok(child, "child Agent must be created in native AgentRegistry");
    await child.whenIdle();

    // Child used the requested model & effort
    const childCall = fOn.adapter.calls.slice(callsBefore).find(c => c.model === "allowed-fast");
    assert.ok(childCall, "child must execute with selected allowed-fast model");
    assert.equal(childCall.reasoningEffort, "low");

    // Child is an ordinary non-role child with orchestrator persona stripped
    const childSys = JSON.stringify(childCall.messages.filter(m => m.role === "system"));
    assert.equal(childSys.includes(JSON.stringify(orchestratorRole.persona).slice(1, -1)), false, "ordinary child must not inherit orchestrator persona");
    const childToolNames = child.ctx.get("tools")!.schemas(child).map(t => t.name);
    assert.equal(childToolNames.includes("dsmm_role"), false, "ordinary child must not receive DSMM role tools");
    assert.equal(childToolNames.includes("dsmm_planner"), false);

    // Parent orchestrator still retains its persona on subsequent turns
    await runFixtureTurn(orch);
    const parentSysAfter = JSON.stringify(fOn.adapter.calls.at(-1)!.messages.filter(m => m.role === "system"));
    assert.ok(parentSysAfter.includes(JSON.stringify(orchestratorRole.persona).slice(1, -1)));
  } finally {
    await fOn.dispose();
  }

  // 3) External non-continuable backend (no prepareContinuable) is denied for Orchestrator
  const fExt = await nativeRoutingFixture(
    { defaultActive: true, subagents: { nativeModelRouting: { enabled: true, orchestratorEnabled: true } } },
    {
      spawn: false,
      nativePresets: true,
      async beforeDsmm(ctx) {
        await ctx.plugin(SubagentModelSelectionConfig, {
          enabled: true,
          allowedModels: [{ provider: "fixture", model: "allowed-fast" }],
        }).await();
        ctx.subagents.registerProvider({
          name: "external-oneshot",
          inheritsParentContext: false,
          capabilities: { agentOptions: true, depthLimit: true, agentPreset: false },
          async start() { throw new Error("should never start external provider"); },
        });
      },
    },
  );
  try {
    await installRoutingProfile(fExt, "orch-ext", [{ provider: "fixture", model: "allowed-fast" }]);
    const orchExt = await fExt.create({ agentPreset: "dsmm-orchestrator" }, undefined, {
      async setup(agentCtx, agent) {
        await mountNativeSubagentTool(agentCtx, agent, { provider: "external-oneshot", modelSelectionSettings: true, maxDepth: 2 });
      },
    });
    const extTools = orchExt.ctx.get("tools")!;
    const deniedExt = await executeFixtureTool(extTools, {
      agent: orchExt,
      name: "subagent",
      callId: ToolCallId("call-ext-1"),
      arguments: { description: "external", prompt: "hi", provider: "fixture", model: "allowed-fast" },
      signal: new AbortController().signal,
    });
    assert.equal(deniedExt.isError, true);
    assert.ok(JSON.stringify(deniedExt.content).includes("Use admitted DSMM role tools"));
  } finally {
    await fExt.dispose();
  }
});

test("Subagent routing Typert RPC registers under distinct package and enforces peer authority", { timeout: 20000 }, async () => {
  const require = createRequire(import.meta.url);
  const sdk = createRequire(require.resolve("@deepseek-ai/dsh-client-connection"));
  const { CredentialProvider } = sdk("@deepseek-ai/dsh-credentials") as { CredentialProvider: new (ctx: Context) => Service };
  class MemoryCredentials extends CredentialProvider {
    private readonly records = new Map<string, unknown>();
    async modifyRecord(key: string, modify: (current: unknown) => Promise<unknown>) {
      const next = await modify(this.records.get(key));
      if (next !== undefined) this.records.set(key, next);
      return this.records.get(key);
    }
  }

  const run = nativeConfigRun();
  const client = new Context();
  try {
    const profile = await run.createProfile("subagent-routing-rpc", {
      subagents: { nativeModelRouting: { enabled: true } },
    });
    const host = profile.ctx;
    host.provide("webServer", { host: "127.0.0.1" });
    await host.plugin(MemoryCredentials).await();
    await host.plugin(NativeConnection).await();
    await host.plugin(RemoteAccessService).await();
    await Promise.all([
      host.plugin(TypertRegistry).await(),
      host.plugin(TypertGatewayService, {}).await(),
      client.plugin(TypertRegistry).await(),
    ]);
    for (const fiber of [...host.registry.values()].flatMap(r => [...r.fibers]).filter(fb => Object.hasOwn(fb.inject, "typert"))) {
      await fiber.await();
    }

    // Distinct package identities mount together without collision
    const typertClient = client.get("typert")!;
    assert.equal(SUBAGENT_ROUTING_REMOTE.package, "@dsmm/dsmm-subagent-routing");
    assert.doesNotThrow(() => {
      typertClient.register(TYPERT_HOST);
      typertClient.register(ROLE_CONTROL_HOST);
      typertClient.register(SUBAGENT_ROUTING_HOST);
      typertClient.register(PERMISSION_HOST);
    });

    const peer = host.connection.browserPeer;
    const callHost = (method: string, args: Record<string, unknown>, callerPeer = peer) =>
      host.typertGateway.invoke({ namespace: "dsmmSubagentRouting", method, args, peer: callerPeer, signal: new AbortController().signal });

    const initial = await callHost("describe", {}) as { profiles: unknown[]; selectedId: string | null; selectionRevision: string; routingEnabled?: boolean };
    assert.equal(initial.selectedId, null);
    assert.equal(initial.routingEnabled, true);

    const starter = formatSubagentRoutingProfileJsonc(createStarterSubagentRoutingProfile("rpc-p1", "RPC P1"));
    const saved = await callHost("save", { request: { id: "rpc-p1", content: starter, expectedRevision: null } }) as { id: string; revision: string };
    assert.equal(saved.id, "rpc-p1");

    const selected = await callHost("select", {
      request: { id: "rpc-p1", expectedRevision: saved.revision, expectedSelectionRevision: initial.selectionRevision },
    }) as { selectedId: string | null; selectionRevision: string };
    assert.equal(selected.selectedId, "rpc-p1");

    const root = await profile.create();
    const described = await callHost("describeSession", { sessionId: root.id }) as {
      sessionId: string; enabled: boolean; profileId: string | null; revision: string; canModify: boolean;
    };
    assert.equal(described.sessionId, root.id);
    assert.equal(described.enabled, true);
    assert.equal(described.profileId, "rpc-p1");
    assert.equal(described.canModify, true);
    const updated = await callHost("updateSession", {
      sessionId: root.id,
      request: { sessionId: root.id, enabled: false, expectedRevision: described.revision },
    }) as { enabled: boolean; enabledOverride: boolean | null; revision: string };
    assert.equal(updated.enabled, false);
    assert.equal(updated.enabledOverride, false);
    assert.notEqual(updated.revision, described.revision);
    await assert.rejects(() => callHost("updateSession", {
      sessionId: root.id,
      request: { sessionId: root.id, enabled: true, expectedRevision: updated.revision },
    }, { id: "foreign-peer", signal: new AbortController().signal } as never));
    await assert.rejects(() => callHost("updateSession", {
      sessionId: root.id,
      request: { sessionId: "different-session", enabled: true },
    }));
    await assert.rejects(() => callHost("describeSession", { sessionId: "missing-live-session" }));

    // Non-browser peer is refused for writes
    await assert.rejects(() => callHost("select", {
      request: { id: null, expectedSelectionRevision: selected.selectionRevision },
    }, { id: "foreign-peer", signal: new AbortController().signal } as never));
  } finally {
    await client.fiber.dispose();
    await run.dispose();
  }
});
