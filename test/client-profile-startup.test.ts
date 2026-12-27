import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { test } from "node:test";
import * as Cordis from "@deepseek-ai/cordis";
import { Context } from "@deepseek-ai/cordis";
import type { Service } from "@deepseek-ai/cordis";
import * as ConnectionHost from "@deepseek-ai/dsh-client-connection";
import { TypertGatewayService } from "@deepseek-ai/dsh-api-gateway";
import { RemoteError, remoteErrorOf } from "@deepseek-ai/dsh-typert-protocol";
import { TypertRegistry } from "@deepseek-ai/dsh-typert-registry";
import type * as ConnectionClient from "@deepseek-ai/dsh-client-connection/client";
import type * as RendererClient from "@deepseek-ai/dsh-client-ui-renderer/client";
import type * as LocaleClient from "@deepseek-ai/dsh-client-locale/client";
import type { SlotComponent, ComposedProps } from "@deepseek-ai/dsh-client-ui-slots";
import type { ProfilesInjected } from "../src/client/ProfilesSection.js";
import type { DeploymentPageProps } from "../src/client/DeploymentPage.js";
import { NS, en, zh } from "../src/client/locales.js";
import { DEPLOYMENT_NS, deploymentEn, deploymentZh } from "../src/client/deployment-locales.js";
import { registerProfilesRpc } from "../src/profile-rpc.js";
import { ProfileStore } from "../src/profile-store.js";
import { DsmmProfileRuntime } from "../src/profile-runtime.js";
import { resolveConfig } from "../src/settings.js";
import type { DshAgent, DshContext } from "../src/dsh-types.js";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import type { SessionSnapshot, SessionEventWindow } from "@deepseek-ai/dsh-api-session-controller/client";
import type { StandardSourceBinding } from "@deepseek-ai/dsh-client-ui-slots";
import { SessionId } from "@deepseek-ai/dsh-session";
import { createSession } from "./session-fixture.ts";
import { createUserMessage, LlmAttemptId, ToolCallId } from "@deepseek-ai/dsh-llm";
import type { HostObservable } from "@deepseek-ai/dsh-client-ui-slots";
import type { RoleCallObservationState } from "../src/client/role-call-observations.ts";
import type { SessionProfileSnapshot, SessionProfileSelectRequest } from "../src/profile-types.js";
import { executeFixtureTool, nativeRoutingFixture } from "./native-routing-fixture.ts";

const require = createRequire(import.meta.url);
const sdk = createRequire(process.env.DSMM_TEST_DSH_ENTRY ?? new URL("../package.json", import.meta.url));
const connectionSdk = createRequire(require.resolve("@deepseek-ai/dsh-client-connection"));
const { CredentialProvider } = connectionSdk("@deepseek-ai/dsh-credentials") as { CredentialProvider: new (ctx: Context) => Service };
class MemoryCredentials extends CredentialProvider {
  private readonly records = new Map<string, unknown>();
  async modifyRecord(key: string, modify: (value: unknown) => Promise<unknown>) {
    const next = await modify(this.records.get(key)); if (next !== undefined) this.records.set(key, next); return this.records.get(key);
  }
}
type ClientPlugin = { inject: string[]; apply(ctx: Context): void | Promise<void> };
type StyleNode = { dataset: Record<string, string>; textContent: string; remove(): void };

// Startup-only DOM/render seams. Real SlotRegistry, LocaleRuntime, Connection,
// Gateway, Typert codecs and Cordis fibers run unchanged; this is not browser QA.
function startupDocument() {
  const styles = new Set<StyleNode>();
  return { styles, document: {
    createElement(tag: string): StyleNode {
      assert.equal(tag, "style");
      const node = { dataset: {}, textContent: "", remove() { styles.delete(node); } };
      return node;
    },
    head: { append(node: StyleNode) { styles.add(node); } },
  } };
}
function profileStyles(styles: Set<StyleNode>): number { return [...styles].filter(node => Object.hasOwn(node.dataset, "dsmmProfiles")).length; }
function surfaceStyle(styles: Set<StyleNode>, key: "dsmmProfiles" | "dsmmSettings" | "dsmmRoleToolStyles" | "dsmmSubagentRouting"): StyleNode {
  const owned = [...styles].filter(node => Object.hasOwn(node.dataset, key));
  assert.equal(owned.length, 1, `${key} owns exactly one live style`);
  return owned[0];
}
function surfaceStyles(styles: Set<StyleNode>) {
  const core = surfaceStyle(styles, "dsmmSettings"), profiles = surfaceStyle(styles, "dsmmProfiles"), roleTool = surfaceStyle(styles, "dsmmRoleToolStyles"), subagentRouting = surfaceStyle(styles, "dsmmSubagentRouting");
  const owners = [core, profiles, roleTool, subagentRouting];
  assert.equal(new Set(owners).size, owners.length, "surfaces have distinct style owners");
  assert.deepEqual(styles, new Set(owners), "no duplicate or unowned client styles");
  return { core, profiles, roleTool, subagentRouting };
}

async function nativeClient<T>(packageName: string, document: ReturnType<typeof startupDocument>["document"], sourceOverride?: string, wireRealm?: (parse: (text: string) => unknown) => void, externals?: Readonly<Record<string, unknown>>): Promise<T> {
  const loadBrowser = async () => {
    const manifestPath = require.resolve(`${packageName}/package.json`);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const entry = manifest.exports["./client"];
    return readFile(join(dirname(manifestPath), entry.browser ?? entry.default), "utf8");
  };
  const source = sourceOverride ?? await loadBrowser();
  let factory: ((require: (id: string) => unknown) => T) | undefined;
  const realm = createContext({ crypto: globalThis.crypto, AbortController, AbortSignal, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, queueMicrotask, console,
    structuredClone,
    ...(packageName === "@dsmm/dsmm" ? { document } : {}),
    window: { __ModuleLoader__: { load(row: { factory: typeof factory }) { factory = row.factory; } } },
  });
  runInContext(source, realm);
  wireRealm?.(runInContext('(text) => JSON.parse(text, (_key, value) => value !== null && typeof value === "object" && !Array.isArray(value) ? Object.assign(Object.create(null), value) : value)', realm));
  delete realm.window;
  assert.ok(factory, `${packageName} must register its actual lazy-CJS factory`);
  const notRendering = () => { throw new Error("Startup regression must not pretend to render a browser UI"); };
  return factory((id) => {
    if (id === "@deepseek-ai/cordis") return Cordis;
    if (id === "react-dom") return { flushSync: notRendering };
    if (id === "react-dom/client") return { createRoot: notRendering, hydrateRoot: notRendering };
    if (id === "@deepseek-ai/dsh-client-ui-primitives" || id === "@deepseek-ai/dsh-client-ui-primitives/client") return { Button: notRendering, Input: notRendering };
    if (id === "@deepseek-ai/dsh-client-store") return require(id);
    if (externals !== undefined && Object.hasOwn(externals, id)) return externals[id];
    assert.ok(["react", "react/jsx-runtime"].includes(id), `unexpected native runtime dependency ${id}`);
    return require(id);
  });
}

const SettingsShell: SlotComponent<ComposedProps<"root", string, "settings.section" | "conversation.input.left" | "conversation.header.leading", undefined, object>> = (props) => [
  props.renderSlot("settings.section", { close() {} }),
  props.renderSlot("conversation.input.left", {}),
  props.renderSlot("conversation.header.leading", {}),
];
const PluginsShell: SlotComponent<ComposedProps<"root", string, "plugins.bundle.config", undefined, object>> = props => props.renderSlot("plugins.bundle.config", { view: "page" }, { entryKey: "@dsmm/dsmm" });
const RoleToolsShell: SlotComponent<ComposedProps<"root", string, "tool.call.toolview", undefined, object>> = () => null;

let sourceBundle: Promise<string> | undefined;
function currentClientSource(): Promise<string> {
  return sourceBundle ??= build({ entryPoints: [fileURLToPath(new URL("../src/client/index.ts", import.meta.url))], bundle: true, write: false, platform: "browser", format: "cjs", target: "es2022",
    external: ["@deepseek-ai/cordis", "@deepseek-ai/dsh-api-gateway/client", "@deepseek-ai/dsh-client-ui-slots", "@deepseek-ai/dsh-client-ui-primitives", "@deepseek-ai/dsh-client-store", "react", "react/jsx-runtime", "react-dom", "react-dom/client"] })
    .then(result => `window.__ModuleLoader__.load({factory(require){const module={exports:{}};const exports=module.exports;${result.outputFiles[0].text}\nreturn module.exports;}});`);
}

type FixtureRpc = (endpoint: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<Awaited<ReturnType<ConnectionClient.ConnectionHandle["rpc"]["call"]>>> | undefined;
async function fixture(deferUi = false, fixtureRpc?: FixtureRpc, nativeHost?: Context, streamFailure?: (endpoint: string, error: unknown) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "dsmm-client-startup-"));
  const host = nativeHost ?? new Context();
  const client = new Context();
  const dom = startupDocument();
  try {
    if (nativeHost === undefined) {
      const { RemoteAccessService } = sdk("@deepseek-ai/dsh-api-remote-access");
      await host.plugin(RemoteAccessService).await();
      await host.plugin(MemoryCredentials).await(); await host.plugin(ConnectionHost).await();
      // Operator carrier seams; native Connection peer and Gateway still enforce writes.
      host.provide("webServer", { host: "127.0.0.1" });
      host.provide("settings", { writable: true });
      await Promise.all([host.plugin(TypertRegistry).await(), host.plugin(TypertGatewayService, {}).await()]);
      const store = new ProfileStore(join(root, "dsmm-profiles"));
      const runtime = new DsmmProfileRuntime(host as unknown as DshContext, resolveConfig(), store);
      await runtime.initialize();
      await host.plugin({ name: "native-profile-host", inject: ["typert"], apply(ctx: Context) { registerProfilesRpc(ctx, runtime); } }).await();
    }
    await client.plugin(TypertRegistry).await();
    const gateway = host.typertGateway;
    gateway.registerRemoteEvents(signal => {
      const queue: { event: string; args: unknown[] }[] = [];
      let wake: (() => void) | undefined;
      const stop = host.on("api-session/added", summary => { queue.push({ event: "api-session/added", args: JSON.parse(JSON.stringify([summary])) }); wake?.(); }, { global: true });
      signal.addEventListener("abort", () => { stop(); wake?.(); }, { once: true });
      return (async function* () {
        while (!signal.aborted) {
          const item = queue.shift();
          if (item !== undefined) yield item;
          else await new Promise<void>(resolve => { wake = resolve; });
        }
      })();
    }, { home: "isolated-startup-test" });
    const calls: string[] = [], requests: string[] = [];
    let parseClientJson: (text: string) => unknown = JSON.parse;
    let parseDsmmJson: (text: string) => unknown = JSON.parse;
    const connection = await nativeClient<typeof ConnectionClient>("@deepseek-ai/dsh-client-connection", dom.document);
    connection.installConnection(client, { interactions: "answer", transport: { ownsHost: true, rpc: {
      async call(channel, endpoint, payload, signal) {
        assert.equal(channel, "/api");
        requests.push(endpoint);
        if (endpoint.startsWith("dsmmProfiles/")) calls.push(endpoint);
        const [namespace, method] = endpoint.split("/");
        // Match the native JSON wire boundary between the isolated client realm
        // and Host codecs; VM-prototype request objects are not Host inputs.
        const args = (JSON.parse(JSON.stringify(payload)) as { args: Record<string, unknown> }).args;
        const response = fixtureRpc?.(endpoint, args, signal);
        const decode = endpoint.startsWith("dsmmConfig/") || endpoint.startsWith("dsmmPermissions/") ? parseDsmmJson : parseClientJson;
        const wire = <T,>(value: T): T => decode(JSON.stringify(value)) as T;
        if (response !== undefined) return response.then(wire);
        try { return wire({ ok: true, value: await gateway.invoke({ namespace, method, args, signal, peer: host.connection.browserPeer }) }); }
        catch (error) {
          const failure = remoteErrorOf(error);
          if (failure === undefined) throw error;
          return wire({ ok: false, error: { code: failure.code, message: failure.message, details: failure.details } });
        }
      },
      async *open(channel, endpoint, payload, signal, uplink) {
        assert.equal(channel, "/api");
        if (endpoint === "dsmmChildren/observe") requests.push(endpoint);
        try {
          for await (const frame of await gateway.wireStream.open(endpoint, JSON.parse(JSON.stringify(payload)), uplink ?? (async function* () {})(), host.connection.browserPeer, signal)) {
            // Decode arrays in the consuming Gateway realm; strict record values
            // use null prototypes shared by the Gateway and contribution codecs.
            yield parseClientJson(JSON.stringify(frame));
          }
        } catch (error) {
          await streamFailure?.(endpoint, error);
          const failure = remoteErrorOf(error);
          if (failure === undefined) throw error;
          throw new RemoteError(failure.code, failure.message, parseClientJson(JSON.stringify(failure.details)) as typeof failure.details);
        }
      },
    } } });
    const remoteModule = await nativeClient<ClientPlugin>("@deepseek-ai/dsh-api-gateway", dom.document, undefined, parse => { parseClientJson = parse; });
    const remoteFiber = client.plugin(remoteModule);
    await remoteFiber.await();
    const generation = (client.connection as unknown as ConnectionClient.ConnectionHandle).generation;
    for (let round = 0; round < 1000 && generation.getSnapshot() === undefined; round++) await setImmediate();
    assert.notEqual(generation.getSnapshot(), undefined, "startup fixture establishes the native Remote event generation");
    const slots = await nativeClient<typeof import("@deepseek-ai/dsh-client-ui-slots/client")>("@deepseek-ai/dsh-client-ui-slots", dom.document);
    const renderer = await nativeClient<typeof RendererClient>("@deepseek-ai/dsh-client-ui-renderer", dom.document, undefined, undefined, { "@deepseek-ai/dsh-client-ui-slots/client": slots });
    const locale = await nativeClient<typeof LocaleClient>("@deepseek-ai/dsh-client-locale", dom.document);
    const productionSource = await currentClientSource();
    const production = await nativeClient<ClientPlugin>("@dsmm/dsmm", dom.document, productionSource, parse => { parseDsmmJson = parse; }, { "@deepseek-ai/dsh-api-gateway/client": remoteModule });
    async function installUi() {
      client.provide("modules", {});
      await client.plugin(renderer).await();
      await client.plugin({ name: "native-standalone-locale", apply(ctx: Context) { ctx.provide("locale", new locale.LocaleRuntime(ctx)); } }).await();
    }
    if (!deferUi) await installUi();
    const entry = client.plugin(production);
    return { host, client, slots, production, entry, remoteFiber, calls, requests, styles: dom.styles, installUi,
      declareRoleTools: () => client.slots.register({ name: "root", children: { "tool.call.toolview": { kind: "keyed", scope: "session" } } }, RoleToolsShell),
      declareSettings: () => client.slots.register({ name: "root", children: {
        "settings.section": { kind: "list", scope: "root" },
        "conversation.input.left": { kind: "list", scope: "session" },
        "conversation.header.leading": { kind: "single", scope: "root" },
      } }, SettingsShell),
      declarePlugins: () => client.slots.register({ name: "root", priority: 1, children: { "plugins.bundle.config": { kind: "keyed", scope: "root" } } }, PluginsShell),
      async dispose() { await client.fiber.dispose(); if (nativeHost === undefined) await host.fiber.dispose(); await rm(root, { recursive: true, force: true }); },
    };
  } catch (error) {
    await client.fiber.dispose(); if (nativeHost === undefined) await host.fiber.dispose(); await rm(root, { recursive: true, force: true });
    throw error;
  }
}

function namespaceChild(f: Awaited<ReturnType<typeof fixture>>, namespace: "dsmmProfiles" | "dsmmConfig" = "dsmmProfiles") {
  const fibers = [...f.client.registry.values()].flatMap((runtime) => [...runtime.fibers]);
  const children = fibers.filter((fiber) => fiber.parent.fiber.uid === f.entry.uid
    && (Object.hasOwn(fiber.inject, `remote:${namespace}`) || Object.hasOwn(fiber.inject, `remote.${namespace}`)));
  assert.equal(children.length, 1, "the production entry must own exactly one native namespace injection");
  return children[0];
}

function coreFace(f: Awaited<ReturnType<typeof fixture>>): Pick<DeploymentPageProps, "core" | "remote" | "workspace"> {
  const entries = f.client.slots.entries("plugins.bundle.config").filter(entry => entry.options.key === "@dsmm/dsmm");
  assert.equal(entries.length, 1, "one native core registration per declaration lifetime");
  assert.ok(entries[0].inject);
  return entries[0].inject() as unknown as Pick<DeploymentPageProps, "core" | "remote" | "workspace">;
}

function deploymentSectionFace(f: Awaited<ReturnType<typeof fixture>>): Pick<DeploymentPageProps, "core" | "remote" | "workspace" | "view"> {
  const entries = f.client.slots.entries("settings.section").filter(entry => entry.options.id === "dsmm-deployment");
  assert.equal(entries.length, 1, "one native deployment settings section per declaration lifetime");
  assert.ok(entries[0].inject);
  return entries[0].inject() as unknown as Pick<DeploymentPageProps, "core" | "remote" | "workspace" | "view">;
}

function profilesFace(f: Awaited<ReturnType<typeof fixture>>): ProfilesInjected {
  const entries = f.client.slots.entries("settings.section").filter((entry) => entry.options.id === "dsmm-profiles");
  assert.equal(entries.length, 1, "one native settings registration per declaration lifetime");
  assert.ok(entries[0].inject);
  const face = entries[0].inject();
  assert.ok("hooks" in face && "refresh" in face && "save" in face && "apply" in face);
  return face as unknown as ProfilesInjected;
}

function roleCallsSource(f: Awaited<ReturnType<typeof fixture>>, sessionId: string): HostObservable<RoleCallObservationState> {
  const entry = f.client.slots.entries("tool.call.toolview").find(entry => entry.options.key === "dsmm_category");
  assert.ok(entry?.inject);
  const inject = entry.inject as unknown as (id: string) => { hooks: { roleCalls: HostObservable<RoleCallObservationState> } };
  return inject(sessionId).hooks.roleCalls;
}

async function settled(face: ProfilesInjected): Promise<void> {
  for (let round = 0; round < 1000 && face.hooks.profiles.getSnapshot().busy !== null; round++) await setImmediate();
  assert.equal(face.hooks.profiles.getSnapshot().busy, null, "native profile request must settle");
}

test("native Settings resolves profile labels from the active locale without replacing its section", async () => {
  const f = await fixture();
  try {
    f.declareSettings();
    await f.entry.await();
    await namespaceChild(f).await();
    await namespaceChild(f, "dsmmConfig").await();
    const rows = f.client.slots.entries("settings.section");
    const profiles = rows.filter(row => row.options.id === "dsmm-profiles");
    assert.equal(profiles.length, 1);
    const section = profiles[0];
    assert.equal(section.options.id, "dsmm-profiles");
    assert.equal(section.options.order, 30);
    assert.equal(section.locale, "settings.dsmm-profiles");
    const deploymentSections = rows.filter(row => row.options.id === "dsmm-deployment");
    assert.equal(deploymentSections.length, 1);
    const deploymentSection = deploymentSections[0];
    assert.equal(deploymentSection.options.order, 29);
    assert.equal(deploymentSection.locale, DEPLOYMENT_NS);
    assert.equal(f.slots.resolveSlotLabel(section.options.label), en.title);
    assert.equal(f.slots.resolveSlotLabel(deploymentSection.options.label), deploymentEn.settingsSection);
    const enLabels = rows.map(row => f.slots.resolveSlotLabel(row.options.label));
    assert.equal(new Set(enLabels).size, enLabels.length, "settings.section labels must stay unique");
    f.client.locale.setLocale("zh");
    assert.equal(f.slots.resolveSlotLabel(section.options.label), zh.title);
    assert.equal(f.slots.resolveSlotLabel(deploymentSection.options.label), deploymentZh.settingsSection);
    const zhLabels = rows.map(row => f.slots.resolveSlotLabel(row.options.label));
    assert.equal(new Set(zhLabels).size, zhLabels.length, "zh settings.section labels must stay unique");
    assert.deepEqual(f.client.slots.entries("settings.section"), rows, "changing display locale must preserve the native section registrations");
    f.client.locale.setLocale("en");
    assert.equal(f.slots.resolveSlotLabel(section.options.label), en.title);
    assert.equal(f.slots.resolveSlotLabel(deploymentSection.options.label), deploymentEn.settingsSection);
    assert.equal(section.options.id, "dsmm-profiles");
    await settled(profilesFace(f));
  } finally { await f.dispose(); }
});

test("production client activates after mounting the independently injected native profile namespace", async () => {
  const f = await fixture();
  try {
    const collapseSettings = f.declareSettings();
    f.declarePlugins();
    await f.entry.await();
    assert.equal(f.entry.state, 2);
    const child = namespaceChild(f);
    await child.await();
    assert.equal(child.state, 2);
    assert.equal(profileStyles(f.styles), 1);
    surfaceStyles(f.styles);
    assert.equal(f.client.locale.bind(NS)("title"), en.title, "parent locale injection remains available in the native child");
    const face = profilesFace(f);
    await settled(face);
    assert.equal(face.hooks.profiles.getSnapshot().snapshot?.selectionRevision, "absent");
    assert.equal(face.hooks.profiles.getSnapshot().issue, null);
    assert.deepEqual(f.calls, ["dsmmProfiles/describe"]);
    await face.create();
    face.editId("native-startup");
    await face.save();
    assert.equal(face.hooks.profiles.getSnapshot().issue, null);
    assert.equal(face.hooks.profiles.getSnapshot().notice?.key, "saved");
    assert.equal(face.hooks.profiles.getSnapshot().snapshot?.selectedId, null, "saving is not applying");
    await face.apply();
    assert.equal(face.hooks.profiles.getSnapshot().snapshot?.selectedId, "native-startup");
    await collapseSettings();
    assert.equal(f.client.slots.entries("settings.section").length, 0);
    const collapseReplacement = f.declareSettings();
    assert.equal(profilesFace(f).hooks.profiles, face.hooks.profiles, "slot re-arrival does not duplicate the controller");
    await f.entry.dispose();
    assert.equal(f.styles.size, 0);
    assert.equal(f.client.locale.bind(NS)("title"), "title");
    assert.equal(f.client.slots.entries("settings.section").length, 0);
    assert.equal(f.client.get("remote.dsmmProfiles"), undefined, "the mounted contribution belongs to the production entry");
    assert.equal(f.client.slots.entries("plugins.bundle.config").length, 0);
    assert.equal(f.client.slots.entries("conversation.input.left").length, 0);
    assert.equal(f.client.slots.entries("conversation.header.leading").length, 0);
    const calls = f.calls.length;
    const snapshot = face.hooks.profiles.getSnapshot();
    await face.refresh(); await face.save(); await face.apply(); await face.reset();
    assert.equal(f.calls.length, calls, "retained actions cannot send requests after their owner disposes");
    assert.equal(face.hooks.profiles.getSnapshot(), snapshot);
    await collapseReplacement();
  } finally { await f.dispose(); }
});

test("session controls register in conversation.input.left with header leading fallback and ref-counted deduplication", async () => {
  const f = await fixture();
  try {
    f.declareSettings(); await f.entry.await(); await namespaceChild(f).await();
    const inputEntries = f.client.slots.entries("conversation.input.left");
    assert.equal(inputEntries.length, 1);
    assert.equal(f.client.slots.spec("conversation.input.left")?.scope, "session");
    assert.equal(inputEntries[0].options.id, "dsmm-session-controls");
    assert.equal(inputEntries[0].options.order, 20);
    const inputInject = inputEntries[0].inject?.() as unknown as {
      placement: string;
      hooks: { inputToolbarMounted: { getSnapshot(): boolean; subscribe(fn: () => void): () => void } };
      acquireInputToolbarMount?: () => () => void;
      observeRoleCalls?: (sessionId: string) => unknown;
    };
    assert.equal(inputInject.placement, "input");
    assert.equal(typeof inputInject.acquireInputToolbarMount, "function");
    assert.equal(typeof inputInject.observeRoleCalls, "function");

    const leading = f.client.slots.entries("conversation.header.leading"); assert.equal(leading.length, 1);
    assert.equal(f.client.slots.spec("conversation.header.leading")?.scope, "root");
    assert.equal(leading[0].options.priority, Number.MAX_SAFE_INTEGER, "native lowest-numeric winner gives this entry the lowest precedence");
    assert.deepEqual(f.client.slots.entriesOfSlot("conversation.header.leading"), leading);
    assert.equal(f.client.slots.entries("conversation.session.header.utilities").length, 0, "there is only one profile control, not an active-only duplicate");
    const headerInject = leading[0].inject?.() as unknown as {
      placement: string;
      hooks: { inputToolbarMounted: { getSnapshot(): boolean; subscribe(fn: () => void): () => void } };
      acquireInputToolbarMount?: () => () => void;
    };
    assert.equal(headerInject.placement, "header");
    assert.equal(headerInject.acquireInputToolbarMount, undefined);
    assert.equal(headerInject.hooks.inputToolbarMounted, inputInject.hooks.inputToolbarMounted);

    // Reference-counted mount deduplication is idempotent per release handle (StrictMode-safe).
    const observed: boolean[] = [];
    const stopObserve = headerInject.hooks.inputToolbarMounted.subscribe(() => observed.push(headerInject.hooks.inputToolbarMounted.getSnapshot()));
    assert.equal(headerInject.hooks.inputToolbarMounted.getSnapshot(), false);
    const release1 = inputInject.acquireInputToolbarMount!();
    const release2 = inputInject.acquireInputToolbarMount!();
    assert.equal(headerInject.hooks.inputToolbarMounted.getSnapshot(), true);
    release1();
    release1();
    assert.equal(headerInject.hooks.inputToolbarMounted.getSnapshot(), true);
    release2();
    assert.equal(headerInject.hooks.inputToolbarMounted.getSnapshot(), false);
    assert.deepEqual(observed, [true, false]);
    stopObserve();

    const ForeignNavigation = () => null;
    const withdrawForeign = f.client.slots.register({ name: "conversation.header.leading", priority: 0 }, ForeignNavigation);
    assert.equal(f.client.slots.entriesOfSlot("conversation.header.leading")[0].component, ForeignNavigation, "foreign native navigation remains the active owner");
    withdrawForeign(); assert.equal(f.client.slots.entriesOfSlot("conversation.header.leading")[0], leading[0]);
  } finally { await f.dispose(); }
});

test("production client waits for genuine native UI providers before mounting its namespace", async () => {
  const f = await fixture(true);
  try {
    await f.entry.await();
    assert.equal(f.entry.state, 0);
    assert.equal(f.client.get("remote.dsmmProfiles"), undefined);
    assert.equal(f.styles.size, 0);
    assert.deepEqual(f.calls, []);
    await f.installUi();
    await f.entry.await();
    await namespaceChild(f).await();
    assert.equal(f.entry.state, 2);
    assert.equal(f.client.slots.entries("settings.section").length, 0);
    f.declareSettings();
    await settled(profilesFace(f));
    assert.equal(profileStyles(f.styles), 1);
    surfaceStyles(f.styles);
  } finally { await f.dispose(); }
});

test("native namespace withdrawal disposes its UI and remote re-arrival installs one fresh controller", async () => {
  const f = await fixture();
  try {
    f.declareSettings();
    f.declarePlugins();
    await f.entry.await();
    const child = namespaceChild(f);
    await child.await();
    const old = profilesFace(f);
    await settled(old);
    const styles = surfaceStyles(f.styles), core = coreFace(f);
    const coreChild = namespaceChild(f, "dsmmConfig");
    await coreChild.await();
    let notifications = 0;
    old.hooks.profiles.subscribe(() => notifications++);
    const namespace = [...f.client.registry.values()].flatMap((runtime) => [...runtime.fibers])
      .find((fiber) => fiber.runtime?.name === "remote:dsmmProfiles" || fiber.runtime?.name === "remote.dsmmProfiles");
    assert.ok(namespace);
    await namespace.dispose();
    await child.await();
    assert.equal(child.state, 0, "only the namespace-dependent child stops when that service withdraws");
    assert.equal(f.entry.state, 2);
    assert.equal(f.client.get("remote.dsmmProfiles"), undefined);
    assert.equal(profileStyles(f.styles), 0);
    assert.deepEqual(f.styles, new Set([styles.core, styles.roleTool, styles.subagentRouting]), "named withdrawal preserves the core, subagent routing, and parent RoleTool style owners");
    assert.equal(coreChild.state, 2);
    assert.equal(coreFace(f).core, core.core);
    assert.equal(f.client.locale.bind(DEPLOYMENT_NS)("title"), deploymentEn.title);
    assert.equal(f.client.locale.bind(NS)("title"), "title");
    assert.equal(f.client.slots.entries("settings.section").some(row => row.options.id === "dsmm-profiles"), false);
    assert.equal(f.client.slots.entries("conversation.input.left").length, 0);
    assert.equal(f.client.slots.entries("conversation.header.leading").length, 0);
    const coreItems = f.client.slots.entries("plugins.bundle.config");
    assert.equal(coreItems.length, 1, "sessionless Plugins core survives named namespace withdrawal");
    assert.equal(coreItems[0].options.key, "@dsmm/dsmm");
    const survivingSection = deploymentSectionFace(f);
    assert.equal(survivingSection.core, core.core, "settings.section deployment entry survives named namespace withdrawal");
    assert.equal(survivingSection.workspace, core.workspace);
    assert.equal(f.client.get("uiSession"), undefined);
    assert.equal(f.client.get("sessions"), undefined);
    const calls = f.calls.length;
    const snapshot = old.hooks.profiles.getSnapshot();
    await old.refresh(); await old.save(); await old.apply(); await old.reset();
    assert.equal(f.calls.length, calls);
    assert.equal(old.hooks.profiles.getSnapshot(), snapshot);
    assert.equal(notifications, 0);
    // Recreate the genuine Gateway provider, not a fabricated namespace value.
    await f.remoteFiber.restart();
    await f.entry.await();
    const replacement = namespaceChild(f);
    await replacement.await();
    assert.equal(replacement.state, 2);
    const current = profilesFace(f);
    assert.notEqual(current.hooks.profiles, old.hooks.profiles);
    await settled(current);
    assert.equal(current.hooks.profiles.getSnapshot().issue, null);
    const replacementStyles = surfaceStyles(f.styles);
    assert.notEqual(replacementStyles.profiles, styles.profiles);
    coreFace(f);
    assert.equal(f.client.slots.entries("conversation.input.left").length, 1);
    assert.equal(f.client.slots.entries("conversation.header.leading").length, 1);
    assert.equal(f.client.locale.bind(NS)("title"), en.title);
    assert.deepEqual(f.calls, ["dsmmProfiles/describe", "dsmmProfiles/describe"]);
    const returnedCalls = f.calls.length;
    await old.refresh(); await old.save(); await old.apply(); await old.reset();
    assert.equal(f.calls.length, returnedCalls, "remote return cannot revive a disposed profile controller");
    assert.equal(old.hooks.profiles.getSnapshot(), snapshot);
    assert.equal(notifications, 0);
  } finally { await f.dispose(); }
});

test("dsmmConfig withdrawal isolates its native surface and remote return does not duplicate controllers", async () => {
  const f = await fixture();
  try {
    f.declareSettings(); f.declarePlugins();
    await f.entry.await();
    const fibers = { core: namespaceChild(f, "dsmmConfig"), profiles: namespaceChild(f) };
    await Promise.all(Object.values(fibers).map(fiber => fiber.await()));
    const styles = surfaceStyles(f.styles), core = coreFace(f), profiles = profilesFace(f);
    await settled(profiles);
    const provider = [...f.client.registry.values()].flatMap(runtime => [...runtime.fibers])
      .find(fiber => fiber.runtime?.name === "remote:dsmmConfig" || fiber.runtime?.name === "remote.dsmmConfig");
    assert.ok(provider);
    await provider.dispose();
    await Promise.all(Object.values(fibers).map(fiber => fiber.await()));
    assert.equal(f.entry.state, 2);
    assert.equal(f.client.get("remote.dsmmConfig"), undefined);
    assert.equal(fibers.profiles.state, 2);
    assert.equal(profilesFace(f).hooks.profiles, profiles.hooks.profiles);
    assert.equal(f.client.slots.entries("conversation.input.left").length, 1);
    assert.equal(f.client.slots.entries("conversation.header.leading").length, 1);
    assert.equal(f.client.locale.bind(NS)("title"), en.title);
    const requests = f.requests.length;
    assert.equal(fibers.core.state, 0);
    assert.equal(f.client.slots.entries("settings.section").some(row => row.options.id === "dsmm-deployment"), false);
    assert.equal(f.client.slots.entries("settings.section").some(row => row.options.id === "dsmm-profiles"), true);
    assert.deepEqual(f.styles, new Set([styles.profiles, styles.roleTool, styles.subagentRouting]), "core withdrawal preserves the profiles, subagent routing, and parent RoleTool style owners");
    assert.equal(f.client.locale.bind(DEPLOYMENT_NS)("title"), "title");
    const snapshot = core.core.getSnapshot();
    await core.core.refresh();
    assert.equal(core.core.getSnapshot(), snapshot, "retained core actions are inert after withdrawal");
    assert.equal(f.requests.length, requests, "withdrawn controllers cannot send native requests");
    await f.remoteFiber.restart(); await f.entry.await();
    await Promise.all([namespaceChild(f).await(), namespaceChild(f, "dsmmConfig").await()]);
    const replacementStyles = surfaceStyles(f.styles), currentCore = coreFace(f);
    const currentSection = deploymentSectionFace(f);
    await settled(profilesFace(f));
    assert.notEqual(currentCore.core, core.core);
    assert.equal(currentSection.core, currentCore.core);
    assert.equal(currentSection.workspace, currentCore.workspace);
    assert.notEqual(replacementStyles.core, styles.core);
    assert.equal(f.client.slots.entries("conversation.input.left").length, 1);
    assert.equal(f.client.slots.entries("conversation.header.leading").length, 1);
    assert.equal(f.client.locale.bind(DEPLOYMENT_NS)("title"), deploymentEn.title);
    const returnedRequests = f.requests.length, coreSnapshot = core.core.getSnapshot();
    await core.core.refresh();
    assert.equal(f.requests.length, returnedRequests, "remote return cannot revive disposed controllers");
    assert.equal(core.core.getSnapshot(), coreSnapshot);
  } finally { await f.dispose(); }
});

test("unloading the client cancels a namespace-owned pending settings declaration wait", async () => {
  const f = await fixture();
  try {
    await f.entry.await();
    await namespaceChild(f).await();
    assert.equal(profileStyles(f.styles), 1);
    await f.entry.dispose();
    assert.equal(f.styles.size, 0);
    f.declareSettings();
    assert.equal(f.client.slots.entries("settings.section").length, 0);
    assert.equal(f.client.locale.bind(NS)("title"), "title");
  } finally { await f.dispose(); }
});

test("native child identity suppresses both root-only reads while fork lineage alone does not", async () => {
  const id = SessionId("native-current"), parentId = SessionId("native-parent");
  const subagent = { address: { parentSessionId: parentId, childSessionId: id, mode: "continuable" as const } };
  const session = createSnapshotStore<SessionSnapshot>({ sessionId: id, running: false, pendingSubmissions: [], subagent, removed: false,
    openState: "open", openError: null, hasMore: false, loadingOlder: false, historyWasPartial: false, historyLoadStatus: "idle", promptError: null, blank: false, lastAgentError: null, promptAttempted: true, awaitingFirstTurn: false });
  const current = createSnapshotStore<StandardSourceBinding>({ key: id, hooks: {}, keyedHooks: {}, props: {} });
  const binding = { sessionId: id, session };
  const catalog = (origin: string) => ({ ids: [id], byId: { [id]: { origin, parentId } } });
  const list = createSnapshotStore(catalog("fork"));
  const f = await fixture();
  try {
    f.client.provide("sessions", { binding: () => binding, list } as unknown as Context["sessions"]);
    f.client.provide("uiSession", { adapter: { current } } as unknown as Context["uiSession"]);
    f.declareSettings(); await f.entry.await(); await namespaceChild(f).await();
    const face = profilesFace(f), state = face.hooks.profiles.getSnapshot;
    const reads = () => f.requests.filter(endpoint => endpoint.endsWith("/describeSession")).sort();
    const pair = ["dsmmProfiles/describeSession", "dsmmSubagentRouting/describeSession"];
    await face.refreshSession(); await setImmediate();
    assert.equal(state().currentSessionId, id); assert.equal(state().childSession, true);
    assert.deepEqual(reads(), []);
    session.set({ ...session.getSnapshot(), subagent: null });
    await setImmediate(); assert.deepEqual(reads(), pair);
    list.set(catalog("subagent"));
    assert.equal(state().childSession, true); assert.equal(state().sessionIssue, null);
    session.set({ ...session.getSnapshot(), running: true });
    await face.refresh(); assert.deepEqual(reads(), pair);
    list.set(catalog("fork")); await setImmediate();
    assert.deepEqual(reads(), [...pair, ...pair].sort()); assert.equal(state().childSession, false);
  } finally { await f.dispose(); }
});

test("current native Session running transition rereads stale busy capability before allowing Profile CAS", async () => {
  const id = SessionId("started-native-root"), writes: SessionProfileSelectRequest[] = [];
  const selection = { selectedId: null, appliedRevision: null, selectionRevision: "absent" } as const;
  const busy: SessionProfileSnapshot = { sessionId: id, admissionEpoch: "live-epoch", selection, admittedSelection: selection, globalDefault: selection,
    scope: "global-default", switchAllowed: false, canApplyOverlay: false, applyOverlayUnavailableReason: "new-session-required", canToggleMode: false, toggleModeUnavailableReason: "busy", canSelectModel: false };
  let actual = busy, reads = 0;
  const f = await fixture(false, (endpoint, args) => {
    if (endpoint === "dsmmProfiles/describeSession") { reads++; return Promise.resolve({ ok: true, value: actual }); }
    if (endpoint === "dsmmProfiles/selectSession") { writes.push(args.request as SessionProfileSelectRequest); return Promise.resolve({ ok: true, value: actual }); }
  });
  const session = createSnapshotStore<SessionSnapshot>({ sessionId: id, running: true, pendingSubmissions: [], subagent: null, removed: false,
    openState: "open", openError: null, hasMore: false, loadingOlder: false, historyWasPartial: false, historyLoadStatus: "idle", promptError: null, blank: false, lastAgentError: null, promptAttempted: true, awaitingFirstTurn: false });
  const current = createSnapshotStore<StandardSourceBinding>({ key: id, hooks: {}, keyedHooks: {}, props: {} });
  const eventSource = createSnapshotStore<SessionEventWindow>({ entries: [], revision: 0, hasMore: false, change: { kind: "replace", entries: [] } });
  const binding = { sessionId: id, session, eventSource };
  try {
    f.client.provide("sessions", { binding: (key: string) => key === id ? binding : undefined,
      list: createSnapshotStore({ ids: [id], byId: { [id]: {} } }) } as unknown as Context["sessions"]);
    f.client.provide("uiSession", { adapter: { current } } as unknown as Context["uiSession"]);
    f.declareSettings(); await f.entry.await(); await namespaceChild(f).await();
    const face = profilesFace(f);
    for (let round = 0; round < 1000 && (reads === 0 || face.hooks.profiles.getSnapshot().sessionBusy !== null); round++) await setImmediate();
    assert.equal(reads, 1); assert.equal(face.hooks.profiles.getSnapshot().session?.canApplyOverlay, false);
    eventSource.set({ ...eventSource.getSnapshot(), revision: 1, change: { kind: "settle-assistant", attemptId: LlmAttemptId("settled-attempt") } });
    const row = { type: "event" as const, event: createSession(id).append("turn/end", { turn: 1, reason: { kind: "completed" } }) };
    eventSource.set({ ...eventSource.getSnapshot(), entries: [row], revision: 2, change: { kind: "append", entries: [row] } });
    current.set({ ...current.getSnapshot() });
    await setImmediate();
    assert.equal(reads, 1); assert.equal(session.getSnapshot().running, true);
    actual = { ...busy, switchAllowed: true, canApplyOverlay: true, applyOverlayUnavailableReason: undefined, canToggleMode: true, toggleModeUnavailableReason: undefined };
    session.set({ ...session.getSnapshot(), running: false });
    current.set({ ...current.getSnapshot() });
    for (let round = 0; round < 1000 && face.hooks.profiles.getSnapshot().sessionBusy !== null; round++) await setImmediate();
    assert.equal(reads, 2, "the exact Session observable must refresh capabilities after its driver stops");
    assert.equal(face.hooks.profiles.getSnapshot().session?.canApplyOverlay, true);
    await face.resetSession();
    assert.deepEqual(writes, [{ sessionId: id, id: null, expectedSelectionRevision: "absent", expectedAdmissionEpoch: "live-epoch" }]);
  } finally { await f.dispose(); }
});

test("a new Orchestrator session recovers from a first-turn mode refusal without switching sessions", { timeout: 20000 }, async t => {
  const native = await nativeRoutingFixture({}, { headless: true, controller: true, nativePresets: true, nativePermissionSettings: true });
  native.ctx.provide("webServer", { host: "127.0.0.1" });
  const f = await fixture(false, undefined, native.ctx);
  const { promise: started, resolve: entered } = Promise.withResolvers<void>();
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  t.signal.addEventListener("abort", () => release(), { once: true });
  try {
    const root = await native.create({ agentPreset: "dsmm-orchestrator" });
    const id = root.id;
    const session = createSnapshotStore<SessionSnapshot>({ sessionId: id, running: false, pendingSubmissions: [], subagent: null, removed: false,
      openState: "open", openError: null, hasMore: false, loadingOlder: false, historyWasPartial: false, historyLoadStatus: "idle", promptError: null, blank: true, lastAgentError: null, promptAttempted: false, awaitingFirstTurn: false });
    const current = createSnapshotStore<StandardSourceBinding>({ key: id, hooks: {}, keyedHooks: {}, props: {} });
    const binding = { sessionId: id, session };
    f.client.provide("sessions", { binding: () => binding, list: createSnapshotStore({ ids: [id], byId: { [id]: {} } }) } as unknown as Context["sessions"]);
    f.client.provide("uiSession", { adapter: { current } } as unknown as Context["uiSession"]);
    f.declareSettings(); await f.entry.await(); await namespaceChild(f).await();
    const face = profilesFace(f), state = face.hooks.profiles.getSnapshot;
    const waitForRead = async () => {
      for (let i = 0; i < 1000 && state().sessionBusy !== null; i++) await setImmediate();
      assert.equal(state().sessionBusy, null);
    };
    await settled(face); await waitForRead();
    assert.equal(state().session?.deepwork?.active, true);
    assert.equal(state().sessionIssue, null);
    native.adapter.beforeStream = async () => { entered(); await held; };
    root.followup(createUserMessage({ content: [{ type: "text", text: "First turn" }], source: { kind: "user" } }));
    await started;
    // The Host is running before the client receives the running projection.
    await face.setDeepwork(false); await waitForRead();
    session.set({ ...session.getSnapshot(), running: true, blank: false }); await waitForRead();
    assert.equal(state().sessionIssue?.code, "busy");
    assert.equal(state().session?.toggleModeUnavailableReason, "busy");
    release(); await root.whenIdle();
    session.set({ ...session.getSnapshot(), running: false }); await waitForRead();
    assert.equal(state().sessionIssue, null);
    assert.equal(state().session?.canToggleMode, true);
    assert.equal(state().session?.deepwork?.active, true);
    assert.equal(f.calls.filter(call => call === "dsmmProfiles/selectMode").length, 1);
  } finally { release(); await f.dispose(); await native.dispose(); }
});

test("production role-call source recovers through real added events independently of current session and Profiles", { timeout: 20000 }, async t => {
  for (const timing of ["after-error", "before-error"] as const) await t.test(timing, async child => {
    const native = await nativeRoutingFixture({ defaultActive: true, subagents: { enableRunInBackground: true } }, { headless: true, controller: true, nativePresets: true, nativePermissionSettings: true });
    native.ctx.provide("webServer", { host: "127.0.0.1" });
    let admit!: () => void, releaseError!: () => void, captured!: () => void, releaseChild!: () => void;
    const admission = new Promise<void>(resolve => { admit = resolve; });
    const errorDelivery = new Promise<void>(resolve => { releaseError = resolve; });
    const errorCaptured = new Promise<void>(resolve => { captured = resolve; });
    const childHeld = new Promise<void>(resolve => { releaseChild = resolve; });
    const runtime = native.ctx.get("dsmmProfileRuntime") as unknown as DsmmProfileRuntime;
    if (timing === "after-error") {
      const prepare = runtime.prepareRoot.bind(runtime);
      child.mock.method(runtime, "prepareRoot", async (...args: Parameters<DsmmProfileRuntime["prepareRoot"]>) => { await admission; return prepare(...args); });
    }
    let first = true;
    const f = await fixture(false, undefined, native.ctx, async (endpoint, error) => {
      if (timing !== "before-error" || endpoint !== "dsmmChildren/observe" || !first) return;
      first = false;
      const failure = remoteErrorOf(error); assert.equal(failure?.code, "dsmm-children/refused");
      assert.equal((failure?.details as { code: string }).code, "not-found");
      captured(); await errorDelivery;
    });
    const id = SessionId("role-observation-before-native-agent"), summaries: { available: boolean; admitted: boolean }[] = [];
    let creating: ReturnType<typeof native.create> | undefined, stop: (() => void) | undefined, replayAdded: (() => void) | undefined;
    const opens = () => f.requests.filter(endpoint => endpoint === "dsmmChildren/observe").length;
    try {
      f.declareRoleTools(); await f.entry.await();
      const source = roleCallsSource(f, id); stop = source.subscribe(() => {});
      assert.equal(f.client.get("uiSession"), undefined);
      assert.equal(f.calls.filter(endpoint => endpoint.endsWith("/describeSession")).length, 0);
      if (timing === "before-error") await errorCaptured;
      else {
        for (let i = 0; i < 1000 && source.getSnapshot().issue?.code !== "not-found"; i++) await setImmediate();
        assert.equal(source.getSnapshot().issue?.code, "not-found");
      }
      assert.equal(opens(), 1);
      f.client.remote.$on("api-session/added", summary => {
        const agent = native.agents.get(id);
        if (summary.sessionId === id) {
          summaries.push({ available: summary.agentAvailable, admitted: agent !== undefined && runtime.hasAdmission(agent as unknown as DshAgent) });
          replayAdded = () => native.ctx.emit("api-session/added", summary);
        }
      });
      creating = native.create({ agentPreset: "dsmm-orchestrator" }, undefined, { sessionId: id });
      if (timing === "after-error") {
        for (let i = 0; i < 1000 && summaries.length === 0; i++) await setImmediate();
        assert.equal(summaries[0]?.available, false);
        assert.equal(opens(), 1, "a session without a published Agent must not reopen observation");
      }
      admit(); const root = await creating;
      for (let i = 0; i < 1000 && summaries.length < 2; i++) await setImmediate();
      assert.deepEqual(summaries.map(summary => summary.available), [false, true]);
      assert.equal(summaries[1].admitted, true);
      if (timing === "after-error") assert.equal(summaries[0].admitted, false);
      releaseError();
      for (let i = 0; i < 1000 && source.getSnapshot().status !== "live"; i++) await setImmediate();
      assert.equal(source.getSnapshot().status, "live"); assert.equal(source.getSnapshot().issue, undefined);
      assert.equal(opens(), 2);
      native.adapter.beforeStream = () => childHeld;
      const result = await executeFixtureTool(root.ctx.tools, { agent: root, name: "dsmm_category", callId: ToolCallId("startup-recovered-call"),
        arguments: { category: "dsmm-coding", description: "startup observation", prompt: "Return fixture answer", run_in_background: true }, signal: new AbortController().signal });
      assert.equal(result.isError, false, JSON.stringify(result));
      await new Promise<void>(resolve => {
        if (source.getSnapshot().calls.get("startup-recovered-call")?.actualRoute.status === "known") { resolve(); return; }
        const timer = setTimeout(() => { unsub(); resolve(); }, 2000);
        const unsub = source.subscribe(() => {
          if (source.getSnapshot().calls.get("startup-recovered-call")?.actualRoute.status === "known") { clearTimeout(timer); unsub(); resolve(); }
        });
      });
      const observed = source.getSnapshot().calls.get("startup-recovered-call");
      assert.equal(observed?.actualRoute.status, "known");
      assert.equal(observed?.childId, (result.meta as { childId: string }).childId);
      const generation = (f.client.connection as unknown as ConnectionClient.ConnectionHandle).generation.getSnapshot();
      let cleared = false;
      const stopState = source.subscribe(() => { if (source.getSnapshot().status === "unavailable" && source.getSnapshot().calls.size === 0) cleared = true; });
      (f.client.connection as unknown as ConnectionClient.ConnectionHandle).reconnect();
      for (let i = 0; i < 1000 && ((f.client.connection as unknown as ConnectionClient.ConnectionHandle).generation.getSnapshot() === generation || source.getSnapshot().status !== "live"); i++) await setImmediate();
      assert.equal(cleared, true, "generation withdrawal clears the old cache");
      assert.notEqual((f.client.connection as unknown as ConnectionClient.ConnectionHandle).generation.getSnapshot(), generation);
      assert.equal(source.getSnapshot().status, "live");
      await new Promise<void>(resolve => {
        if (source.getSnapshot().calls.get("startup-recovered-call")?.actualRoute.status === "known") { resolve(); return; }
        const timer = setTimeout(() => { unsub(); resolve(); }, 2000);
        const unsub = source.subscribe(() => {
          if (source.getSnapshot().calls.get("startup-recovered-call")?.actualRoute.status === "known") { clearTimeout(timer); unsub(); resolve(); }
        });
      });
      assert.equal(source.getSnapshot().calls.get("startup-recovered-call")?.childId, observed?.childId);
      stopState();
      await f.entry.dispose();
      const finalOpens = opens(), finalState = source.getSnapshot(), delivered = summaries.length;
      assert.ok(replayAdded); replayAdded();
      for (let i = 0; i < 1000 && summaries.length === delivered; i++) await setImmediate();
      assert.equal(summaries.length, delivered + 1, "the Remote channel actually delivers the late hint");
      assert.equal(opens(), finalOpens); assert.equal(source.getSnapshot(), finalState);
    } finally { admit(); releaseError(); releaseChild(); stop?.(); await creating?.catch(() => {}); await f.dispose(); await native.dispose(); }
  });
});

test("historical open idle binding recovers after native Agent admission through the Remote added channel", async t => {
 for (const timing of ["after-error", "before-error"] as const) await t.test(timing, async child => {
  const native = await nativeRoutingFixture({}, { headless: true, controller: true, nativePermissionSettings: true });
  native.ctx.provide("webServer", { host: "127.0.0.1" });
   let admit!: () => void;
   const admission = new Promise<void>(resolve => { admit = resolve; });
   if (timing === "after-error") {
     const runtime = native.ctx.get("dsmmProfileRuntime") as unknown as DsmmProfileRuntime;
     const prepare = runtime.prepareRoot.bind(runtime);
     child.mock.method(runtime, "prepareRoot", async (...args: Parameters<DsmmProfileRuntime["prepareRoot"]>) => { await admission; return prepare(...args); });
   }
  let releaseError!: () => void, captured!: () => void, first = true;
  const errorDelivery = new Promise<void>(resolve => { releaseError = resolve; });
  const errorCaptured = new Promise<void>(resolve => { captured = resolve; });
  const f = await fixture(false, (endpoint, args) => {
    if (timing !== "before-error" || endpoint !== "dsmmProfiles/describeSession" || !first) return;
    first = false;
    return (async () => {
      try { await native.ctx.typertGateway.invoke({ namespace: "dsmmProfiles", method: "describeSession", args, peer: native.ctx.connection.browserPeer }); }
      catch (error) {
        const failure = remoteErrorOf(error); assert.ok(failure);
        captured(); await errorDelivery;
        return { ok: false as const, error: { code: failure.code, message: failure.message, details: failure.details } };
      }
      throw new Error("The historical Agent must not be ready at the first read");
    })();
   }, native.ctx);
  const id = SessionId("history-before-native-agent");
  const session = createSnapshotStore<SessionSnapshot>({ sessionId: id, running: false, pendingSubmissions: [], subagent: null, removed: false,
    openState: "open", openError: null, hasMore: false, loadingOlder: false, historyWasPartial: false, historyLoadStatus: "idle", promptError: null, blank: false, lastAgentError: null, promptAttempted: false, awaitingFirstTurn: false });
  const current = createSnapshotStore<StandardSourceBinding>({ key: id, hooks: {}, keyedHooks: {}, props: {} });
   const binding = { sessionId: id, session };
   let creating: ReturnType<typeof native.create> | undefined;
   let statuses = 0;
   const summaries: { available: boolean; admitted: boolean }[] = [];
   native.ctx.on("api-session/status", () => { statuses++; }, { global: true });
  try {
    f.client.provide("sessions", { binding: (key: string) => key === id ? binding : undefined,
      list: createSnapshotStore({ ids: [id], byId: { [id]: {} } }) } as unknown as Context["sessions"]);
    f.client.provide("uiSession", { adapter: { current } } as unknown as Context["uiSession"]);
    f.declareSettings(); await f.entry.await(); await namespaceChild(f).await();
    const face = profilesFace(f);
    if (timing === "before-error") await errorCaptured;
    else {
      for (let i = 0; i < 1000 && (f.calls.filter(call => call.endsWith("/describeSession")).length === 0 || face.hooks.profiles.getSnapshot().sessionBusy !== null); i++) await setImmediate();
      assert.equal(face.hooks.profiles.getSnapshot().sessionIssue?.kind, "domain");
      assert.equal(face.hooks.profiles.getSnapshot().sessionIssue?.field, "sessionId");
    }
    const waiting = face.hooks.profiles.getSnapshot().sessionReadinessPending;
     const runtime = native.ctx.get("dsmmProfileRuntime") as unknown as DsmmProfileRuntime;
     f.client.remote.$on("api-session/added", summary => {
       const agent = native.agents.get(id);
       if (summary.sessionId === id) summaries.push({ available: summary.agentAvailable, admitted: agent !== undefined && runtime.hasAdmission(agent as unknown as DshAgent) });
     });
     creating = native.create({}, undefined, { sessionId: id });
     if (timing === "after-error") {
       for (let i = 0; i < 1000 && summaries.length === 0; i++) await setImmediate();
       assert.equal(summaries[0]?.available, false);
       assert.equal(face.hooks.profiles.getSnapshot().sessionReadinessPending, true);
       assert.equal(f.calls.filter(call => call.endsWith("/describeSession")).length, 1);
     }
     admit();
     const agent = await creating;
     for (let i = 0; i < 1000 && summaries.length < 2; i++) await setImmediate();
     assert.deepEqual(summaries.map(summary => summary.available), [false, true]);
     assert.equal(summaries[1].admitted, true);
     if (timing === "after-error") assert.equal(summaries[0].admitted, false);
     releaseError();
    for (let i = 0; i < 1000 && face.hooks.profiles.getSnapshot().session === null; i++) await setImmediate();
    assert.equal(face.hooks.profiles.getSnapshot().session?.sessionId, agent.id, "same idle binding must recover without navigation or prompt");
    if (timing === "after-error") assert.equal(waiting, true);
    assert.equal(face.hooks.profiles.getSnapshot().sessionIssue, null);
    assert.equal(face.hooks.profiles.getSnapshot().sessionReadinessPending, false);
    assert.equal(session.getSnapshot().running, false);
     assert.equal(f.calls.filter(call => call.endsWith("/describeSession")).length, 2);
     assert.equal(statuses, 0);
    assert.ok(f.calls.every(call => ["dsmmProfiles/describe", "dsmmProfiles/describeSession"].includes(call)));
    assert.equal(native.adapter.calls.length, 0);
   } finally { admit(); releaseError(); await creating?.catch(() => {}); await f.dispose(); await native.dispose(); }
 });
});

test("RC4 settings.section dsmm-deployment shares core/workspace with plugins.bundle.config, works sessionless, and enforces config and permission access", { timeout: 20000 }, async () => {
  const native = await nativeRoutingFixture({ defaultActive: true }, { headless: true, controller: true, nativePresets: true, nativePermissionSettings: true });
  const webServer = { host: "127.0.0.1" };
  native.ctx.provide("webServer", webServer);
  let sandboxMode: "workspace-write" | "read-only" = "workspace-write";
  native.ctx.provide("sandboxPolicy", { resolve: () => ({ mode: sandboxMode }) });
  const f = await fixture(false, undefined, native.ctx);
  let stopPermissionWatch: (() => void) | undefined;
  try {
    f.declareSettings();
    await f.entry.await();
    await namespaceChild(f, "dsmmConfig").await();
    assert.equal(f.client.get("uiSession"), undefined);
    assert.equal(f.client.get("sessions"), undefined);
    assert.equal(f.client.slots.entries("plugins.bundle.config").length, 0);

    const section = deploymentSectionFace(f);
    assert.equal(section.view, "page");
    for (let i = 0; i < 1000 && (section.core.getSnapshot().busy || section.core.getSnapshot().snapshot === null && section.core.getSnapshot().issue === null); i++) await setImmediate();
    assert.equal(section.core.getSnapshot().issue, null);
    assert.notEqual(section.core.getSnapshot().snapshot, null);
    assert.equal(section.core.canEdit(), true);
    section.core.edit(["workflow", "reviewCap"], 4);
    await section.workspace!.save();
    assert.equal(section.core.getSnapshot().saved, true);
    assert.deepEqual(JSON.parse(await readFile(join(native.home, "plugins", "dsmm", "config.json"), "utf8")), { workflow: { reviewCap: 4 } });

    f.declarePlugins();
    const bundle = coreFace(f);
    assert.equal(bundle.core, section.core);
    assert.equal(bundle.workspace, section.workspace);
    assert.equal(bundle.workspace!.permissions, section.workspace!.permissions);
    assert.equal((bundle.core.getSnapshot().snapshot?.global.workflow as { reviewCap?: number } | undefined)?.reviewCap, 4);
    surfaceStyles(f.styles);

    section.workspace!.request({ scope: "profile", module: "permissions" });
    assert.deepEqual([bundle.workspace!.getSnapshot().scope, bundle.workspace!.getSnapshot().module], ["profile", "permissions"]);
    section.workspace!.request({ scope: "global", module: "permissions" });

    const permissions = section.workspace!.permissions!;
    assert.equal(permissions.store.getSnapshot().sessionId, null);
    const root = await native.create({});
    const session = createSnapshotStore<SessionSnapshot>({ sessionId: root.id, running: false, pendingSubmissions: [], subagent: null, removed: false,
      openState: "open", openError: null, hasMore: false, loadingOlder: false, historyWasPartial: false, historyLoadStatus: "idle", promptError: null, blank: false, lastAgentError: null, promptAttempted: false, awaitingFirstTurn: false });
    const current = createSnapshotStore<StandardSourceBinding>({ key: root.id, hooks: {}, keyedHooks: {}, props: {} });
    f.client.provide("sessions", { binding: (key: string) => key === root.id ? { sessionId: root.id, session } : undefined,
      list: createSnapshotStore({ ids: [root.id], byId: { [root.id]: {} } }) } as unknown as Context["sessions"]);
    f.client.provide("uiSession", { adapter: { current } } as unknown as Context["uiSession"]);
    stopPermissionWatch = permissions.watch();
    for (let i = 0; i < 1000 && permissions.store.getSnapshot().rules === null && permissions.store.getSnapshot().rulesIssue === null; i++) await setImmediate();
    assert.equal(permissions.store.getSnapshot().rulesIssue, null);
    assert.equal(permissions.store.getSnapshot().rules?.snapshot.policy.outsideReads, "inherit");

    const gen = permissions.store.getSnapshot().generation;
    permissions.edit(gen, { outsideReads: "ask" });
    await permissions.save(gen);
    assert.equal(permissions.store.getSnapshot().rulesIssue, null);
    assert.equal(permissions.store.getSnapshot().notice, "saved");
    assert.equal(bundle.workspace!.permissions!.store.getSnapshot().rules?.snapshot.policy.outsideReads, "ask");

    sandboxMode = "read-only";
    const roGen = permissions.store.getSnapshot().generation;
    permissions.edit(roGen, { outsideReads: "deny" });
    await permissions.save(roGen);
    assert.equal(permissions.store.getSnapshot().rulesIssue, "denied");
    sandboxMode = "workspace-write";
    await permissions.refresh(permissions.store.getSnapshot().generation, true);
    assert.equal(permissions.store.getSnapshot().rulesIssue, null);

    webServer.host = "0.0.0.0";
    section.core.edit(["workflow", "reviewCap"], 5);
    await section.workspace!.save();
    assert.equal(section.core.getSnapshot().issue, "not-owned");
    assert.equal(section.core.getSnapshot().dirty, true);

    const deniedGen = permissions.store.getSnapshot().generation;
    permissions.edit(deniedGen, { outsideReads: "deny" });
    await permissions.save(deniedGen);
    assert.equal(permissions.store.getSnapshot().rulesIssue, "not-owned");
    assert.equal(permissions.store.getSnapshot().dirty, true);

    webServer.host = "127.0.0.1";
    await section.core.refresh(true);
    assert.equal(section.core.getSnapshot().issue, null);
    assert.equal((section.core.getSnapshot().snapshot?.global.workflow as { reviewCap?: number } | undefined)?.reviewCap, 4);
    await permissions.refresh(permissions.store.getSnapshot().generation, true);
    assert.equal(permissions.store.getSnapshot().rulesIssue, null);
    assert.equal(permissions.store.getSnapshot().rules?.snapshot.policy.outsideReads, "ask");
  } finally { stopPermissionWatch?.(); await f.dispose(); await native.dispose(); }
});
