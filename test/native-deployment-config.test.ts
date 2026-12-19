import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SubagentRuntime } from "@deepseek-ai/dsh-subagent";
import Schema from "@deepseek-ai/schemastery";
import type { DshAgent as PackageDshAgent } from "../lib/dsh-types.js";
import { nativeConfigRun } from "./native-config-fixture.ts";
import { runFixtureTurn } from "./native-routing-fixture.ts";
import { DSMM_ROLE_IDS } from "../lib/roles.js";
import { DSMM_NATIVE_CONFIG_SCHEMA, validateSparseConfig } from "../lib/settings.js";
import { checkGoEdits, goSettingsForm } from "../lib/go-settings-form.js";
import { readOnlySettings } from "../lib/status.js";

type DshAgent = Omit<PackageDshAgent, "ctx">;

const asDshAgent = (agent: Agent): DshAgent => agent;
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

test("Go settings expose only editable leaves, with sparse overrides and resolved inheritance", () => {
  const marker = "private-fixture";
  const global = validateSparseConfig({
    defaultActive: true, workflow: { reviewCap: 0 }, modules: { deepwork: { enabled: false } },
    roleRouting: { "dsmm-reviewer": { primary: { provider: marker } } },
    runtimeRecovery: { retryOnCodes: [" AbC ", "abc"], idleContinuation: { prompt: marker } },
    presets: { root: marker }, section: marker
  }, true);
  const user = { defaultActive: false, subagents: { maxDepth: 0 }, roleRouting: { "dsmm-reviewer": { primary: { model: marker } } },
    lsp: { env: { TOKEN: marker }, args: [marker], cwd: marker, command: marker },
    permissionControl: { rules: [{ id: marker }], nativeCommands: { entries: [marker] } } };
  const row = { ns: "dsmm", applies: "live" as const, autoGenerate: false, revision: 0, schema: {}, secrets: [{ path: [marker], set: true }],
    base: { promptOrder: 0 }, user, value: { promptOrder: 0, ...user } };
  const view = goSettingsForm(row, global, 17, 3);
  assert.equal(view.revision, 17);
  assert.equal(view.autoGenerate, true);
  assert.ok(!JSON.stringify(view).includes(marker));
  const { schema: { uid, refs }, base, value, user: overrides } = JSON.parse(JSON.stringify(view));
  const fields = refs[uid].dict;
  for (const layer of ["global", "profile"]) {
    const group = refs[fields[layer]];
    assert.equal(group.meta.collapse, true);
    assert.ok(group.meta.description.en && group.meta.description.zh);
    assert.equal(Object.hasOwn(group.dict, "modules"), layer === "global");
    assert.equal(refs[group.dict.defaultActive].meta.default, false);
    assert.equal(refs[group.dict.locale].type, "union");
    assert.equal(refs[group.dict.locale].meta.default, "inherit");
    assert.equal(value[layer].locale, undefined);
    assert.equal(value[layer].workflow.policy, "legacy");
    assert.equal(base[layer].workflow.policy, "legacy");
    assert.equal(value[layer].workflow.reviewCap, 0);
    assert.deepEqual(value[layer].runtimeRecovery.retryOnCodes, ["abc"]);
  }
  assert.equal(base.global.defaultActive, false);
  assert.equal(value.global.defaultActive, true);
  assert.equal(base.profile.defaultActive, true);
  assert.equal(value.profile.defaultActive, false);
  assert.equal(value.profile.promptOrder, 0);
  assert.equal(value.global.subagents.maxDepth, 3);
  assert.equal(value.profile.subagents.maxDepth, 0);
  assert.equal(value.profile.modules, undefined);
  assert.deepEqual(overrides.profile, { defaultActive: false, subagents: { maxDepth: 0 } });
  assert.deepEqual(overrides.global, { defaultActive: true, workflow: { reviewCap: 0 }, modules: { deepwork: { enabled: false } },
    runtimeRecovery: { retryOnCodes: ["abc"] } });
  assert.deepEqual(global.runtimeRecovery?.retryOnCodes, [" AbC ", "abc"]);
});

test("Go edits accept one layer of typed leaf operations and reject hidden and malformed writes", () => {
  const clear = { op: "unset" as const, path: ["profile", "locale"] };
  assert.deepEqual(checkGoEdits([{ op: "set", path: clear.path, value: "inherit" }]), checkGoEdits([clear]));
  assert.deepEqual(checkGoEdits([clear, { op: "set", path: ["profile", "subagents", "maxDepth"], value: 0 }]),
    { layer: "profile", edits: [{ op: "unset", path: ["locale"] }, { op: "set", path: ["subagents", "maxDepth"], value: 0 }] });
  const toggle = { op: "set" as const, path: ["global", "modules", "deepwork", "enabled"], value: false };
  assert.deepEqual(checkGoEdits([toggle]), { layer: "global", edits: [{ op: "set", path: ["modules", "deepwork", "enabled"], value: false }] });
  for (const path of [["modules", "deepwork", "enabled"], ["permissionControl", "rules"], ["permissionControl", "nativeCommands", "entries"],
    ["roleRouting"], ["lsp", "env"], ["section"], ["runtimeRecovery", "idleContinuation", "prompt"], ["subagents"], ["constructor"], []]) {
    assert.throws(() => checkGoEdits([{ op: "unset", path: ["profile", ...path] }]));
  }
  assert.throws(() => checkGoEdits([]));
  assert.throws(() => checkGoEdits([clear, toggle]));
  assert.throws(() => checkGoEdits(Array(129).fill(clear)));
  for (const value of ["false", 0, null, {}, []]) assert.throws(() => checkGoEdits([{ ...toggle, value }]));
  assert.throws(() => checkGoEdits([{ op: "set", path: clear.path, value: "host" }]));
  assert.throws(() => checkGoEdits([{ op: "set", path: ["global", "runtimeRecovery", "retryOnStatusCodes"], value: ["429"] }]));
});

test("root model policy saves stay desired-only; native pin and clear control fresh immutable admissions", { timeout: 20_000 }, async () => {
  const run = nativeConfigRun();
  try {
    const inherited = await run.createProfile("inherited-policy");
    const pinned = await run.createProfile("pinned-policy", { rootModelPolicy: "native" });
    const oldRoot = await inherited.create(), oldAdmission = inherited.runtime.admission(asDshAgent(oldRoot));
    assert.equal(oldAdmission.settings.rootModelPolicy, "native");
    assert.equal(Object.hasOwn((await inherited.deployment.readDesired()).profile, "rootModelPolicy"), false);
    const global = await inherited.deployment.saveGlobal({ expectedRevision: "absent", edits: [
      { op: "set", path: ["rootModelPolicy"], value: "configured" }
    ] }, () => {});
    const desired = await inherited.deployment.readDesired();
    assert.equal(desired.settings.rootModelPolicy, "configured");
    assert.equal(desired.sources.rootModelPolicy, "global");
    assert.equal(readOnlySettings(desired.settings).rootModelPolicy, "configured");
    assert.equal(inherited.runtime.admission(asDshAgent(oldRoot)), oldAdmission);
    assert.equal(oldAdmission.settings.rootModelPolicy, "native");
    const freshRoot = await inherited.create(), freshAdmission = inherited.runtime.admission(asDshAgent(freshRoot));
    assert.equal(freshAdmission.settings.rootModelPolicy, "configured");
    assert.equal(freshAdmission.sources?.rootModelPolicy, "global");
    assert.equal(freshAdmission.sourceCaptures?.fields.rootModelPolicy, "deployment");
    assert.ok(Object.isFrozen(freshAdmission.settings));
    assert.equal(freshAdmission.restartRequired?.includes("rootModelPolicy"), false);
    const pinnedRoot = await pinned.create(), pinnedAdmission = pinned.runtime.admission(asDshAgent(pinnedRoot));
    assert.equal(pinnedAdmission.settings.rootModelPolicy, "native");
    assert.equal(pinnedAdmission.sources?.rootModelPolicy, "profile");
    const descriptor = pinned.descriptor();
    await pinned.settings.mutate(descriptor.ns, [{ op: "unset", path: ["rootModelPolicy"] }], descriptor.revision);
    assert.equal(Object.hasOwn(pinned.persistedConfig(), "rootModelPolicy"), false);
    const clearedDesired = await pinned.deployment.readDesired();
    assert.equal(clearedDesired.settings.rootModelPolicy, "configured");
    assert.equal(clearedDesired.sources.rootModelPolicy, "global");
    assert.equal(pinned.runtime.admission(asDshAgent(pinnedRoot)), pinnedAdmission);
    assert.equal(pinnedAdmission.settings.rootModelPolicy, "native");
    const clearedRoot = await pinned.create();
    assert.equal(pinned.runtime.getSettings(asDshAgent(clearedRoot)).rootModelPolicy, "configured");
    await inherited.deployment.saveGlobal({ expectedRevision: global.revision, edits: [{ op: "unset", path: ["rootModelPolicy"] }] }, () => {});
    assert.equal((await pinned.deployment.readDesired()).settings.rootModelPolicy, "native");
    assert.equal(freshAdmission.settings.rootModelPolicy, "configured");
    inherited.assertLive(); pinned.assertLive();
    assert.equal(inherited.adapter.calls.length, 0);
    assert.equal(pinned.adapter.calls.length, 0);
  } finally { await run.dispose(); }
});

test("native SettingsForms transports populated rules and open model routes through a bridge-compatible schema", async () => {
  const run = nativeConfigRun();
  try {
    const route = { provider: "fixture", model: "custom", max_tokens: 512, toString: "data", hasOwnProperty: false,
      extra: { flags: [null, true, { weight: 0.3 }] } };
    const config = {
      permissionControl: { rules: [
        { id: "read", action: "ask", match: { kind: "outside-read", path: run.home, scope: "tree" },
          source: { kind: "operator", sessionId: "local", savedAt: 123 }, revision: 1, revoked: false },
        { id: "shell", action: "deny", match: { kind: "shell", executable: "node", command: "node -v", workingDirectory: run.home },
          source: { kind: "user-import", label: "imported" }, revision: 2, revoked: true }
      ] as const },
      roleRouting: { "dsmm-reviewer": { primary: route, levels: { low: { reasoningEffort: "low" }, high: route },
        fallbackRoutes: [{ ...route, model: "backup" }] } },
      runtimeRecovery: { fallbackRoutes: [route] }
    };
    const profile = await run.createProfile("populated", config);
    const before = profile.persistedConfig();
    const row = JSON.parse(JSON.stringify(profile.descriptor()));
    const { schema, value, ns, revision } = row;
    const go = goSettingsForm(row, { locale: "zh-Hans" }, 1);
    const projected = JSON.parse(JSON.stringify(go));
    assert.equal(projected.value.profile.locale, "zh-Hans");
    assert.equal(projected.base.profile.locale, "zh-Hans");
    assert.deepEqual(projected.user.profile, { roles: before.roles });
    assert.equal(projected.value.profile.permissionControl.rules, undefined);
    assert.equal(projected.value.profile.runtimeRecovery.fallbackRoutes, undefined);
    const supported = new Set(["object", "dict", "array", "string", "number", "boolean", "const", "union", "intersect", "transform"]);
    for (const graph of [DSMM_NATIVE_CONFIG_SCHEMA.toJSON(), schema]) {
      for (const node of Object.values<{ type: string }>(graph.refs)) assert.ok(supported.has(node.type), node.type);
    }
    const form = new Schema(schema);
    assert.deepEqual(form(value), before);
    assert.throws(() => DSMM_NATIVE_CONFIG_SCHEMA["~standard"].validate({ runtimeRecovery: { fallbackRoutes: [{ ...route, headers: {} }] } }));
    await profile.settings.mutate(ns, [{ op: "set", path: ["defaultActive"], value: true }], revision);
    const expected = { ...before, defaultActive: true };
    assert.deepEqual(profile.persistedConfig(), expected);
    assert.deepEqual(profile.descriptor().value, expected);
    profile.assertLive();
  } finally { await run.dispose(); }
});

test("native SettingsForms persists sparse DSMM deployment without remounting or cancelling busy admissions", { timeout: 20_000 }, async (t) => {
  const run = nativeConfigRun({ managedRuntime: true });
  try {
    const roles = Object.fromEntries(DSMM_ROLE_IDS.map(id => [id, id === "dsmm-orchestrator"]));
    const a = await run.createProfile("omitted", { roles }), b = await run.createProfile("explicit-false", { roles, defaultActive: false });
    const oldRoot = await a.create(), oldB = await b.create();
    const oldAdmission = a.runtime.admission(asDshAgent(oldRoot));
    const oldBAdmission = b.runtime.admission(asDshAgent(oldB));
    assert.equal(oldAdmission.settings.defaultActive, false);
    assert.equal(Object.hasOwn((await a.deployment.readDesired()).profile, "defaultActive"), false);
    assert.equal((await b.deployment.readDesired()).profile.defaultActive, false);
    const initial = JSON.parse(JSON.stringify(a.descriptor()));
    assert.equal(initial.revision, 0);
    const { uid, refs } = initial.schema;
    const fields = refs[uid].dict;
    assert.equal(Object.hasOwn(fields, "modules"), false);
    const subagents = refs[fields.subagents];
    const background = refs[subagents.dict.enableRunInBackground];
    assert.equal(subagents.meta.collapse, true);
    assert.equal(refs[fields.roles].meta.collapse, true);
    assert.equal(refs[fields.rootModelPolicy].type, "union");
    assert.equal(background.type, "boolean");
    for (const field of [refs[fields.defaultActive], refs[fields.locale], subagents, background, refs[refs[fields.workflow].dict.policy]]) {
      assert.ok(field.meta.description.en.trim());
      assert.ok(field.meta.description.zh.trim());
      assert.equal(Object.hasOwn(field.meta, "default"), false);
    }
    assert.equal(b.descriptor().revision, 0);
    const originalPatchA = readFileSync(a.patchPath, "utf8"), originalPatchB = readFileSync(b.patchPath, "utf8");
    const effective = a.fiber.effectiveConfig;
    assert.ok(effective && typeof effective === "object");
    const activeRef = Reflect.get(effective, "defaultActive");
    const workflowRef = Reflect.get(effective, "workflow");
    const global = await a.deployment.saveGlobal({ expectedRevision: "absent", edits: [{ op: "set", path: ["defaultActive"], value: true }] }, () => {});
    const globalPath = join(run.home, "plugins", "dsmm", "config.json");
    const globalBytes = readFileSync(globalPath, "utf8");
    assert.deepEqual(JSON.parse(globalBytes), { defaultActive: true });
    assert.equal((await b.deployment.readGlobal()).revision, global.revision, "two native profiles share one global store");
    assert.equal(readFileSync(a.patchPath, "utf8"), originalPatchA);
    assert.equal(readFileSync(b.patchPath, "utf8"), originalPatchB);
    a.assertLive(); b.assertLive();
    assert.equal(a.lifecycle.partialDisposes, 0, "global save must not enter the native Loader update path");
    assert.equal(b.lifecycle.partialDisposes, 0);
    const inheritedRoot = await a.create(), pinnedRoot = await b.create();
    assert.equal(a.runtime.getSettings(asDshAgent(inheritedRoot)).defaultActive, true, "omission inherits global rather than transport defaults");
    assert.equal(b.runtime.getSettings(asDshAgent(pinnedRoot)).defaultActive, false, "explicit built-in false overrides global true");
    assert.equal(a.runtime.admission(asDshAgent(inheritedRoot)).sources?.defaultActive, "global");
    assert.equal(b.runtime.admission(asDshAgent(pinnedRoot)).sources?.defaultActive, "profile");

    const started = gate(), finish = gate();
    let requestSignal: AbortSignal | undefined;
    a.adapter.beforeStream = async (options) => {
      requestSignal = options.signal;
      options.signal?.addEventListener("abort", finish.release, { once: true });
      started.release();
      try { await finish.promise; }
      finally { options.signal?.removeEventListener("abort", finish.release); }
    };
    t.signal.addEventListener("abort", finish.release, { once: true });
    oldRoot.followup(createUserMessage({ content: [{ type: "text", text: "Hold this local request during a native settings save" }], source: { kind: "user" } }));
    try {
      await started.promise;
      assert.equal(oldRoot.status, "running");
      assert.ok(requestSignal);
      const before = a.descriptor();
      await a.settings.mutate(before.ns, [
        { op: "set", path: ["defaultActive"], value: false },
        { op: "set", path: ["workflow", "reviewCap"], value: 2 },
        { op: "set", path: ["roles", "dsmm-planner"], value: true },
        { op: "set", path: ["skills", "debugging"], value: false },
        { op: "set", path: ["runtimeRecovery", "enabled"], value: true }
      ], before.revision);
      a.assertLive(); b.assertLive();
      assert.equal(a.fiber.effectiveConfig, effective);
      assert.equal(Reflect.get(effective, "defaultActive"), activeRef, "native refs retain identity");
      assert.equal(Reflect.get(effective, "workflow"), workflowRef);
      assert.equal(activeRef.get(), false);
      assert.equal(workflowRef.get().reviewCap, 2);
      assert.equal(requestSignal.aborted, false, "native save must not abort a live AgentLoop request");
      assert.equal(oldRoot.status, "running");
      assert.equal(a.ctx.agents.get(oldRoot.id), oldRoot);
      assert.equal(a.runtime.admission(asDshAgent(oldRoot)), oldAdmission, "the complete old admission remains pinned");
      assert.equal(oldAdmission.settings.workflow.reviewCap, 5);
      assert.equal(oldAdmission.settings.skills.debugging, true);
      assert.equal(oldAdmission.settings.runtimeRecovery.enabled, false);
      const persisted = a.persistedConfig();
      assert.equal(persisted.defaultActive, false);
      assert.equal(persisted.workflow?.reviewCap, 2);
      assert.equal(persisted.roles?.["dsmm-planner"], true);
      assert.equal(persisted.skills?.debugging, false);
      assert.equal(persisted.runtimeRecovery?.enabled, true);
      assert.notEqual(readFileSync(a.patchPath, "utf8"), originalPatchA, "ConfigEditor must write the native profile patch");
      assert.equal(readFileSync(b.patchPath, "utf8"), originalPatchB, "a native save must not patch another profile");
      assert.equal(readFileSync(globalPath, "utf8"), globalBytes, "profile save must not write the shared global base");
      assert.equal(a.descriptor().revision, before.revision + 1);
      await assert.rejects(a.settings.mutate(before.ns, [{ op: "unset", path: ["defaultActive"] }], before.revision),
        { code: "SETTINGS_CONFLICT", expected: before.revision, actual: before.revision + 1 });
      assert.equal(a.persistedConfig().defaultActive, false);
    } finally {
      finish.release();
      await oldRoot.whenIdle();
      a.adapter.beforeStream = undefined;
      t.signal.removeEventListener("abort", finish.release);
    }
    assert.equal(a.adapter.calls.length, 1, "the busy request completes without cancellation/retry");
    assert.ok(oldRoot.session.snapshotEvents().some((event) => event.type === "assistant/message" && JSON.stringify(event.data).includes("fixture complete")), "the original request must actually finish");
    assert.ok(oldRoot.session.snapshotEvents().some((event) => event.type === "turn/end" && event.data.reason.kind === "completed"));

    const newRoot = await a.create();
    const newAdmission = a.runtime.admission(asDshAgent(newRoot));
    assert.notEqual(newAdmission.epoch, oldAdmission.epoch);
    assert.equal(newAdmission.settings.defaultActive, false);
    assert.equal(newAdmission.settings.workflow.reviewCap, 2);
    assert.equal(newAdmission.settings.skills.debugging, false);
    assert.equal(newAdmission.settings.runtimeRecovery.enabled, true);
    assert.equal(newAdmission.deployment?.profile.roles?.["dsmm-planner"], true);
    assert.equal(newAdmission.settings.roles["dsmm-planner"], false, "a desired role cannot conjure missing startup substrate");
    assert.deepEqual(newAdmission.restartRequired, ["roles.dsmm-planner"]);
    assert.notEqual(newAdmission.deployment?.nativeRevision, oldAdmission.deployment?.nativeRevision);
    assert.equal(newAdmission.deployment?.globalRevision, global.revision);
    assert.equal(newAdmission.deployment?.nativeFormRevision, a.descriptor().revision);
    assert.equal(newAdmission.deployment?.nativeNamespace, a.descriptor().ns);
    const beforeInherited = a.adapter.calls.length;
    await runFixtureTurn(inheritedRoot);
    assert.equal(a.adapter.calls.length, beforeInherited + 1);
    assert.ok(inheritedRoot.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "completed"));
    assert.ok((await a.ctx.systemPrompt.assemble({ scope: inheritedRoot })).sections.some(section => section.name === "dsmm:deepwork" && section.text.length > 0));
    await runFixtureTurn(newRoot);
    assert.equal(a.adapter.calls.length, beforeInherited + 2);
    assert.ok(newRoot.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "completed"));
    assert.equal((await a.ctx.systemPrompt.assemble({ scope: newRoot })).sections.some(section => section.name === "dsmm:deepwork" && section.text.length > 0), false);

    for (const profile of [a, b]) {
      const descriptor = profile.descriptor();
      await profile.settings.mutate(descriptor.ns, [{ op: "unset", path: ["defaultActive"] }], descriptor.revision);
      profile.assertLive();
      assert.equal(Object.hasOwn(profile.persistedConfig(), "defaultActive"), false, "unset removes the native override, not just the live value");
      assert.equal(Object.hasOwn((await profile.deployment.readDesired()).profile, "defaultActive"), false);
      const nextRoot = await profile.create();
      const admission = profile.runtime.admission(asDshAgent(nextRoot));
      assert.equal(admission.settings.defaultActive, true, "native unset inherits the unchanged global true");
      assert.equal(admission.sources?.defaultActive, "global");
      assert.equal(admission.deployment?.globalRevision, global.revision);
    }
    assert.equal(a.runtime.admission(asDshAgent(oldRoot)), oldAdmission);
    assert.equal(b.runtime.admission(asDshAgent(oldB)), oldBAdmission);
    assert.equal(b.runtime.getSettings(asDshAgent(pinnedRoot)).defaultActive, false);
    assert.equal(a.runtime.admission(asDshAgent(newRoot)), newAdmission);
    assert.equal(readFileSync(globalPath, "utf8"), globalBytes);
    a.assertLive(); b.assertLive();
    // Include's forced empty-pending update can emit the compatibility signal
    // without updating or disposing a fiber. Assert the actual lifetime seam.
    a.assertLive(); b.assertLive();
    const liveRoots = a.ctx.agents.list();
    await assert.rejects(a.create(oldRoot), { code: "UNAUTHORIZED" }, "malformed native child headers cannot gain admission from parent lineage alone");
    assert.deepEqual(a.ctx.agents.list(), liveRoots, "failed child admission is rolled back without disposing its live parent");
    assert.equal(a.runtime.admission(asDshAgent(oldRoot)), oldAdmission);
    assert.equal(a.lifecycle.agentDisposals, 1, "only the rejected child is disposed");
    assert.equal(a.lifecycle.scopeDisposals, 0);
    assert.equal(a.lifecycle.updates, 0);
  } finally {
    await run.dispose();
    assert.equal(existsSync(run.root), false, "remove only this run's marked fixture tree");
  }
});

test("official native runtime supports Core off and on requests without an alternate owner", { timeout: 20_000 }, async () => {
  const run = nativeConfigRun({ stockRuntime: true });
  try {
    const roles = Object.fromEntries(DSMM_ROLE_IDS.map(id => [id, id === "dsmm-orchestrator"]));
    const off = await run.createProfile("core-off", { roles });
    const offRoot = await off.create();
    assert.ok(off.ctx.get("subagents") instanceof SubagentRuntime, "official stock runtime remains available without managed delivery");
    assert.equal(off.runtime.getSettings.subagentRuntime?.().binding, "stock");
    assert.equal(off.runtime.getSettings.subagentRuntime?.().deliveryFenceReady, true);
    const offAdmission = off.runtime.admission(asDshAgent(offRoot));
    await runFixtureTurn(offRoot);
    assert.equal(off.adapter.calls.length, 1);
    assert.equal((await off.ctx.systemPrompt.assemble({ scope: offRoot })).sections.some(section => section.name === "dsmm:deepwork" && section.text.length > 0), false);
    assert.ok(offRoot.session.snapshotEvents().some(event => event.type === "turn/end" && event.data.reason.kind === "completed"));

    const on = await run.createProfile("no-delivery-on", { roles, defaultActive: true });
    assert.equal(on.runtime.getSettings().defaultActive, true);
    assert.equal(on.runtime.getSettings.subagentRuntime?.().binding, "stock");
    const onRoot = await on.create();
    await runFixtureTurn(onRoot);
    assert.equal(on.adapter.calls.length, 1);
    assert.ok((await on.ctx.systemPrompt.assemble({ scope: onRoot })).sections.some(section => section.name === "dsmm:deepwork" && section.text.length > 0));
    for (const [profile, root] of [[off, offRoot], [on, onRoot]] as const) {
      assert.equal(profile.ctx.get("dsmmNativeAdmission")!.policy.identity(asDshAgent(root)).role, undefined);
      assert.equal(root.ctx.tools.getAll(root).some(tool => tool.name.startsWith("dsmm_")), false);
      const request = profile.adapter.calls[0];
      assert.deepEqual({ provider: request.provider, model: request.model, reasoningEffort: request.reasoningEffort },
        { provider: "fixture", model: "native-default", reasoningEffort: "low" });
    }
    assert.equal(on.ctx.agents.get(onRoot.id), onRoot);
    assert.equal(off.runtime.admission(asDshAgent(offRoot)), offAdmission, "another profile must not alter the Core admission");
    assert.equal(off.ctx.agents.get(offRoot.id), offRoot);
    assert.equal(off.adapter.calls.length, 1);
  } finally {
    await run.dispose();
    assert.equal(existsSync(run.root), false, "remove only this run's marked fixture tree");
  }
});

test("native settings refuses unknown, ordinary and raw-reference edits without changing DSMM config", { timeout: 20_000 }, async () => {
  const run = nativeConfigRun({ stockRuntime: true });
  try {
    const f = await run.createProfile("refusals");
    const descriptor = f.descriptor();
    const bytes = readFileSync(f.patchPath, "utf8");
    const desired = await f.deployment.readDesired();
    const effective = f.fiber.effectiveConfig;
    assert.ok(effective && typeof effective === "object");
    const rawRef = Reflect.get(effective, "defaultActive");
    assert.equal(typeof rawRef.get, "function", "use the real Cordis volatile reference, not a fake raw value");
    for (const [path, value, error] of [
      [["unknown"], true, /not volatile/],
      [["modules", "deepwork", "enabled"], false, /not volatile/],
      [["modules"], { deepwork: { enabled: false } }, /not volatile/],
      [["sessionPersistence"], { root: join(f.dir, "must-not-be-mounted") }, /not volatile/],
      [["defaultActive"], rawRef, /Config .*contains/]
    ] as const) {
      await assert.rejects(f.settings.mutate(descriptor.ns, [{ op: "set", path: [...path], value }], descriptor.revision), error);
      assert.equal(readFileSync(f.patchPath, "utf8"), bytes);
      assert.deepEqual(await f.deployment.readDesired(), desired);
      assert.equal(f.descriptor().revision, descriptor.revision);
      f.assertLive();
      assert.equal(f.lifecycle.partialDisposes, 0);
    }
  } finally {
    await run.dispose();
    assert.equal(existsSync(run.root), false, "remove only this run's marked fixture tree");
  }
});
