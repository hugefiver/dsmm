import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { SessionProfileSnapshot } from "../lib/profile-types.js";
import { SessionId } from "@deepseek-ai/dsh-session";
import { pluginRecordOf } from "@deepseek-ai/dsh-session-store";
import { createSession } from "./session-fixture.ts";
import type { DshAgent, DshCommandsRegistry, DshContext, DshLlmCallConfig, DshModelSelection } from "../lib/dsh-types.js";
import { DEFAULT_DSMM_SETTINGS } from "../lib/settings.js";
import type { DsmmProfileAdmission, DsmmSettings, DsmmSettingsGetter } from "../lib/settings.js";
import { DeepworkModeController } from "../lib/state.js";
import { createDsmmTuiSettingsSection, registerDsmmTuiAdapter } from "../lib/tui-adapter.js";
import type { DsmmTuiClock } from "../lib/tui-adapter.js";
import { DSMM_TUI_CONTRIBUTIONS } from "../lib/tui-actions.js";
import { DsmmProfileRuntime } from "../lib/profile-runtime.js";
import { ProfileStore } from "../lib/profile-store.js";
import { DsmmSubagentRoutingRuntime } from "../lib/subagent-routing-runtime.js";
import { SubagentRoutingProfileStore } from "../lib/subagent-routing-store.js";
import { resolveConfig } from "../lib/settings.js";
import type { DsmmDeploymentConfig, GlobalConfigSaveRequest, GlobalConfigSnapshot } from "../lib/deployment-config.js";
import type { DsmmCommandDefinition } from "../lib/commands.js";
import { DsmmRolePolicy } from "../lib/role-policy.js";

class FakeCommands implements DshCommandsRegistry {
  readonly definitions = new Map<string, DsmmCommandDefinition>();
  register(definition: DsmmCommandDefinition): () => void {
    if (this.definitions.has(definition.name)) throw new Error(`duplicate ${definition.name}`);
    this.definitions.set(definition.name, definition);
    return () => { if (this.definitions.get(definition.name) === definition) this.definitions.delete(definition.name); };
  }
}

class FakeHost {
  readonly generationId: string;
  readonly definitions = new Map<string, DsmmCommandDefinition>();
  readonly grantListeners = new Set<() => void>();
  allowed = true;
  admitted = true;
  readonly grants = {
    allows: (_ctx: DshContext, permission: string, scope: string) => {
      assert.equal(permission, "commands.invoke");
      assert.equal(scope, "com.hugefiver.dsmm.manage");
      return this.allowed;
    },
    onChange: (_ctx: DshContext, listener: () => void) => {
      this.grantListeners.add(listener);
      return () => { this.grantListeners.delete(listener); };
    }
  };
  constructor(generationId: string) { this.generationId = generationId; }
  registerCommand(_ctx: DshContext, contributionId: string, definition: DsmmCommandDefinition): () => void {
    if (!this.admitted) throw Object.assign(new Error("component is not admitted yet"), { code: "COMPONENT_NOT_ADMITTED" });
    if (this.definitions.has(contributionId)) throw new Error(`duplicate ${contributionId}`);
    this.definitions.set(contributionId, definition);
    return () => { if (this.definitions.get(contributionId) === definition) this.definitions.delete(contributionId); };
  }
}

class ManualClock implements DsmmTuiClock {
  private readonly tasks = new Set<() => void>();
  setTimeout(callback: () => void, _delayMs: number): unknown { this.tasks.add(callback); return callback; }
  clearTimeout(handle: unknown): void { this.tasks.delete(handle as () => void); }
  runNext(): void {
    const task = this.tasks.values().next().value as (() => void) | undefined;
    assert.notEqual(task, undefined);
    this.tasks.delete(task!);
    task!();
  }
  get size(): number { return this.tasks.size; }
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function fixture(dialogs?: object, settings = DEFAULT_DSMM_SETTINGS) {
  const services = new Map<string, unknown>();
  const listeners = new Set<(name: string) => void>();
  const effects: (() => void)[] = [];
  const commands = new FakeCommands();
  services.set("commands", commands);
  if (dialogs !== undefined) services.set("tuiDialogs", dialogs);
  const ctx = {
    get(name: string, _strict?: boolean) { return services.get(name); },
    on(event: string, listener: (name: string) => void) {
      if (event === "internal/service") listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    effect(callback: () => () => void) { const dispose = callback(); effects.push(dispose); return () => {}; },
    logger: { warn() {} }
  } as unknown as DshContext;
  const emit = (name: string) => { for (const listener of listeners) listener(name); };
  const admission: DsmmProfileAdmission = { settings, profile: null, epoch: "a".repeat(64), scope: "global-default" };
  const getSettings = ((agent?: DshAgent) => {
    if (agent !== undefined && services.get("agents") === undefined) throw new Error("no Agent registry");
    return settings;
  }) as DsmmSettingsGetter;
  getSettings.admission = () => admission;
  getSettings.subagentRuntime = () => ({ binding: "stock", deliveryFenceReady: true, restartRequired: false });
  const desired = { settings: DEFAULT_DSMM_SETTINGS, global: {}, profile: {}, globalRevision: "global-1", nativeRevision: "native-1",
    nativeFormRevision: 1, nativeNamespace: "dsmm", entryId: "dsmm", hostProfileKey: "profile", sources: {} };
  let globalSave: GlobalConfigSaveRequest | undefined;
  const deployment = {
    async readDesired() { return desired; },
    async readGlobal(): Promise<GlobalConfigSnapshot> { return { config: {}, revision: "global-1" }; },
    async saveGlobal(request: GlobalConfigSaveRequest, authority: () => void): Promise<GlobalConfigSnapshot> {
      authority(); globalSave = request; return { config: {}, revision: "global-2" };
    }
  } as unknown as DsmmDeploymentConfig;
  const profiles = {} as DsmmProfileRuntime;
  const controller = new DeepworkModeController(ctx, () => true, () => true);
  return { ctx, services, commands, effects, emit, getSettings, admission, deployment, profiles, controller,
    globalSave: () => globalSave };
}

async function managedFixture(t: TestContext, dialogs?: object, options: {
  settings?: DsmmSettings; agent?: Partial<DshAgent>; roster?: boolean; profiles?: DsmmProfileRuntime; subagentRouting?: DsmmSubagentRoutingRuntime; deployment?: DsmmDeploymentConfig;
  clock?: DsmmTuiClock; allowed?: boolean; admitted?: boolean;
} = {}) {
  const f = fixture(dialogs, options.settings);
  const host = new FakeHost("generation-managed");
  if (options.allowed === false) host.allowed = false;
  if (options.admitted === false) host.admitted = false;
  f.services.set("tuiPluginHost", host);
  const session = createSession(SessionId("tui-managed"));
  const agent: DshAgent = { id: session.id, session, ...options.agent };
  f.services.set("agents", options.roster
    ? { get: (id: string) => id === agent.id ? agent : undefined, list: () => [agent], roots: () => [agent], isOwnedBy: () => false }
    : { get: () => agent });
  const adapter = registerDsmmTuiAdapter(f.ctx, { controller: f.controller, getSettings: f.getSettings, profiles: options.profiles ?? f.profiles,
    ...(options.subagentRouting === undefined ? {} : { subagentRouting: options.subagentRouting }),
    deployment: options.deployment ?? f.deployment, ...(options.clock ? { clock: options.clock } : {}) });
  t.after(() => adapter.dispose());
  await adapter.settled();
  const command = host.definitions.get(DSMM_TUI_CONTRIBUTIONS.manage)!;
  const run = (rawInput: string, signal?: AbortSignal) => command.handler({ agent, rawInput, ...(signal ? { signal } : {}) });
  return { ...f, host, session, agent, adapter, command, run };
}

test("TUI settings use the exact native namespace and typed inherit clears", () => {
  const section = createDsmmTuiSettingsSection("real-native-entry");
  assert.equal(section.ns, "real-native-entry");
  assert.deepEqual(section.fields.map(field => field.path.join(".")), [
    "rootModelPolicy", "defaultActive", "locale", "workflow.policy", "subagents.toolTopology",
    "subagents.nativeModelRouting.enabled", "subagents.nativeModelRouting.orchestratorEnabled",
    "subagents.nativeModelRouting.encourageSubagent", "subagents.nativeModelRouting.encouragementPolicy"
  ]);
  const delegation = section.fields.at(-1)!;
  assert.deepEqual(delegation.parse?.("inherit"), { kind: "clear" });
  assert.equal(delegation.parse?.("other"), undefined);
  for (const value of ["standard", "all", "starred-only"]) {
    assert.equal(delegation.format?.(value), value);
    assert.deepEqual(delegation.parse?.(value), { kind: "set", value });
  }
  assert.equal(section.fields.some(field => field.path.includes("profile") || field.path.includes("model")), false);
  const policy = section.fields[0]!;
  assert.deepEqual(policy.parse?.("inherit"), { kind: "clear" });
  assert.deepEqual(policy.parse?.("configured"), { kind: "set", value: "configured" });
  const enabled = section.fields[1]!;
  assert.equal(enabled.format?.(false), "false");
  assert.deepEqual(enabled.parse?.("false"), { kind: "set", value: false });
  assert.deepEqual(enabled.parse?.("inherit"), { kind: "clear" });
  const nativeRouting = section.fields[5]!;
  assert.equal(nativeRouting.format?.(true), "true");
  assert.deepEqual(nativeRouting.parse?.("true"), { kind: "set", value: true });
  assert.deepEqual(nativeRouting.parse?.("inherit"), { kind: "clear" });
});

test("TUI mounts settings once the native entry becomes active without a service change", async t => {
  const f = fixture();
  const active = gate();
  const fiber = { state: 1, await: () => active.promise };
  Object.assign(f.deployment, { nativeEntry: { fiber } });
  const registered: string[] = [];
  f.services.set("tuiPluginHost", new FakeHost("generation-1"));
  f.services.set("settings", { describe: () => fiber.state === 2 ? [{ ns: "dsmm", revision: 0 }] : [] });
  f.services.set("tuiSettingsSections", { register(section: { ns: string }) {
    registered.push(section.ns);
    return () => registered.pop();
  } });
  const adapter = registerDsmmTuiAdapter(f.ctx, { controller: f.controller, getSettings: f.getSettings, profiles: f.profiles, deployment: f.deployment });
  t.after(() => adapter.dispose());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(registered, []);
  fiber.state = 2;
  active.release();
  await adapter.settled();
  assert.deepEqual(registered, ["dsmm"]);
});

test("late TUI ownership disposes raw commands and never restores them after service loss", async () => {
  const f = fixture();
  const sections = { registered: undefined as ReturnType<typeof createDsmmTuiSettingsSection> | undefined,
    register(section: ReturnType<typeof createDsmmTuiSettingsSection>) { this.registered = section; return () => { if (this.registered === section) this.registered = undefined; }; } };
  f.services.set("settings", { describe: () => [{ ns: "dsmm", revision: 1 }] });
  f.services.set("tuiSettingsSections", sections);
  const adapter = registerDsmmTuiAdapter(f.ctx, { controller: f.controller, getSettings: f.getSettings, profiles: f.profiles, deployment: f.deployment });
  await adapter.settled();
  assert.deepEqual([...f.commands.definitions.keys()].sort(), ["deepwork", "dsmm-status"]);
  assert.equal(adapter.rawCommandsRegistered, true);

  const first = new FakeHost("generation-1");
  f.services.set("tuiPluginHost", first); f.emit("tuiPluginHost");
  await adapter.settled();
  assert.equal(adapter.managed, true);
  assert.equal(adapter.rawCommandsRegistered, false);
  assert.equal(f.commands.definitions.size, 0);
  assert.deepEqual([...first.definitions.keys()].sort(), Object.values(DSMM_TUI_CONTRIBUTIONS).sort());
  assert.deepEqual([...first.definitions.values()].map(definition => definition.name), ["dsmm"]);
  assert.equal(sections.registered?.ns, "dsmm");

  f.services.delete("tuiPluginHost"); f.emit("tuiPluginHost");
  await adapter.settled();
  assert.equal(first.definitions.size, 0);
  assert.equal(f.commands.definitions.size, 0, "identified TUI loss must not restore raw commands");
  assert.equal(sections.registered, undefined);

  const second = new FakeHost("generation-2");
  f.services.set("tuiPluginHost", second); f.emit("tuiPluginHost");
  await adapter.settled();
  assert.deepEqual([...second.definitions.keys()].sort(), Object.values(DSMM_TUI_CONTRIBUTIONS).sort());
  adapter.dispose();
  assert.equal(second.definitions.size, 0);
});

test("Desktop keeps the default commands and configured modeName without TUI ownership", async () => {
  for (const modeName of ["deepwork", "focus"]) {
    const f = fixture(undefined, { ...DEFAULT_DSMM_SETTINGS, modeName });
    const adapter = registerDsmmTuiAdapter(f.ctx, { controller: f.controller, getSettings: f.getSettings, profiles: f.profiles, deployment: f.deployment });
    await adapter.settled();
    assert.equal(adapter.managed, false);
    assert.deepEqual([...f.commands.definitions.keys()].sort(), [modeName, "dsmm-status"].sort());
    adapter.dispose();
    assert.equal(f.commands.definitions.size, 0);
  }
});

test("raw session queries use captured settings and discard cancelled or replaced admissions", async t => {
  const f = fixture(undefined, resolveConfig({ locale: "zh-Hans", lsp: { env: { PRIVATE_KEY: "private-value" } } }));
  const session = createSession(SessionId("status-root"));
  const agent: DshAgent = { id: session.id, session, options: { provider: "fixture", model: "selected" } };
  f.services.set("agents", { get: () => agent, list: () => [agent] });
  let admission = { ...f.admission, profile: { id: "focus", revision: "private-revision" } };
  let reads = 0;
  let pending = gate();
  const adapter = registerDsmmTuiAdapter(f.ctx, { ...f, status: {
    assert(target) { assert.equal(target, agent); reads++; return admission; },
    policy: new DsmmRolePolicy(f.ctx, f.getSettings, f.controller),
    subagentRouting: { sessionState() { throw new Error("private-routing-error"); } },
    profiles: { async describe() {
      await pending.promise;
      return { selectedId: null, appliedRevision: null, selectionRevision: "private-selection", profiles: [
        { id: "alternative", revision: "private-revision", label: "private-label" },
        { id: "private-invalid", revision: null },
        ...Array.from({ length: 80 }, (_, index) => ({ id: `item-${index}`, revision: "valid" }))
      ] };
    } }
  } });
  t.after(() => adapter.dispose());
  await adapter.settled();
  const command = f.commands.definitions.get("dsmm-status")!;
  const query = (rawInput: string, signal?: AbortSignal) => command.handler({ rawInput, agent, signal });
  for (const input of ["agents another-id", "Brief", "routing set", "profiles select", "roles\nextra", "json extra"]) {
    assert.equal((await query(input)).kind, "error");
  }
  assert.equal((await query("profiles", AbortSignal.abort())).kind, "error");
  assert.equal(reads, 0);
  const brief = await query(" brief ");
  assert.equal(brief.kind, "success");
  assert.match(brief.text!, /focus/);
  assert.match(brief.text!, /fixture\/selected/);
  assert.match(brief.text!, /\p{Script=Han}/u);
  assert.doesNotMatch(brief.text!, /private|PRIVATE_KEY/);
  const routing = await query("routing");
  assert.equal(routing.kind, "error");
  assert.doesNotMatch(routing.text!, /private/);
  for (const action of ["replace", "abort", "read"]) {
    pending = gate();
    const cancellation = new AbortController();
    const result = query("profiles", cancellation.signal);
    if (action === "replace") admission = { ...admission };
    if (action === "abort") cancellation.abort();
    pending.release();
    const response = await result;
    assert.doesNotMatch(response.text!, /private|item-79/);
    if (action === "read") {
      assert.equal(response.kind, "success");
      assert.match(response.text!, /focus/);
      assert.match(response.text!, /alternative/);
    } else {
      assert.equal(response.kind, "error");
      assert.doesNotMatch(response.text!, /focus|alternative/);
    }
  }
  assert.deepEqual(session.snapshotEvents(), []);
  assert.equal(f.globalSave(), undefined);
});

test("single managed command dispatches status and structured status without dialogs or writes", async t => {
  const f = await managedFixture(t);
  assert.deepEqual([...f.host.definitions.values()].map(definition => definition.name), ["dsmm"]);
  assert.equal((await f.run("status")).kind, "success");
  const structured = await f.run(" status   json ");
  assert.equal(structured.kind, "success");
  assert.equal(typeof JSON.parse(structured.text ?? ""), "object");
  assert.equal((await f.run("status json extra")).kind, "error");
  assert.equal(f.globalSave(), undefined);
  assert.equal(f.session.snapshotEvents().length, 0);
});

test("single managed command dispatches Deepwork messages, off and menu actions", async t => {
  const steered: unknown[] = [];
  const f = await managedFixture(t, { select: async () => "deepwork", input: async () => undefined, confirm: async () => true },
    { agent: { steer: async message => { steered.push(message); }, async runMaintenance(task) { return task(new AbortController().signal); } } });
  assert.equal((await f.run("deepwork continue carefully")).kind, "success");
  assert.equal(f.controller.active(f.agent, false), true);
  assert.equal(steered.length, 1);
  assert.equal((await f.run("deepwork off")).kind, "success");
  assert.equal(f.controller.active(f.agent, false), false);
  assert.equal(steered.length, 1);
  assert.equal((await f.run("")).kind, "success");
  assert.equal(f.controller.active(f.agent, false), true);
  assert.equal(steered.length, 1);
});

test("the single exact grant gates every managed subcommand and never enables raw fallback", async t => {
  let dialogs = 0;
  const f = await managedFixture(t, { select: async () => { dialogs++; return undefined; }, input: async () => undefined, confirm: async () => { dialogs++; return true; } }, { allowed: false });
  for (const rawInput of ["", "status", "status json", "deepwork", "deepwork off", "config", "profiles", "routing"]) {
    assert.equal((await f.run(rawInput)).kind, "error");
  }
  assert.equal(dialogs, 0);
  assert.equal(f.globalSave(), undefined);
  assert.equal(f.session.snapshotEvents().length, 0);
  f.services.delete("tuiPluginHost"); f.emit("tuiPluginHost");
  await f.adapter.settled();
  assert.equal((await f.run("deepwork")).kind, "error");
  assert.equal(f.commands.definitions.size, 0);
});

test("cancelled configuration and menu actions do not write", async t => {
  const selections: (string | undefined)[] = [undefined, "default-active", "true", undefined];
  const f = await managedFixture(t, { select: async () => selections.shift(), input: async () => undefined, confirm: async () => false });
  for (const rawInput of ["config", "config", ""]) assert.equal((await f.run(rawInput)).kind, "error");
  assert.equal((await f.run("deepwork", AbortSignal.abort())).kind, "error");
  assert.equal(f.globalSave(), undefined);
  assert.equal(f.session.snapshotEvents().length, 0);
});

test("the managed dispatcher cannot enable a disabled Deepwork module", async t => {
  let confirmations = 0;
  const settings = { ...DEFAULT_DSMM_SETTINGS, modules: { ...DEFAULT_DSMM_SETTINGS.modules, deepwork: { enabled: false } } };
  const f = await managedFixture(t, { select: async () => undefined, input: async () => undefined, confirm: async () => { confirmations++; return true; } }, { settings });
  assert.equal((await f.run("deepwork")).kind, "error");
  assert.equal(confirmations, 0);
  assert.equal(f.session.snapshotEvents().length, 0);
});

test("a delayed public admission retries on the same live owners without a service event", async t => {
  const clock = new ManualClock();
  const f = await managedFixture(t, undefined, { clock, admitted: false });
  assert.equal(f.adapter.managed, true);
  assert.equal(f.host.definitions.size, 0);
  assert.equal(f.commands.definitions.size, 0);
  assert.equal(clock.size, 1);

  f.host.admitted = true;
  clock.runNext();
  await f.adapter.settled();
  assert.deepEqual([...f.host.definitions.keys()].sort(), Object.values(DSMM_TUI_CONTRIBUTIONS).sort());
  f.adapter.dispose();
  assert.equal(clock.size, 0);
});

test("managed Deepwork requires strict confirmation and owner loss cancels a pending action", async t => {
  let confirm: "false" | "pending" | "true" = "false";
  const dialogs = {
    select: async () => undefined,
    input: async () => undefined,
    confirm(request: { signal?: AbortSignal }) {
      if (confirm === "false") return Promise.resolve(false);
      if (confirm === "true") return Promise.resolve(true);
      return new Promise<boolean>(resolve => request.signal?.addEventListener("abort", () => resolve(false), { once: true }));
    }
  };
  const f = await managedFixture(t, dialogs, { roster: true, agent: { async runMaintenance(task) { return task(new AbortController().signal); } } });
  const { agent, session } = f;

  assert.equal((await f.run("deepwork")).kind, "error");
  assert.equal(session.snapshotEvents().length, 0);
  confirm = "true";
  assert.equal((await f.run("deepwork")).kind, "success");
  assert.equal(session.snapshotEvents().filter(event => pluginRecordOf(event)?.type === "plugin:dsmm/mode").length, 1);

  await f.controller.select(agent, false);
  confirm = "pending";
  const pending = f.run("deepwork");
  await Promise.resolve();
  f.services.delete("tuiPluginHost"); f.emit("tuiPluginHost");
  assert.equal((await pending).kind, "error");
  await f.adapter.settled();
  assert.equal(session.snapshotEvents().filter(event => pluginRecordOf(event)?.type === "plugin:dsmm/mode").length, 2, "only the explicit reset before the pending action committed");
  assert.equal(f.commands.definitions.size, 0);
});

test("managed Deepwork does not steer after its committed mode revision is replaced", async t => {
  const dialogs = { select: async () => undefined, input: async () => undefined, confirm: async () => true };
  let steers = 0;
  const f = await managedFixture(t, dialogs, { roster: true, agent: {
    async steer() { steers++; },
    async runMaintenance(task) {
      const result = await task(new AbortController().signal);
      await f.controller.selectIdle(f.agent, false, false);
      return result;
    }
  } });

  const result = await f.run("deepwork continue carefully");
  assert.equal(result.kind, "success");
  assert.equal(steers, 0);
  assert.equal(f.controller.active(f.agent, false), false);
  assert.equal(f.session.snapshotEvents().filter(event => pluginRecordOf(event)?.type === "plugin:dsmm/mode").length, 2);
});

test("managed Global edit confirms one allowlisted scalar and preserves revision CAS", async t => {
  const selections = ["default-active", "true"];
  const f = await managedFixture(t, { select: async () => selections.shift(), input: async () => undefined, confirm: async () => true }, { roster: true });
  const result = await f.run("config");
  assert.equal(result.kind, "success");
  assert.deepEqual(f.globalSave(), { expectedRevision: "global-1", edits: [{ op: "set", path: ["defaultActive"], value: true }] });
});

test("one action deadline reaches the write authority after confirmation", async t => {
  const selections = ["default-active", "true"];
  const dialogs = { select: async () => selections.shift(), input: async () => undefined, confirm: async () => true };
  const clock = new ManualClock();
  const entered = gate(), release = gate();
  let writes = 0;
  const deployment = {
    async readGlobal(): Promise<GlobalConfigSnapshot> { return { config: {}, revision: "global-deadline" }; },
    async saveGlobal(_request: GlobalConfigSaveRequest, authority: () => void): Promise<GlobalConfigSnapshot> {
      authority(); entered.release(); await release.promise; authority(); writes++;
      return { config: {}, revision: "global-written" };
    }
  } as unknown as DsmmDeploymentConfig;
  const f = await managedFixture(t, dialogs, { roster: true, deployment, clock });

  const pending = f.run("config");
  await entered.promise;
  clock.runNext();
  release.release();
  const result = await pending;
  assert.equal(result.kind, "error");
  assert.equal(writes, 0);
  f.adapter.dispose();
  assert.equal(clock.size, 0);
});

test("configuration rechecks the grant, Host generation and exact Agent after confirmation", async t => {
  for (const change of ["grant", "generation", "agent"] as const) {
    const selections = ["default-active", "true"];
    const f = await managedFixture(t, { select: async () => selections.shift(), input: async () => undefined, confirm: async () => {
      if (change === "grant") f.host.allowed = false;
      if (change === "generation") f.services.set("tuiPluginHost", new FakeHost("generation-replaced"));
      if (change === "agent") f.services.set("agents", { get: () => ({ ...f.agent }) });
      return true;
    } });
    assert.equal((await f.run("config")).kind, "error");
    assert.equal(f.globalSave(), undefined);
    assert.equal(f.session.snapshotEvents().length, 0);
    assert.equal(f.commands.definitions.size, 0);
  }
});

test("managed named-profile Apply forwards the captured session and profile CAS", async t => {
  const selections = ["session", "profile:0"];
  const dialogs = { select: async () => selections.shift(), input: async () => undefined, confirm: async () => true };
  let request: unknown;
  const profiles = {
    async describe() {
      return { selectedId: null, appliedRevision: null, selectionRevision: "global-selection", profiles: [
        { id: "focus", label: "Focus", revision: "b".repeat(64) }
      ], origin: "central", readOnly: false };
    },
    async getSession(sessionAgent: DshAgent) {
      assert.equal(sessionAgent.status, "idle");
      return { sessionId: sessionAgent.id, globalDefault: { selectedId: null, appliedRevision: null, selectionRevision: "global-selection" },
        selection: { selectedId: null, appliedRevision: null, selectionRevision: "session-selection" }, scope: "global-default",
        admissionEpoch: "a".repeat(64), switchAllowed: false, canSelectModel: false, canToggleMode: true, canApplyOverlay: true };
    },
    async selectSession(input: unknown, captured: DshAgent, signal: AbortSignal, authority: () => void) {
      authority(); assert.equal(captured, agent); assert.equal(signal.aborted, false); request = input;
      return { sessionId: agent.id,
        selection: { selectedId: "focus", appliedRevision: "b".repeat(64), selectionRevision: "unavailable", refreshRequired: true },
        admittedSelection: { selectedId: "focus" }, admissionEpoch: "c".repeat(64) };
    }
  } as unknown as DsmmProfileRuntime;
  const f = await managedFixture(t, dialogs, { roster: true, profiles, agent: { status: "idle", async runMaintenance(task) { return task(new AbortController().signal); } } });
  const { agent } = f;
  const result = await f.run("profiles");
  assert.equal(result.kind, "success");
  assert.deepEqual(request, { sessionId: agent.id, id: "focus", expectedSelectionRevision: "session-selection",
    expectedAdmissionEpoch: f.admission.epoch, expectedRevision: "b".repeat(64) });
});

async function sessionApply(t: TestContext, selections: (string | undefined)[], modelApi = true) {
  const offered: string[][] = [];
  const confirmations: string[] = [];
  const f = fixture({
    select: async ({ options }: { options: { id: string }[] }) => { offered.push(options.map(option => option.id)); return selections.shift(); },
    input: async () => undefined,
    confirm: async ({ message }: { message: string }) => { confirmations.push(message); return state.confirmed; }
  });
  const host = new FakeHost("profile-model");
  f.services.set("tuiPluginHost", host);
  const session = createSession(SessionId("tui-profile-model"));
  const current: DshModelSelection = { provider: "original", model: "manual" };
  const state = { current, admission: f.admission, applies: 0, confirmed: true, afterCommit: () => {},
    resolve: async (route: DshLlmCallConfig): Promise<DshLlmCallConfig> => ({ ...route, reasoningEffort: route.reasoningEffort ?? "native-default" }),
    select: (route: DshModelSelection) => { state.current = route; } };
  const resolved: DshLlmCallConfig[] = [], selected: DshModelSelection[] = [];
  const llm = { resolveCallConfig: async (route: DshLlmCallConfig) => { resolved.push(route); return state.resolve(route); } };
  f.services.set("llm", llm);
  const agent: DshAgent = { id: session.id, session, ctx: f.ctx, ...(modelApi ? { model: { current: () => state.current,
    select: (route: DshModelSelection) => { selected.push(route); state.select(route); } } } : {}) };
  f.services.set("agents", { get: () => agent });
  f.getSettings.admission = () => state.admission;
  const revision = "b".repeat(64), epoch = "c".repeat(64);
  const selection = { selectedId: null, appliedRevision: null, selectionRevision: "absent" };
  const before: SessionProfileSnapshot = { sessionId: session.id, selection, globalDefault: selection, scope: "global-default",
    admissionEpoch: state.admission.epoch, switchAllowed: false, canSelectModel: false, canToggleMode: true, canApplyOverlay: true };
  const accepted: SessionProfileSnapshot = { ...before, admissionEpoch: epoch, canSelectModel: true,
    selection: { selectedId: "focus", appliedRevision: revision, selectionRevision: "d".repeat(64) },
    profileModel: { provider: "target", model: "primary", reasoningEffort: "high", temperature: 0.4, customParameters: { example: true } } };
  const profiles = {
    describe: async () => ({ profiles: [{ id: "focus", revision }, ...Array.from({ length: 96 }, (_, i) => ({ id: `other-${i}`, revision }))] }),
    getSession: async () => before,
    selectSession: async (_request: unknown, captured: DshAgent, signal: AbortSignal, authority: () => void) => {
      authority(); assert.equal(captured, agent); signal.throwIfAborted(); state.applies++;
      state.admission = { ...state.admission, epoch }; state.afterCommit(); return accepted;
    }
  } as unknown as DsmmProfileRuntime;
  const adapter = registerDsmmTuiAdapter(f.ctx, { ...f, profiles });
  t.after(() => adapter.dispose());
  await adapter.settled();
  const command = host.definitions.get(DSMM_TUI_CONTRIBUTIONS.manage)!;
  return { run: (signal?: AbortSignal) => command.handler({ agent, rawInput: "profiles", signal }), state, host, session, accepted, offered, confirmations, resolved, selected, services: f.services };
}

test("session Apply defaults to keeping the model, including on Hosts without the selector", async t => {
  for (const legacy of [false, true]) {
    const f = await sessionApply(t, ["session", "profile:0", "apply-only"], !legacy);
    const result = await f.run();
    assert.equal(result.kind, "success"); assert.equal(f.state.applies, 1);
    assert.deepEqual(f.resolved, []); assert.deepEqual(f.selected, []);
    if (legacy) { assert.equal(f.offered.length, 2); assert.match(f.confirmations[0]!, /\/model/u); }
    else assert.deepEqual(f.offered[2], ["apply-only", "apply-model"]);
  }
  const reset = await sessionApply(t, ["session", "baseline"]);
  assert.equal((await reset.run()).kind, "success"); assert.equal(reset.state.applies, 1);
  assert.equal(reset.offered.length, 2); assert.deepEqual(reset.resolved, []); assert.deepEqual(reset.selected, []);
});

test("explicit Apply validates and selects only the accepted profile model fields once", async t => {
  for (const effort of ["high", undefined]) {
    const f = await sessionApply(t, ["session", "profile:0", "apply-model"]);
    if (effort === undefined) delete f.accepted.profileModel!.reasoningEffort;
    assert.equal((await f.run()).kind, "success");
    const route = { provider: "target", model: "primary", ...(effort ? { reasoningEffort: effort } : {}) };
    assert.equal(f.state.applies, 1); assert.deepEqual(f.resolved, [route]); assert.deepEqual(f.selected, [route]);
    assert.deepEqual(f.state.current, route);
  }
});

test("a newer session model choice wins across Apply and asynchronous route validation", async t => {
  for (const during of ["apply", "validation"]) {
    const f = await sessionApply(t, ["session", "profile:0", "apply-model"]);
    if (during === "apply") f.state.afterCommit = () => { f.state.current = { provider: "operator", model: "chosen" }; };
    else f.state.resolve = async route => {
      f.session.append("model/selection", { provider: "operator", model: "chosen" });
      f.session.append("model/selection", { ...f.state.current, reasoningEffort: undefined });
      return route;
    };
    const result = await f.run();
    assert.equal(result.kind, "success"); assert.equal(f.state.applies, 1); assert.deepEqual(f.selected, []);
    assert.equal(f.state.current.model, during === "apply" ? "chosen" : "manual");
  }
});

test("a committed profile survives unconfirmed model selection without fallback or retry", async t => {
  for (const failure of ["missing", "unavailable", "refresh", "grant", "host", "agent", "epoch", "abort", "llm", "provider", "model", "effort", "resolve", "select"]) {
    const f = await sessionApply(t, ["session", "profile:0", "apply-model"]);
    const abort = new AbortController();
    if (failure === "missing") delete f.accepted.profileModel;
    if (failure === "unavailable") f.accepted.canSelectModel = false;
    if (failure === "refresh") f.accepted.selection.refreshRequired = true;
    if (failure === "grant") f.state.afterCommit = () => { f.host.allowed = false; };
    if (failure === "host") f.state.afterCommit = () => { f.services.set("tuiPluginHost", new FakeHost("other")); };
    if (failure === "agent") f.state.afterCommit = () => { f.services.set("agents", { get: () => undefined }); };
    if (failure === "epoch") f.state.resolve = async route => { f.state.admission = { ...f.state.admission, epoch: "e".repeat(64) }; return route; };
    if (failure === "abort") f.state.resolve = async route => { abort.abort(); return route; };
    if (failure === "llm") f.state.resolve = async route => { f.services.delete("llm"); return route; };
    if (["provider", "model", "effort"].includes(failure)) f.state.resolve = async route => ({ ...route, [failure === "effort" ? "reasoningEffort" : failure]: "different" });
    if (failure === "resolve") f.state.resolve = async () => { throw new Error("private provider diagnostic"); };
    if (failure === "select") f.state.select = () => { throw new Error("private selector diagnostic"); };
    const result = await f.run(abort.signal);
    assert.equal(result.kind, "success", failure); assert.equal(f.state.applies, 1);
    assert.doesNotMatch(result.text ?? "", /private .* diagnostic/u);
    assert.equal(f.selected.length, failure === "select" ? 1 : 0, failure);
    assert.deepEqual(f.state.current, { provider: "original", model: "manual" });
  }
});

test("cancelled or unoffered choices never start profile Apply", async t => {
  for (const choices of [["other"], ["session", "profile:96"], ["session", "previous"], ["session", "profile:0", undefined], ["session", "profile:0", "future"]]) {
    const f = await sessionApply(t, choices);
    assert.equal((await f.run()).kind, "error"); assert.equal(f.state.applies, 0); assert.deepEqual(f.selected, []);
  }
  const f = await sessionApply(t, ["session", "profile:0", "apply-model"]);
  f.state.confirmed = false;
  assert.equal((await f.run()).kind, "error"); assert.equal(f.state.applies, 0); assert.deepEqual(f.resolved, []);
});

test("managed future profile selection reports actual committed refresh-required success", async t => {
  const rootDir = mkdtempSync(join(tmpdir(), "dsmm-tui-profile-"));
  let refuseObservation = false;
  const store = new ProfileStore(join(rootDir, "dsmm-profiles"), { observe() { if (refuseObservation) throw new Error("post-commit observation unavailable"); } });
  const runtime = new DsmmProfileRuntime({}, resolveConfig(), store);
  try {
    await runtime.initialize();
    const saved = await runtime.save({ id: "focus", content: JSON.stringify({ version: 1, id: "focus", settings: { defaultActive: true } }), expectedRevision: null });
    const selections = ["future", "profile:0"];
    const dialogs = { select: async () => selections.shift(), input: async () => undefined, confirm: async () => true };
    refuseObservation = true;
    const f = await managedFixture(t, dialogs, { roster: true, profiles: runtime });
    const result = await f.run("profiles");
    assert.equal(result.kind, "success");
    assert.equal((await runtime.admission()).selectedId, saved.id);
    const durable = await store.loadSelection();
    assert.equal(durable.selectedId, saved.id);
    assert.equal(durable.sourceRevision, saved.revision);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test("mode authority is checked inside maintenance immediately before commit", async () => {
  const session = createSession(SessionId("tui-mode-authority"));
  const agent: DshAgent = { id: session.id, session, async runMaintenance(task) { return task(new AbortController().signal); } };
  const controller = new DeepworkModeController({});
  let checks = 0;
  await assert.rejects(controller.select(agent, true, false, () => {
    checks++;
    if (checks === 3) throw new Error("authority revoked");
  }), /authority revoked/u);
  assert.equal(checks, 3);
  assert.equal(session.snapshotEvents().length, 0);
});

test("managed TUI config, status, and routing manage independent subagent routing profiles", async t => {
  const rootDir = mkdtempSync(join(tmpdir(), "dsmm-tui-routing-"));
  const store = new SubagentRoutingProfileStore(join(rootDir, "dsmm-subagent-routing-profiles"));
  const routingSettings = resolveConfig({ subagents: { nativeModelRouting: { enabled: true, orchestratorEnabled: false } } });
  const runtime = new DsmmSubagentRoutingRuntime({}, store, { getSettings: () => routingSettings });
  try {
    await runtime.initialize();
    const saved = await runtime.save({
      id: "tiered",
      content: JSON.stringify({
        version: 1,
        id: "tiered",
        label: "Tiered Routing",
        categories: {
          quick: { description: "Fast checks", chain: [{ provider: "openai", model: "gpt-4.1-mini" }] }
        }
      }),
      expectedRevision: null
    });

    const selections: (string | undefined)[] = [
      "native-subagent-routing", "true",
      "encouragement-policy", "starred-only", "encouragement-policy", "inherit",
      "browse",
      "future", "routing:0",
      "session-toggle", "false",
      "session-profile", "routing:0",
      "session-policy", "starred-only", "session-policy", "inherit", "session-policy", "inherit",
      "future", "none",
      "session-policy", "all",
      "future", "routing:0"
    ];
    let revokeOnConfirm = false;
    let confirm = true;
    const dialogs = {
      select: async () => selections.shift(),
      input: async () => undefined,
      confirm: async () => {
        if (revokeOnConfirm) f.host.allowed = false;
        return confirm;
      }
    };
    const f = await managedFixture(t, dialogs, { roster: true, settings: routingSettings, subagentRouting: runtime });
    runtime.captureForAgent(f.agent);
    const raw = fixture(undefined, routingSettings);
    raw.services.set("agents", f.services.get("agents"));
    const adapter = registerDsmmTuiAdapter(raw.ctx, { ...raw, status: {
      assert: () => raw.admission, policy: new DsmmRolePolicy(raw.ctx, raw.getSettings, raw.controller),
      profiles: raw.profiles, subagentRouting: runtime,
    } });
    t.after(() => adapter.dispose());
    await adapter.settled();
    const routingStatus = () => raw.commands.definitions.get("dsmm-status")!.handler({ agent: f.agent, rawInput: "routing" });

    const cfg = await f.run("config");
    assert.equal(cfg.kind, "success");
    assert.deepEqual(f.globalSave(), {
      expectedRevision: "global-1",
      edits: [{ op: "set", path: ["subagents", "nativeModelRouting", "enabled"], value: true }]
    });
    const path = ["subagents", "nativeModelRouting", "encouragementPolicy"];
    assert.equal((await f.run("config")).kind, "success");
    assert.deepEqual(f.globalSave()?.edits, [{ op: "set", path, value: "starred-only" }]);
    assert.equal((await f.run("config")).kind, "success");
    assert.deepEqual(f.globalSave()?.edits, [{ op: "unset", path }]);

    const browse = await f.run("routing");
    assert.equal(browse.kind, "success");
    assert.match(browse.text ?? "", /This session: enabled=true; override=inherit; profile=none; scope=inherit; encourage=false/u);
    assert.match(browse.text ?? "", /tiered \| Tiered Routing/u);

    const selectFuture = await f.run("routing");
    assert.equal(selectFuture.kind, "success");
    assert.equal((await runtime.describe()).selectedId, saved.id);
    assert.equal(runtime.admission(f.agent).selectedId, null, "running session keeps its captured routing profile");

    const sessionToggle = await f.run("routing");
    assert.equal(sessionToggle.kind, "success");
    assert.equal(runtime.sessionState(f.agent).enabledOverride, false);
    const sessionProfile = await f.run("routing");
    assert.equal(sessionProfile.kind, "success");
    assert.equal(runtime.admission(f.agent).selectedId, "tiered");
    assert.equal((await f.run("routing")).kind, "success");
    const captured = runtime.sessionState(f.agent);
    assert.equal(captured.encouragementPolicyOverride, "starred-only");
    assert.match((await routingStatus()).text!, /starred-only \(session override\)/);
    confirm = false;
    assert.equal((await f.run("routing")).kind, "error");
    assert.equal(runtime.sessionState(f.agent), captured);
    confirm = true;
    assert.equal((await f.run("routing")).kind, "success");
    assert.match((await routingStatus()).text!, /standard \(inherited\)/);

    const status = await f.run("status");
    assert.equal(status.kind, "success");
    assert.match(status.text ?? "", /Native subagent routing \(admitted\): enabled=false; default=true; orchestrator=false; encourage=false; profile=tiered; scope=selected/u);
    assert.match(status.text ?? "", /Future subagent routing default: tiered/u);

    const clearFuture = await f.run("routing");
    assert.equal(clearFuture.kind, "success");
    assert.equal((await runtime.describe()).selectedId, null);

    revokeOnConfirm = true;
    assert.equal((await f.run("routing")).kind, "error");
    assert.equal(runtime.sessionState(f.agent).encouragementPolicyOverride, null);
    f.host.allowed = true;
    const revoked = await f.run("routing");
    assert.equal(revoked.kind, "error");
    assert.equal((await runtime.describe()).selectedId, null);

    const unavailable = await managedFixture(t, { select: async () => "browse", input: async () => undefined, confirm: async () => true }, { roster: true });
    assert.equal((await unavailable.run("routing")).kind, "error");
    assert.equal((await unavailable.run("routing extra")).kind, "error");
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
