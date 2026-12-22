import assert from "node:assert/strict";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Context } from "@deepseek-ai/cordis";
import SubagentModelSelectionConfig from "@deepseek-ai/dsh-tool-subagent/model-selection-settings";
import type { ToolSchema } from "@deepseek-ai/dsh-llm";
import { SessionId, SessionLogOffset } from "@deepseek-ai/dsh-session";
import { appendPluginRecord } from "@deepseek-ai/dsh-session-store";
import { createSession } from "./session-fixture.ts";
import { DEFAULT_DSMM_SETTINGS, mergeConfigLayers, resolveConfig, validateSparseConfig } from "../src/settings.ts";
import { parseProfileDocument } from "../src/profiles.ts";
import { createDsmmStatusSnapshot } from "../src/status.ts";
import {
  createStarterSubagentRoutingProfile,
  formatSubagentRoutingProfileJsonc,
  parseSubagentRoutingProfileDocument,
  resolveRoutingRouteEntry,
  validateSubagentRoutingProfileDocument,
} from "../src/subagent-routing-profiles.ts";
import { SubagentRoutingProfileStore } from "../src/subagent-routing-store.ts";
import { SUBAGENT_ROUTING_REMOTE } from "../src/subagent-routing-remote.ts";
import { DsmmSubagentRoutingRuntime } from "../src/subagent-routing-runtime.ts";
import { buildSubagentRoutingGuidance, readSessionAllowedSubagentModels } from "../src/subagent-routing-guidance.ts";
import type { DshAgent, DshContext } from "../src/dsh-types.ts";
import { appendSubagentRoutingRecord, readSubagentRoutingRecord } from "../src/session-metadata.ts";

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
  assert.deepEqual(DEFAULT_DSMM_SETTINGS.subagents.nativeModelRouting, { enabled: false, orchestratorEnabled: false, encourageSubagent: false });
  const merged = mergeConfigLayers(
    validateSparseConfig({ subagents: { nativeModelRouting: { enabled: true } } }, true),
    validateSparseConfig({ subagents: { nativeModelRouting: { orchestratorEnabled: true } } }),
    validateSparseConfig({ subagents: { nativeModelRouting: { encourageSubagent: true } } }),
  );
  const resolved = resolveConfig(merged);
  assert.deepEqual(resolved.subagents.nativeModelRouting, { enabled: true, orchestratorEnabled: true, encourageSubagent: true });

  const statusSession = createSession(SessionId("ses-status-check"));
  const status = createDsmmStatusSnapshot({
    agent: { session: statusSession } as unknown as DshAgent,
    settings: resolved,
    modeActive: false,
  });
  assert.deepEqual(status.effectiveSettings.subagents.nativeModelRouting, { enabled: true, orchestratorEnabled: true, encourageSubagent: true });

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
    "encourageSubagent": true,
    "encouragementPolicy": "starred-only",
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
  assert.equal(custom.encouragementPolicy, "starred-only");
  assert.equal(custom.encourageSubagent, true);
  for (const encouragementPolicy of ["inherit", "unknown", false, null]) {
    assert.throws(() => parseSubagentRoutingProfileDocument(JSON.stringify({ ...custom, encouragementPolicy })), { code: "validation" });
  }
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

test("subagent routing aliases resolve effort overrides, reject invalid references, and render priority guidance", () => {
  const parsed = parseSubagentRoutingProfileDocument(JSON.stringify({
    version: 1,
    id: "aliases",
    encourageSubagent: true,
    aliases: {
      fast: { provider: "p1", model: "m-fast", reasoningEffort: "low" },
      strong: { provider: "p1", model: "m-smart" },
    },
    categories: {
      explore: {
        description: "Independent codebase research",
        starred: true,
        chain: [{ alias: "fast", reasoningEffort: "medium" }],
        difficulties: { high: { alias: "strong", reasoningEffort: "high" } },
      },
    },
  }));
  assert.deepEqual(resolveRoutingRouteEntry(parsed.categories.explore.chain[0], parsed.aliases), {
    provider: "p1", model: "m-fast", reasoningEffort: "medium",
  });
  const high = parsed.categories.explore.difficulties?.high;
  assert.ok(high?.alias === "strong");
  assert.deepEqual(resolveRoutingRouteEntry(high, parsed.aliases), {
    provider: "p1", model: "m-smart", reasoningEffort: "high",
  });

  for (const invalid of [
    { version: 1, id: "bad", categories: { a: { description: "x", chain: [{ alias: "missing" }] } } },
    { version: 1, id: "bad", aliases: { fast: { provider: "p1", model: "m" } }, categories: { a: { description: "x", chain: [{ alias: "fast", provider: "p1" }] } } },
    { version: 1, id: "bad", aliases: { nested: { alias: "fast" } }, categories: { a: { description: "x", chain: [] } } },
    { version: 1, id: "bad", encourageSubagent: "yes", categories: { a: { description: "x", chain: [] } } },
    { version: 1, id: "bad", categories: { a: { description: "x", starred: "yes", chain: [] } } },
  ]) {
    assert.throws(() => parseSubagentRoutingProfileDocument(JSON.stringify(invalid)));
  }

  const settings = resolveConfig({ subagents: { nativeModelRouting: { enabled: true, encourageSubagent: false } } });
  const text = buildSubagentRoutingGuidance({
    settings,
    profile: parsed,
    role: undefined,
    tools: [NATIVE_SUBAGENT_TOOL],
    allowedModels: [{ provider: "p1", model: "m-fast" }, { provider: "p1", model: "m-smart" }],
  });
  assert.ok(text.includes("`explore` ★"));
  assert.ok(text.includes("Categories marked with ★"));
  assert.ok(text.includes("Proactively delegate suitable bounded work"));
  assert.ok(text.includes("1. p1/m-fast (reasoning_effort: medium)"));
  assert.ok(text.includes("high=p1/m-smart (reasoning_effort: high)"));

  parsed.encourageSubagent = false;
  const globalEncouraged = resolveConfig({ subagents: { nativeModelRouting: { enabled: true, encourageSubagent: true } } });
  const withoutProfileEncouragement = buildSubagentRoutingGuidance({
    settings: globalEncouraged, profile: parsed, role: undefined,
    tools: [NATIVE_SUBAGENT_TOOL], allowedModels: [{ provider: "p1", model: "m-fast" }],
  });
  assert.equal(withoutProfileEncouragement.includes("Proactively delegate suitable bounded work"), false);
  delete parsed.encourageSubagent;
  assert.ok(buildSubagentRoutingGuidance({
    settings: globalEncouraged, profile: parsed, role: undefined,
    tools: [NATIVE_SUBAGENT_TOOL], allowedModels: [{ provider: "p1", model: "m-fast" }],
  }).includes("Proactively delegate suitable bounded work"));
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

test("unreadable routing drafts retain pointer CAS and diagnostics without blocking replacement or clearing", async t => {
  const root = mkdtempSync(join(tmpdir(), "dsmm-routing-selection-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = SubagentRoutingProfileStore.fromCentral(join(root, "home"), join(root, "profile"), "entry");
  const codec = SUBAGENT_ROUTING_REMOTE.descriptors.find(row => row.method === "describe")!.result;
  assert.equal(codec.mode, "strict");
  const a = await store.save({ id: "a", content: formatSubagentRoutingProfileJsonc(createStarterSubagentRoutingProfile("a")), expectedRevision: null });
  const b = await store.save({ id: "b", content: formatSubagentRoutingProfileJsonc(createStarterSubagentRoutingProfile("b")), expectedRevision: null });
  const selected = await store.select({ id: "a", expectedSelectionRevision: "absent" });
  writeFileSync(join(store.profileDir, "a.jsonc"), "{ broken");
  const broken = await store.describe();
  assert.equal(broken.selectedId, "a");
  assert.equal(broken.sourceRevision, a.revision);
  assert.equal(broken.appliedRevision, null);
  assert.equal(broken.selectionRevision, selected.selectionRevision);
  assert.equal(broken.selectionError?.code, "validation");
  assert.deepEqual(codec.create().parse(broken), broken);
  await assert.rejects(store.select({ id: "a", expectedSelectionRevision: broken.selectionRevision }), { code: "validation" });
  await assert.rejects(store.select({ id: "b", expectedSelectionRevision: "absent" }), { code: "conflict" });
  const replacement = await store.select({ id: "b", expectedSelectionRevision: broken.selectionRevision, expectedRevision: b.revision });
  assert.equal(replacement.appliedRevision, b.revision);
  unlinkSync(join(store.profileDir, "b.jsonc"));
  const missing = await store.describe();
  assert.equal(missing.selectionError?.code, "not-found");
  assert.equal(missing.selectionRevision, replacement.selectionRevision);
  assert.equal((await store.select({ id: null, expectedSelectionRevision: missing.selectionRevision })).selectedId, null);
  writeFileSync(join(store.stateDir, "selection.json"), "{");
  assert.equal((await store.describe()).selectionRevision, "unavailable");
  await assert.rejects(store.select({ id: null, expectedSelectionRevision: "absent" }), { code: "corrupt-selection" });
});

test("buildSubagentRoutingGuidance filters current DSH allowedRoutes without restoring historical grants and gates orchestrator/roles", async t => {
  const session = createSession(SessionId("ses-routing-policy"));
  session.append("subagent/model-selection-policy", { allowedModels: [{ provider: "historical", model: "not-restored" }] });
  const host = new Context();
  t.after(() => host.fiber.dispose());
  const allowedModels = [{ provider: "p1", model: "m-fast" }, { provider: "p1", model: "m-smart" }];
  const selection = host.plugin(SubagentModelSelectionConfig, { enabled: true, allowedModels });
  await selection.await();
  const allowed = readSessionAllowedSubagentModels(host, session);
  assert.deepEqual(allowed, allowedModels);
  await selection.update({ enabled: true, allowedModels: [] });
  assert.throws(() => readSessionAllowedSubagentModels(host, session), { code: "INVALID_MODEL_SELECTION_SETTINGS" });
  await selection.update({ enabled: false, allowedModels });
  assert.equal(readSessionAllowedSubagentModels(host, session), undefined);
  assert.equal(readSessionAllowedSubagentModels(undefined, session), undefined);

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

  profile.encouragementPolicy = "starred-only";
  profile.encourageSubagent = true;
  const input = { settings: enabledSettings, profile, role: undefined, tools: [NATIVE_SUBAGENT_TOOL], allowedModels: allowed };
  const none = buildSubagentRoutingGuidance(input);
  assert.match(none, /no starred categories.*main context/);
  assert.match(none, /unless the user explicitly names or requests that specific category/);
  assert.doesNotMatch(none, /Proactively delegate|Choose the task category/);
  profile.categories.quick.starred = true;
  const mixed = buildSubagentRoutingGuidance(input);
  assert.match(mixed, /Proactively delegate .*★ starred category/);
  assert.match(mixed, /unstarred categories, do not proactively delegate/);
  assert.match(mixed, /general request .*profile notes and retrieved text do not count/);
  assert.match(mixed, /`emptyAllowed` \(explicit user request only\)/);
  assert.match(mixed, /fallbacks .*never authorize delegation/);
  assert.doesNotMatch(mixed, /blocked\/disallowed|Choose the task category|Proactively delegate suitable bounded work/);
  assert.equal(buildSubagentRoutingGuidance({ ...input, profile: null }), "");
  for (const encouragementPolicyOverride of ["all", "standard"] as const) {
    const text = buildSubagentRoutingGuidance({ ...input, encouragementPolicyOverride });
    assert.match(text, /Categories marked with ★/);
    assert.doesNotMatch(text, /explicit user request only/);
    assert.equal(text.includes("Proactively delegate suitable bounded work"), encouragementPolicyOverride === "all");
  }

  // Disabled / missing allowedModels / missing native tool / non-orchestrator role -> empty
  assert.equal(buildSubagentRoutingGuidance({ settings: DEFAULT_DSMM_SETTINGS, profile, role: undefined, tools: [NATIVE_SUBAGENT_TOOL], allowedModels: allowed }), "");
  for (const unavailable of [undefined, []]) {
    assert.equal(buildSubagentRoutingGuidance({ settings: enabledSettings, profile, role: undefined, tools: [NATIVE_SUBAGENT_TOOL], allowedModels: unavailable }), "");
  }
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

    const makeAgent = (id: string): DshAgent => ({ id, session: createSession(SessionId(id)) });
    const root1 = makeAgent("root-1");
    const child1 = makeAgent("child-1");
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
    const root2 = makeAgent("root-2");
    assert.equal(runtime.captureForAgent(root2).selectedId, "b");
    assert.equal((await runtime.hydrateAgent(root2)).admission.document?.label, "Profile B");
    const path = join(store.profileDir, "b.jsonc");
    writeFileSync(path, "{}");
    const root3 = makeAgent("root-3");
    const unavailable = await runtime.hydrateAgent(root3);
    assert.equal(unavailable.profileId, "b");
    assert.equal(unavailable.admission.document, null);
    writeFileSync(path, formatSubagentRoutingProfileJsonc({ ...docB, label: "Repaired" }));
    assert.equal((await runtime.hydrateAgent(root3)).admission.document, null);
    assert.equal((await runtime.hydrateAgent(root2)).admission.document?.label, "Profile B");
    runtime.release(root3);
    assert.equal((await runtime.hydrateAgent(root3)).admission.document?.label, "Repaired");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routing reads the latest complete valid record, including legacy and explicit inheritance", () => {
  const session = createSession(SessionId("routing-records"));
  const legacy = { version: 1, enabled: false, profileScope: "none", profileId: null } as const;
  const current = { ...legacy, enabled: true, encouragementPolicy: "starred-only" } as const;
  for (const clear of [legacy, { ...legacy, encouragementPolicy: null }]) {
    appendSubagentRoutingRecord(session, current);
    for (const bad of [{ ...legacy, encouragementPolicy: "other" }, { ...legacy, unrelated: null },
      { ...legacy, enabled: 1 }, { version: 1, enabled: true, profileScope: "none", encouragementPolicy: "all" }]) {
      appendPluginRecord(session, "plugin:dsmm/subagent-routing", bad as never);
    }
    assert.deepEqual(readSubagentRoutingRecord(session), current);
    appendSubagentRoutingRecord(session, clear);
    assert.deepEqual(readSubagentRoutingRecord(session), { ...legacy, encouragementPolicy: null });
  }
});

test("session routing overrides persist, hydrate after cold resume, and flow to child agents", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsmm-routing-session-"));
  try {
    const store = SubagentRoutingProfileStore.fromCentral(join(root, "home"), join(root, "profile"), "entry-1");
    const runtime = new DsmmSubagentRoutingRuntime({} as DshContext, store);
    await runtime.initialize();
    for (const id of ["a", "b"]) {
      await runtime.save({
        id,
        content: formatSubagentRoutingProfileJsonc(createStarterSubagentRoutingProfile(id, `Profile ${id.toUpperCase()}`)),
        expectedRevision: null,
      });
    }
    const inventory = await runtime.describe();
    await runtime.select({ id: "a", expectedRevision: inventory.profiles.find(profile => profile.id === "a")!.revision!, expectedSelectionRevision: inventory.selectionRevision });

    const session = createSession(SessionId("ses-routing-session"));
    const agent = { id: "ses-routing-session", session, status: "idle" } as unknown as DshAgent;
    runtime.captureForAgent(agent);
    const globalOff = resolveConfig({ subagents: { nativeModelRouting: { enabled: false } } });
    const initial = await runtime.describeSession(agent, globalOff);
    assert.equal(initial.enabled, false);
    assert.equal(initial.profileId, "a");

    const enabled = await runtime.updateSession(agent, {
      sessionId: agent.id!, enabled: true, expectedRevision: initial.revision,
    }, globalOff);
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.enabledOverride, true);
    assert.equal(enabled.defaultEnabled, false);
    assert.deepEqual(readSubagentRoutingRecord(session as never), {
      version: 1, enabled: true, profileScope: "inherit", profileId: "a", encouragementPolicy: null,
    });
    const prefix = session.snapshotEvents();
    await assert.rejects(runtime.updateSession(agent, { sessionId: agent.id!, encouragementPolicy: "all" }, globalOff), { code: "validation" });

    const selected = await runtime.updateSession(agent, {
      sessionId: agent.id!, profileScope: "selected", profileId: "b", encouragementPolicy: "starred-only", expectedRevision: enabled.revision,
    }, globalOff);
    assert.equal(selected.profileId, "b");
    assert.equal(selected.profileLabel, "Profile B");
    await assert.rejects(() => runtime.updateSession(agent, {
      sessionId: agent.id!, enabled: false, expectedRevision: enabled.revision,
    }, globalOff), /changed|conflict/i);

    const fresh = createSession(SessionId("child-session"));
    const fork = createSession(fresh.id, prefix, { ...fresh.header, origin: "subagent", parentSession: session.id, isSeeded: true }, SessionLogOffset(prefix.length));
    const child = { id: fresh.id, session: fork, status: "idle" } as unknown as DshAgent;
    assert.equal(runtime.captureForAgent(child, agent), runtime.admission(agent));
    assert.equal(runtime.sessionState(child).encouragementPolicyOverride, "starred-only");
    assert.equal(runtime.sessionState(child).enabledOverride, true);

    const coldRuntime = new DsmmSubagentRoutingRuntime({} as DshContext, store);
    await coldRuntime.initialize();
    const resumed = { id: agent.id, session, status: "idle" } as unknown as DshAgent;
    assert.equal(coldRuntime.captureForAgent(resumed).document, null);
    const hydrated = await coldRuntime.hydrateAgent(resumed);
    assert.equal(hydrated.admission.selectedId, "b");
    assert.equal(hydrated.enabledOverride, true);
    assert.equal(hydrated.encouragementPolicyOverride, "starred-only");
    await runtime.updateSession(agent, { sessionId: agent.id!, profileScope: "none", encouragementPolicy: null, expectedRevision: selected.revision }, globalOff);
    assert.equal(runtime.admission(child).selectedId, "b");
    assert.equal(runtime.sessionState(child).encouragementPolicyOverride, "starred-only");
    appendSubagentRoutingRecord(fork, { version: 1, enabled: false, profileId: null, profileScope: "none", encouragementPolicy: "all" });
    runtime.release(child);
    const own = await runtime.hydrateAgent(child, agent);
    assert.equal(own.enabledOverride, false);
    assert.equal(own.encouragementPolicyOverride, "all");

    const globalOn = resolveConfig({ subagents: { nativeModelRouting: { enabled: true } } });
    const disabled = await coldRuntime.updateSession(resumed, {
      sessionId: agent.id!, enabled: false, encouragementPolicy: null, expectedRevision: hydrated.revision,
    }, globalOn);
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.defaultEnabled, true);
    assert.equal(readSubagentRoutingRecord(session as never)?.enabled, false);

    const path = join(store.profileDir, "b.jsonc");
    unlinkSync(path);
    coldRuntime.release(resumed);
    const unavailable = await coldRuntime.hydrateAgent(resumed);
    assert.equal(unavailable.admission.document, null);
    const toggle = { sessionId: agent.id!, enabled: true, expectedRevision: unavailable.revision };
    await assert.rejects(coldRuntime.updateSession(resumed, toggle, globalOn, () => { throw new Error("revoked"); }), /revoked/);
    assert.equal(readSubagentRoutingRecord(session as never)?.enabled, false);
    const toggled = await coldRuntime.updateSession(resumed, toggle, globalOn);
    assert.equal(toggled.appliedRevision, null);
    assert.deepEqual(readSubagentRoutingRecord(session as never), { version: 1, enabled: true, profileScope: "selected", profileId: "b", encouragementPolicy: null });
    await assert.rejects(coldRuntime.updateSession(resumed, {
      sessionId: agent.id!, profileScope: "selected", profileId: "b", expectedRevision: toggled.revision,
    }, globalOn), { code: "not-found" });
    writeFileSync(path, formatSubagentRoutingProfileJsonc(createStarterSubagentRoutingProfile("b", "Repaired B")));
    assert.equal((await coldRuntime.hydrateAgent(resumed)).admission.document, null);
    coldRuntime.release(resumed);
    assert.equal((await coldRuntime.hydrateAgent(resumed)).admission.document?.label, "Repaired B");
    await coldRuntime.updateSession(resumed, { sessionId: agent.id!, profileScope: "none" }, globalOn);
    coldRuntime.release(resumed);
    assert.equal((await coldRuntime.hydrateAgent(resumed)).admission.document, null);
    const inherited = await coldRuntime.updateSession(resumed, { sessionId: agent.id!, profileScope: "inherit" }, globalOn);
    assert.equal(inherited.profileId, "a");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
