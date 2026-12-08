import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ToolSchema } from "@deepseek-ai/dsh-llm";
import { Session, SessionId } from "@deepseek-ai/dsh-session";
import { DEFAULT_DSMM_SETTINGS, mergeConfigLayers, resolveConfig, validateSparseConfig } from "../src/settings.ts";
import { parseProfileDocument } from "../src/profiles.ts";
import { createDsmmStatusSnapshot } from "../src/status.ts";
import {
  createStarterSubagentRoutingProfile,
  formatSubagentRoutingProfileJsonc,
  parseSubagentRoutingProfileDocument,
  validateSubagentRoutingProfileDocument,
} from "../src/subagent-routing-profiles.ts";
import { SubagentRoutingProfileStore } from "../src/subagent-routing-store.ts";
import { DsmmSubagentRoutingRuntime } from "../src/subagent-routing-runtime.ts";
import { buildSubagentRoutingGuidance, readSessionAllowedSubagentModels } from "../src/subagent-routing-guidance.ts";
import type { DshAgent, DshContext } from "../src/dsh-types.ts";

const NATIVE_SUBAGENT_TOOL: ToolSchema = {
  name: "subagent",
  description: "Delegate a self-contained task to a subagent.",
  parameters: {
    type: "object",
    properties: {
      description: { type: "string" },
      prompt: { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
      reasoning_effort: { type: "string" },
    },
    required: ["description", "prompt"],
  },
};

const LIST_MODELS_TOOL: ToolSchema = {
  name: "list_subagent_models",
  description: "Discover LLM routes for subagents.",
  parameters: { type: "object", properties: {} },
};

const DSMM_ROLE_ROUTE_TOOL: ToolSchema = {
  name: "dsmm_role",
  description: "Delegate a role task.",
  parameters: {
    type: "object",
    properties: {
      role: { type: "string" },
      prompt: { type: "string" },
      route: { type: "object" },
    },
    required: ["role", "prompt"],
  },
};

test("nativeModelRouting settings default false, merge sparsely, and stay excluded from Deepwork named profiles", () => {
  assert.deepEqual(DEFAULT_DSMM_SETTINGS.subagents.nativeModelRouting, { enabled: false, orchestratorEnabled: false });
  const merged = mergeConfigLayers(
    validateSparseConfig({ subagents: { nativeModelRouting: { enabled: true } } }, true),
    validateSparseConfig({ subagents: { nativeModelRouting: { orchestratorEnabled: true } } }),
  );
  const resolved = resolveConfig(merged);
  assert.deepEqual(resolved.subagents.nativeModelRouting, { enabled: true, orchestratorEnabled: true });

  const statusSession = Session.create(SessionId("ses-status-check"));
  const status = createDsmmStatusSnapshot({
    agent: { session: statusSession } as unknown as DshAgent,
    settings: resolved,
    modeActive: false,
  });
  assert.deepEqual(status.effectiveSettings.subagents.nativeModelRouting, { enabled: true, orchestratorEnabled: true });

  assert.throws(() => parseProfileDocument(JSON.stringify({
    version: 1,
    id: "deepwork-p1",
    settings: { subagents: { nativeModelRouting: { enabled: true } } },
  })), /nativeModelRouting|unknown|unsupported|subagents/i);
});

test("subagent routing profile parser validates starter template, custom categories, difficulty overrides, and rejects malformed inputs", () => {
  const starter = createStarterSubagentRoutingProfile("starter", "Starter");
  const jsonc = formatSubagentRoutingProfileJsonc(starter);
  const parsed = parseSubagentRoutingProfileDocument(jsonc, "starter");
  assert.equal(parsed.id, "starter");
  assert.deepEqual(Object.keys(parsed.categories), ["quick", "explore", "coding", "reasoning", "review", "writing"]);
  const starterResult = validateSubagentRoutingProfileDocument(jsonc, "starter");
  assert.equal(starterResult.diagnostics.filter(d => d.severity === "error").length, 0);

  const customJsonc = `{
    // custom non-role categories
    "version": 1,
    "id": "custom-team",
    "label": "Custom Team",
    "notes": "Prefer low-latency models for triage.",
    "categories": {
      "triage": {
        "label": "Triage",
        "description": "Fast classification and lookups",
        "chain": [
          { "provider": "openai", "model": "gpt-5-mini", "reasoningEffort": "low" },
          { "provider": "anthropic", "model": "claude-haiku-4-5" },
        ],
        "difficulties": {
          "low": { "reasoningEffort": "low" },
          "high": { "provider": "openai", "model": "gpt-5", "reasoningEffort": "high" }
        }
      }
    }
  }`;
  const custom = parseSubagentRoutingProfileDocument(customJsonc, "custom-team");
  assert.deepEqual(Object.keys(custom.categories), ["triage"]);
  assert.equal(custom.categories.triage.chain.length, 2);
  assert.deepEqual(custom.categories.triage.difficulties?.low, { reasoningEffort: "low" });
  assert.deepEqual(custom.categories.triage.difficulties?.high, { provider: "openai", model: "gpt-5", reasoningEffort: "high" });

  for (const invalid of [
    JSON.stringify({ version: 2, id: "bad", categories: { a: { description: "x", chain: [] } } }),
    JSON.stringify({ version: 1, id: "bad", categories: {} }),
    JSON.stringify({ version: 1, id: "bad", categories: { "Bad Space": { description: "x", chain: [] } } }),
    JSON.stringify({ version: 1, id: "bad", categories: { a: { description: "x", chain: [{ provider: "openai" }] } } }),
    JSON.stringify({ version: 1, id: "bad", categories: { a: { description: "x", chain: [], difficulties: { extreme: { reasoningEffort: "max" } } } } }),
    JSON.stringify({ version: 1, id: "bad", categories: { a: { description: "x", chain: [], difficulties: { high: { provider: "openai" } } } } }),
  ]) {
    assert.throws(() => parseSubagentRoutingProfileDocument(invalid));
  }
});

test("SubagentRoutingProfileStore stores profiles separately from Deepwork profiles with CAS and latest-draft selection", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsmm-routing-store-"));
  try {
    const home = join(root, "home");
    const hostProfileDir = join(root, "profile");
    const store = SubagentRoutingProfileStore.fromCentral(home, hostProfileDir, "entry-1");
    assert.ok(store.profileDir.includes(join("plugins", "dsmm", "subagent-routing-profiles")));

    const initial = await store.describe();
    assert.equal(initial.selectedId, null);
    assert.equal(initial.profiles.length, 0);

    const docV1 = createStarterSubagentRoutingProfile("fast-default", "Fast Default");
    docV1.categories.quick.chain = [{ provider: "p1", model: "m-fast", reasoningEffort: "low" }];
    const savedV1 = await store.save({
      id: "fast-default",
      content: formatSubagentRoutingProfileJsonc(docV1),
      expectedRevision: null,
    });
    assert.equal(savedV1.id, "fast-default");

    // CAS mismatch rejected
    await assert.rejects(() => store.save({
      id: "fast-default",
      content: formatSubagentRoutingProfileJsonc(docV1),
      expectedRevision: null,
    }), /conflict|already exists|changed/i);

    // Select as default
    const selected = await store.select({
      id: "fast-default",
      expectedRevision: savedV1.revision,
      expectedSelectionRevision: initial.selectionRevision,
    });
    assert.equal(selected.selectedId, "fast-default");
    assert.equal(selected.appliedRevision, savedV1.revision);

    // Cannot delete active default
    await assert.rejects(() => store.delete({ id: "fast-default", expectedRevision: savedV1.revision }), /Deselect/i);

    // Update active profile: loadSelection reads latest saved draft for selected ID
    const docV2 = { ...docV1, notes: "Updated routing notes" };
    const savedV2 = await store.save({
      id: "fast-default",
      content: formatSubagentRoutingProfileJsonc(docV2),
      expectedRevision: savedV1.revision,
    });
    const loaded = await store.loadSelection();
    assert.equal(loaded.selectedId, "fast-default");
    assert.equal(loaded.appliedRevision, savedV2.revision);
    assert.equal(loaded.document?.notes, "Updated routing notes");

    // Clear default and delete
    const cleared = await store.select({ id: null, expectedSelectionRevision: selected.selectionRevision });
    assert.equal(cleared.selectedId, null);
    const afterDelete = await store.delete({ id: "fast-default", expectedRevision: savedV2.revision });
    assert.equal(afterDelete.profiles.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSubagentRoutingGuidance filters against DSH allowedModels, respects first-policy-wins, and gates orchestrator/roles", () => {
  const session = Session.create(SessionId("ses-routing-policy"));
  session.append("subagent/model-selection-policy", { allowedModels: [{ provider: "p1", model: "m-fast" }, { provider: "p1", model: "m-smart" }] });
  session.append("subagent/model-selection-policy", { allowedModels: [{ provider: "p2", model: "later-ignored" }] });
  const allowed = readSessionAllowedSubagentModels(undefined, session as never);
  assert.deepEqual(allowed, [{ provider: "p1", model: "m-fast" }, { provider: "p1", model: "m-smart" }]);

  // Malformed/empty first policy wins (must not fall through to second record)
  const badFirst = Session.create(SessionId("ses-routing-empty-first"));
  badFirst.append("subagent/model-selection-policy", { allowedModels: [] });
  badFirst.append("subagent/model-selection-policy", { allowedModels: [{ provider: "p1", model: "m-fast" }] });
  assert.equal(readSessionAllowedSubagentModels(undefined, badFirst as never), undefined);

  const profile = createStarterSubagentRoutingProfile("p", "Team Routing");
  profile.categories = {
    quick: {
      description: "Fast lookups",
      chain: [
        { provider: "blocked", model: "disallowed" },
        { provider: "p1", model: "m-fast", reasoningEffort: "low" },
      ],
      difficulties: {
        low: { reasoningEffort: "low" },
        high: { provider: "p1", model: "m-smart", reasoningEffort: "high" },
        medium: { provider: "blocked", model: "disallowed-override" },
      },
    },
    emptyAllowed: {
      description: "Only disallowed routes",
      chain: [{ provider: "blocked", model: "disallowed" }],
      difficulties: {
        high: { reasoningEffort: "high" },
      },
    },
  };

  const enabledSettings = resolveConfig({ subagents: { nativeModelRouting: { enabled: true, orchestratorEnabled: false } } });
  const nonRoleText = buildSubagentRoutingGuidance({
    settings: enabledSettings,
    profile,
    role: undefined,
    tools: [NATIVE_SUBAGENT_TOOL, LIST_MODELS_TOOL],
    allowedModels: allowed,
  });
  assert.ok(nonRoleText.includes("<dsmm-subagent-model-routing>"));
  assert.ok(nonRoleText.includes("p1/m-fast (reasoning_effort: low)"));
  assert.ok(nonRoleText.includes("high=p1/m-smart (reasoning_effort: high)"));
  assert.ok(nonRoleText.includes("low=reasoning_effort:low (with selected chain route)"));
  assert.equal(nonRoleText.includes("blocked/disallowed"), false);
  assert.ok(nonRoleText.includes("DSH native default"));
  assert.equal(nonRoleText.includes("high=reasoning_effort:high"), false, "effort-only override must not appear when allowed chain is empty");
  assert.equal(nonRoleText.includes("DSMM delegation route override"), false);

  // Disabled / missing allowedModels / missing native tool / non-orchestrator role -> empty
  assert.equal(buildSubagentRoutingGuidance({ settings: DEFAULT_DSMM_SETTINGS, profile, role: undefined, tools: [NATIVE_SUBAGENT_TOOL], allowedModels: allowed }), "");
  assert.equal(buildSubagentRoutingGuidance({ settings: enabledSettings, profile, role: undefined, tools: [NATIVE_SUBAGENT_TOOL], allowedModels: undefined }), "");
  assert.equal(buildSubagentRoutingGuidance({ settings: enabledSettings, profile, role: undefined, tools: [DSMM_ROLE_ROUTE_TOOL], allowedModels: allowed }), "");
  assert.equal(buildSubagentRoutingGuidance({ settings: enabledSettings, profile, role: "dsmm-reviewer", tools: [NATIVE_SUBAGENT_TOOL], allowedModels: allowed }), "");
  assert.equal(buildSubagentRoutingGuidance({ settings: enabledSettings, profile, role: "dsmm-orchestrator", tools: [NATIVE_SUBAGENT_TOOL], allowedModels: allowed }), "");

  // Orchestrator enabled + allowRouteOverride with DSMM route tool
  const orchSettings = resolveConfig({ subagents: { allowRouteOverride: true, nativeModelRouting: { enabled: true, orchestratorEnabled: true } } });
  const orchWithoutRouteTool = buildSubagentRoutingGuidance({
    settings: orchSettings,
    profile,
    role: "dsmm-orchestrator",
    tools: [NATIVE_SUBAGENT_TOOL],
    allowedModels: allowed,
  });
  assert.ok(orchWithoutRouteTool.includes("<dsmm-subagent-model-routing>"));
  assert.equal(orchWithoutRouteTool.includes("DSMM delegation route override"), false);

  const orchWithRouteTool = buildSubagentRoutingGuidance({
    settings: orchSettings,
    profile,
    role: "dsmm-orchestrator",
    tools: [NATIVE_SUBAGENT_TOOL, DSMM_ROLE_ROUTE_TOOL],
    allowedModels: allowed,
  });
  assert.ok(orchWithRouteTool.includes("DSMM delegation route override (`route`)"));
});

test("DsmmSubagentRoutingRuntime freezes captured profile per session and applies edits only to new roots", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsmm-routing-runtime-"));
  try {
    const store = SubagentRoutingProfileStore.fromCentral(join(root, "home"), join(root, "profile"), "entry-1");
    const runtime = new DsmmSubagentRoutingRuntime({} as DshContext, store);
    await runtime.initialize();

    const docA = createStarterSubagentRoutingProfile("a", "Profile A");
    const savedA = await runtime.save({ id: "a", content: formatSubagentRoutingProfileJsonc(docA), expectedRevision: null });
    const desc = await runtime.describe();
    await runtime.select({ id: "a", expectedRevision: savedA.revision, expectedSelectionRevision: desc.selectionRevision });

    const root1 = { id: "root-1" } as unknown as DshAgent;
    const child1 = { id: "child-1" } as unknown as DshAgent;
    assert.equal(runtime.captureForAgent(root1).selectedId, "a");
    assert.equal(runtime.captureForAgent(child1, root1).selectedId, "a");

    // Save & switch default to B
    const docB = createStarterSubagentRoutingProfile("b", "Profile B");
    const savedB = await runtime.save({ id: "b", content: formatSubagentRoutingProfileJsonc(docB), expectedRevision: null });
    const desc2 = await runtime.describe();
    await runtime.select({ id: "b", expectedRevision: savedB.revision, expectedSelectionRevision: desc2.selectionRevision });

    // Existing root & child retain A; new root captures B
    assert.equal(runtime.admission(root1).selectedId, "a");
    assert.equal(runtime.admission(child1).selectedId, "a");
    const root2 = { id: "root-2" } as unknown as DshAgent;
    assert.equal(runtime.captureForAgent(root2).selectedId, "b");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
