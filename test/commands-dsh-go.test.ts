import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { symbols } from "@deepseek-ai/cordis";
import { SettingsController } from "@deepseek-ai/dsh-api-settings-controller";
import { Peer, type PeerScope } from "@deepseek-ai/dsh-client-connection";
import GoSettingsController from "../lib/go-settings-controller.js";
import type { PermissionConfigEditor } from "../src/deployment-permission-rules.js";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { nativeRoutingFixture } from "./native-routing-fixture.ts";

interface Panel {
  view(scope: { sessionId?: string }, caps: { locale: string; components: string[] }): {
    v: number; type: string; submit: string; children: { type: string; bind: string; options: { value: string; label: string }[] }[];
  };
  actions: Record<string, (scope: { sessionId?: string }, event: { signal: AbortSignal; value: unknown }) =>
    { type: string; name: string; args?: string } | undefined>;
}

test("relay operators edit one DSMM layer per revision without changing native clients", async t => {
  const f = await nativeRoutingFixture({}, { controller: true, nativePermissionSettings: true });
  try {
    mkdirSync(f.home, { recursive: true });
    const web = { host: "127.0.0.1" };
    f.ctx.provide("webServer", web);
    await f.ctx.plugin(GoSettingsController).await();
    // Mount a Loader entry with the carrier scope used by ds-harness-remote.
    const file = join(f.profileDir, "relay.mjs");
    writeFileSync(file, `export function apply(ctx) {
      ctx.inject(['settings', 'connection', 'typertGateway'], carrier => { carrier.provide('fixtureRelay', { carrier }); });
    }`);
    const hook = registerHooks({ resolve(id, context, next) {
      return id === "ds-harness-remote" ? { url: pathToFileURL(file).href, shortCircuit: true } : next(id, context);
    } });
    try {
      const id = await f.ctx.loader.create({ name: "ds-harness-remote" });
      await f.ctx.loader.await();
      await f.ctx.loader.resolve(id).fiber!.await();
    } finally { hook.deregister(); }
    const { carrier } = f.ctx.get("fixtureRelay") as { carrier: typeof f.ctx };
    const peer = new Peer(carrier, { principal: { kind: "owner" } });
    const observer = new Peer(carrier, { principal: { kind: "owner" }, interactions: "none" });
    const ns = f.dsmmFiber.entry!.options.id;
    const invoke = (method: string, args: Record<string, unknown>, source: PeerScope = peer) =>
      f.ctx.typertGateway.invoke({ namespace: "settings", method, args, peer: source });
    const describe = async (source: PeerScope = peer) => {
      const response = await invoke("describe", {}, source) as { namespaces: { ns: string; revision: number; value: Record<string, Record<string, unknown>> }[] };
      return response.namespaces.find(row => row.ns === ns);
    };
    const edit = (expectedRevision: number, path: string[], value?: boolean, source?: PeerScope) =>
      invoke("mutate", { ns, expectedRevision, ops: [value === undefined ? { op: "unset", path } : { op: "set", path, value }] }, source);
    const browser = f.ctx.connection.browserPeer;
    const native = (await describe(browser))!;
    assert.equal(native.value.global, undefined);
    const empty = (await describe())!;
    assert.ok(empty);
    assert.equal(empty.value.profile.modeName, "deepwork");
    assert.equal(empty.value.profile.promptOrder, 50);
    assert.equal(empty.value.profile.rootModelPolicy, "native");
    assert.equal((await describe())?.revision, empty.revision);
    const global = ["global", "defaultActive"], profile = ["profile", "defaultActive"];
    for (const denied of [observer, { ...peer, dispose: () => peer.dispose() }]) {
      assert.equal(await describe(denied), undefined);
      await assert.rejects(edit(native.revision, ["defaultActive"], true, denied), { code: "settings/rejected" });
    }
    await assert.rejects(invoke("replace", { ns, section: {}, expectedRevision: native.revision }), { code: "settings/rejected" });
    await assert.rejects(invoke("update", { ns, patch: { defaultActive: true }, expectedRevision: native.revision }), { code: "settings/rejected" });
    await assert.rejects(invoke("mutate", { ns, expectedRevision: empty.revision,
      ops: [global, profile].map(path => ({ op: "set", path, value: true })) }), { code: "settings/rejected" });
    await edit(empty.revision, global, true);
    assert.deepEqual(JSON.parse(readFileSync(join(f.home, "plugins", "dsmm", "config.json"), "utf8")), { defaultActive: true });
    assert.equal((await describe(browser))!.revision, native.revision);
    await assert.rejects(edit(empty.revision, profile, false), { code: "settings/conflict" });
    const inherited = (await describe())!;
    assert.equal(inherited.value.profile.defaultActive, true);
    await edit(inherited.revision, profile, false);
    const overridden = (await describe())!;
    assert.equal(overridden.value.global.defaultActive, true);
    assert.equal(overridden.value.profile.defaultActive, false);
    await edit(overridden.revision, profile);
    assert.equal((await describe())!.value.profile.defaultActive, true);
    const prior = (await describe())!;
    await edit((await describe(browser))!.revision, ["defaultActive"], false, browser);
    await assert.rejects(edit(prior.revision, global, false), { code: "settings/conflict" });

    const editor: PermissionConfigEditor = f.ctx.get("configEditor")!;
    const original = (Reflect.get(editor, symbols.original) ?? editor) as PermissionConfigEditor;
    const write = original.edit.bind(original);
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const queued = t.mock.method(original, "edit", async (...args: Parameters<PermissionConfigEditor["edit"]>) => {
      entered.resolve(); await resume.promise; return write(...args);
    });
    const disconnected = new Peer(carrier, { principal: { kind: "owner" } });
    const late = edit((await describe(disconnected))!.revision, profile, true, disconnected);
    await entered.promise;
    await disconnected.dispose();
    queued.mock.restore();
    resume.resolve();
    await assert.rejects(late, { code: "settings/rejected" });
    assert.equal((await describe())!.value.profile.defaultActive, false);

    // An existing Home patch redirects ConfigEditor.edit away from the profile.
    const homePatch = join(f.home, "cordis.patch.yml");
    const shared = JSON.stringify([{ id: ns, config: f.dsmmFiber.entry!.options.config }]);
    writeFileSync(homePatch, shared);
    await assert.rejects(edit((await describe())!.revision, profile, true), { code: "settings/rejected" });
    assert.equal(readFileSync(homePatch, "utf8"), shared);
    web.host = "0.0.0.0";
    assert.equal(await describe(), undefined);
    await assert.rejects(edit(prior.revision, global, false), { code: "settings/rejected" });
  } finally { await f.dispose(); }
});

test("the Go settings controller is mounted by the marked DSMM root entry", async () => {
  const f = await nativeRoutingFixture({}, { dsmmGoSettingsController: true });
  try {
    assert.ok(f.ctx.get("settingsController") instanceof GoSettingsController);
    assert.equal(Reflect.get(f.ctx.loader.resolve(f.dsmmEntryId!).options, "dsmmGoSettingsController"), true);
  } finally { await f.dispose(); }
});

test("Go session sheet dispatches scoped native commands and leaves the no-bridge path available", { timeout: 20000 }, async () => {
  const f = await nativeRoutingFixture({ modeName: "focus", locale: "zh-Hans" }, { controller: true, nativePermissionSettings: true });
  try {
    const root = await f.create({ agentPreset: "dsmm-orchestrator" });
    const other = await f.create({ agentPreset: "dsmm-orchestrator" });
    const run = async (line: string, agentId = root.id) => {
      const response = await f.ctx.typertGateway.invoke({ namespace: "commands", method: "execute",
        args: { agentId, line, submittedAttachments: [] }, peer: f.ctx.connection.browserPeer }) as { result: { kind: string; text: string } };
      assert.equal(response.result.kind, "success", response.result.text);
      return response.result.text;
    };
    const catalog = await f.ctx.typertGateway.invoke({ namespace: "commands", method: "list",
      args: { agentId: root.id }, peer: f.ctx.connection.browserPeer }) as { name: string }[];
    for (const name of ["dsmm", "dsmm-status", "focus"]) assert.ok(catalog.some(row => row.name === name));
    const active = async (id = root.id) => JSON.parse(await run("/dsmm-status json", id)).mode.active;
    const responses = ["关闭 Deepwork", "开启 Deepwork", "", "/permission full", "会话状态"];
    const remove = root.ctx.on("user-questions/request", async request => {
      assert.equal(request.agent, root);
      const [question] = request.questions;
      const label = responses.shift();
      if (label && !label.startsWith("/")) assert.ok(question.options?.some(option => option.label === label));
      return { answers: [{ id: question.id, selected: label ? [label] : [] }] };
    }, { prepend: true });
    await run("/dsmm");
    assert.equal(await active(), false);
    assert.equal(await active(other.id), true);
    await run("/dsmm config");
    assert.equal(await active(), true);
    for (let i = 0; i < 2; i++) {
      await run("/dsmm");
      assert.equal(await active(), true);
    }
    await run("/dsmm off");
    assert.equal(await active(), false);
    await run("/dsmm on");
    assert.equal(await active(), true);
    assert.equal(await run("/dsmm brief"), await run("/dsmm-status brief"));
    const { v, contributes } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).dshGo;
    assert.equal(v, 1);
    const composer = contributes["composer.actions"];
    assert.ok(Array.isArray(composer) && composer.length > 0 && composer.length <= 2);
    const ids = [...contributes["session.actions"], ...composer, ...contributes.panels].map(item => item.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(composer[0].id, "dsmm-composer");
    assert.equal(composer[0].icon, "workflow");
    for (const { label } of composer) {
      for (const text of [label.zh, label.en]) assert.ok(text.trim() && text.length <= 10);
    }
    const open = composer[0].effect;
    assert.deepEqual(open, { type: "open", page: "panel:dsmm-session" });
    assert.deepEqual(contributes["session.actions"][0].effect, open);
    const target = contributes.panels.find((p: { id: string }) => `panel:${p.id}` === open.page);
    assert.equal(target?.presentation, "sheet");
    const panels = new Map<string, Panel>();
    const mount = async () => {
      const fiber = f.ctx.plugin({ name: "go-panel-receiver", apply(ctx) {
        ctx.provide("dshGo", { ctx, [symbols.tracker]: { associate: "dshGo", property: "ctx" }, panel(id: string, definition: Panel) {
          this.ctx.effect(() => {
            assert.notEqual(this.ctx.fiber, ctx.fiber);
            panels.set(id, definition);
            return () => { panels.delete(id); };
          });
        } });
      } });
      await fiber.await();
      for (const registration of f.ctx.registry.values()) {
        for (const injected of registration.fibers) if ("dshGo" in injected.inject) await injected.await();
      }
      return fiber;
    };
    const form = () => f.ctx.settings.describe().find(row => row.ns === f.dsmmFiber.entry?.options.id)!;
    assert.equal(form().autoGenerate, true);
    const bridge = await mount();
    assert.equal(form().autoGenerate, false);
    assert.ok(form().schema);
    const panel = panels.get(target.id);
    assert.ok(panel);
    const scope = { sessionId: root.id };
    assert.equal(panel.view(scope, { locale: "en", components: ["text"] }).type, "text");
    const view = panel.view(scope, { locale: "zh-CN", components: ["form", "select"] });
    assert.equal(view.v, 2);
    assert.equal(view.type, "form");
    const [select] = view.children;
    assert.equal(select.type, "select");
    const submit = (action: string, sessionId = root.id, signal = new AbortController().signal) =>
      panel.actions[view.submit]({ sessionId }, { signal, value: { values: { [select.bind]: action } } });
    assert.equal(submit("/permission full"), undefined);
    const menu = submit("menu");
    assert.ok(menu);
    assert.equal(await run(`/${menu.name} ${menu.args}`), await run("/dsmm brief"));
    assert.equal(responses.length, 0);
    remove();
    const noAnswer = root.ctx.on("user-questions/request", async () => { throw new Error("private provider error"); }, { prepend: true });
    const help = await run("/dsmm");
    assert.match(help, /\/dsmm .*brief/);
    assert.doesNotMatch(help, /private/);
    assert.equal(await active(), true);
    noAnswer();
    assert.equal(submit("enable", root.id, AbortSignal.abort()), undefined);
    assert.equal(panel.actions[view.submit]({}, { signal: new AbortController().signal, value: { values: { [select.bind]: "disable" } } }), undefined);
    for (const action of ["brief", "roles", "routing", "profiles", "agents", "disable", "enable"]) {
      assert.ok(select.options.some(option => option.value === action));
      const effect = submit(action);
      assert.ok(effect);
      assert.equal(effect.type, "command");
      assert.equal(effect.name, action === "enable" || action === "disable" ? "focus" : "dsmm-status");
      assert.equal(effect.args, action === "enable" ? undefined : action === "disable" ? "off" : action);
      await run(`/${effect.name}${effect.args ? ` ${effect.args}` : ""}`);
      if (action === "disable") {
        assert.equal(await active(), false);
        assert.equal(await active(other.id), true);
      }
    }
    assert.equal(await active(), true);
    assert.equal(f.adapter.calls.length, 0);
    await bridge.dispose();
    assert.equal(panels.size, 0);
    assert.equal(form().autoGenerate, true);
    await run("/dsmm-status brief");
    await mount();
    assert.equal(form().autoGenerate, false);
    assert.notEqual(panels.get(target.id), panel);
  } finally { await f.dispose(); }
});

test("menu keeps an existing /dsmm mode alias and rejects a late choice after a mode change", { timeout: 20000 }, async () => {
  const f = await nativeRoutingFixture({ modeName: "dsmm", locale: "en" }, { controller: true });
  try {
    const root = await f.create({ agentPreset: "standard" });
    const run = async (line: string) => {
      const response = await f.ctx.typertGateway.invoke({ namespace: "commands", method: "execute",
        args: { agentId: root.id, line, submittedAttachments: [] }, peer: f.ctx.connection.browserPeer }) as { result: { kind: string; text: string } };
      return response.result;
    };
    assert.equal((await run("/dsmm")).kind, "success");
    const prompted = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
    root.ctx.on("user-questions/request", async request => {
      prompted.resolve();
      await answer.promise;
      return { answers: [{ id: request.questions[0].id, selected: ["Disable Deepwork"] }] };
    }, { prepend: true });
    const pending = run("/dsmm-status menu");
    await prompted.promise;
    assert.equal((await run("/dsmm off")).kind, "success");
    assert.equal((await run("/dsmm")).kind, "success");
    answer.resolve();
    assert.equal((await pending).kind, "error");
    assert.equal(JSON.parse((await run("/dsmm-status json")).text).mode.active, true);
    assert.equal(f.adapter.calls.length, 0);
  } finally { await f.dispose(); }
});

test("native settings override localizes running tasks and preserves native tool details", { timeout: 20000 }, async () => {
  const f = await nativeRoutingFixture({}, { controller: true, nativePermissionSettings: true });
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  try {
    mkdirSync(f.home, { recursive: true });
    await f.ctx.plugin(SettingsController).await();
    f.ctx.provide("webServer", { host: "127.0.0.1" });
    const deployment = (method: string, args: Record<string, unknown>) => f.ctx.typertGateway.invoke({
      namespace: "dsmmConfig", method, args, peer: f.ctx.connection.browserPeer
    });
    const inspectLayers = async () => await deployment("describeSettings", {}) as {
      globalRevision: string; global: { locale?: string }; desired: { locale?: string }; sources: Record<string, string>;
    };
    const base = await inspectLayers();
    await deployment("save", { request: { expectedRevision: base.globalRevision, edits: [{ op: "set", path: ["locale"], value: "en" }] } });
    assert.equal((await inspectLayers()).sources.locale, "global");
    const rpc = (method: string, args: Record<string, unknown>) => f.ctx.typertGateway.invoke({
      namespace: "settings", method, args, peer: f.ctx.connection.browserPeer
    });
    const describe = async () => {
      const { namespaces } = await rpc("describe", {}) as { namespaces: { ns: string; revision: number; user?: { locale?: string } }[] };
      const form = namespaces.find(entry => entry.ns === f.dsmmFiber.entry?.options.id);
      assert.ok(form);
      return form;
    };
    const { ns, revision } = await describe();
    await rpc("mutate", { ns, expectedRevision: revision, ops: [{ op: "set", path: ["locale"], value: "zh-Hans" }] });
    const updated = await describe();
    assert.equal(updated.user?.locale, "zh-Hans");
    const overridden = await inspectLayers();
    assert.equal(overridden.sources.locale, "profile");
    assert.equal(overridden.global.locale, "en");
    const agent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const callId = ToolCallId("go-category");
    f.adapter.beforeStream = () => { entered.resolve(); return held.promise; };
    const pending = agent.ctx.tools.execute({ agent, signal: new AbortController().signal, log: { turn: 1, step: 1 },
      calls: [{ type: "tool-call", id: callId, name: "dsmm_category", arguments: JSON.stringify({
        category: "dsmm-quick", description: "Inspect the\nsession", prompt: "Local fixture answer"
      }) }] });
    await entered.promise;
    const { result } = await f.ctx.typertGateway.invoke({ namespace: "commands", method: "execute",
      args: { agentId: agent.id, line: "/dsmm agents", submittedAttachments: [] }, peer: f.ctx.connection.browserPeer
    }) as { result: { kind: string; text: string } };
    assert.equal(result.kind, "success");
    assert.match(result.text, /运行中.*Inspect the session/u);
    assert.doesNotMatch(result.text, /Local fixture answer/u);
    held.resolve();
    const batch = await pending;
    assert.equal(batch.results[0].result.isError, false);
    const event = agent.session.snapshotEvents().find(e => e.type === "tool/result");
    assert.ok(event && event.type === "tool/result");
    const { meta } = JSON.parse(JSON.stringify(event.data));
    assert.equal(meta.role, "dsmm-quick");
    assert.equal(meta.label, "Inspect the\nsession");
    assert.ok(result.text.includes(meta.childId));
    const card = meta["dsh-go/view"];
    assert.ok(card, "completed category results need a native Go card");
    assert.equal(card.type, "collapsible");
    assert.equal(card.expanded, false);
    assert.equal(card.label, "Quick: Inspect the session");
    assert.match(card.children[0].text, /状态：已完成\n档位：normal\n路由：继承/u);
    assert.match(card.children[0].text, /模型：.+ → .+/u);
    assert.doesNotMatch(JSON.stringify(card), /Local fixture answer/u);
    await rpc("mutate", { ns, expectedRevision: updated.revision, ops: [{ op: "unset", path: ["locale"] }] });
    assert.equal((await describe()).user?.locale, undefined);
    const inherited = await inspectLayers();
    assert.equal(inherited.desired.locale, "en");
    assert.equal(inherited.sources.locale, "global");
    assert.equal(inherited.globalRevision, overridden.globalRevision);
  } finally { held.resolve(); await f.dispose(); }
});
