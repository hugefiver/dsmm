import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createContext, runInContext, runInThisContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { parse } from "jsonc-parser";
import type { ProfilesController as Controller } from "../src/client/controller.js";
import { editStructuredPath, moveFallback, structuredDocument } from "../src/client/structured.ts";
import { sessionProfileLabels } from "../src/client/session-labels.ts";
import { en } from "../src/client/locales.ts";
import { configurationVersionState, writableSelectionVersion } from "../src/client/configuration-display.ts";
import { createElement, isValidElement } from "react";
import type { ReactElement } from "react";
import type { HostObservable, PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type { MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives";
import type { ProfilesActions, ProfilesViewSnapshot } from "../src/client/controller.js";
import type { RoleCallObservationState } from "../src/client/role-call-observations.js";
import type { SubagentRoutingViewSnapshot } from "../src/client/subagent-routing-controller.js";
import type { SubagentEncouragementPolicy, SubagentRoutingSessionProfileScope } from "../src/subagent-routing-types.js";
import type { DsmmProfilesRemote } from "../src/profile-remote.js";
import type { ProfileSnapshot, SessionProfileSnapshot, SessionProfileSelectRequest } from "../src/profile-types.js";
import type { RemoteResult } from "@deepseek-ai/dsh-typert-protocol";
import { RemoteError } from "@deepseek-ai/dsh-typert-protocol";
import type { ModelCatalog } from "@deepseek-ai/dsh-api-settings-controller/types";
import type { SessionSelectModelRequest } from "@deepseek-ai/dsh-api-session-controller";
import type { SessionEventSource } from "@deepseek-ai/dsh-api-session-controller/client";
import type { SessionEventWindow } from "@deepseek-ai/dsh-api-session-controller/client";
import type { SessionSnapshot } from "@deepseek-ai/dsh-api-session-controller/client";
import { SessionId } from "@deepseek-ai/dsh-session";
import { createSession } from "./session-fixture.ts";
import { isProfileId } from "../src/profile-remote.ts";
import { build } from "esbuild";
import type { EditableChoiceProps } from "../src/client/EditableChoice.js";
import type { SessionScope } from "../src/client/SessionProfiles.js";
import type { ComposerBlocks } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { ConnectionGeneration } from "@deepseek-ai/dsh-client-connection/client";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import { editStructuredPath as editCurrentPath, moveFallback as moveCurrentFallback, structuredDocument as currentDocument } from "../src/client/structured.js";

const controllerBundle = await build({ entryPoints: [fileURLToPath(new URL("../src/client/controller.ts", import.meta.url))], bundle: true, write: false, platform: "node", format: "cjs", external: ["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives", "jsonc-parser"] });
const sourceRequire = createRequire(import.meta.url), controllerModule = { exports: {} as { ProfilesController: typeof Controller } };
runInThisContext(`(function(require,module,exports){${controllerBundle.outputFiles[0].text}\n})`)(
  (id: string) => id === "@deepseek-ai/dsh-client-ui-primitives" ? { Button: NativeProfileButton } : sourceRequire(id), controllerModule, controllerModule.exports);
const { ProfilesController } = controllerModule.exports;
type ProfilesController = Controller;

const revision = "a".repeat(64), otherRevision = "b".repeat(64);
const snapshotId = "snapshot-v1-00000000-0000-4000-8000-000000000001";
const content = `{
  // untouched document comment
  "version": 1, "id": "p", "label": "P",
  "settings": {
    "workflow": { "reviewCap": 2 }, // untouched workflow bytes
    "runtimePolicy": { "strategy": "startup-lock" },
    "roleRouting": { "dsmm-planner": {
      "primary": { "provider": "manual", /* route comment */ "model": "unlisted", "reasoningEffort": "exact-custom" },
      "fallbackRoutes": [
        { "provider": "one", /* first preserved */ "model": "m1" },
        { "provider": "two", /* second preserved */ "model": "m2", "reasoningEffort": "max" }
      ],
      "strategy": "rate-limit-fallback", "rateLimit": { "maxRetries": 0, "switchAfterRateLimits": 1 }
    }}
  }
}\n`;
const snapshot: ProfileSnapshot = { profiles: [{ id: "p", label: "P", revision }], selectedId: null, appliedRevision: null, selectionRevision: "absent" };
function session(id: string, epoch = "epoch-1"): SessionProfileSnapshot {
  return { sessionId: id, globalDefault: { selectedId: null, appliedRevision: null, selectionRevision: "absent" }, selection: { selectedId: null, appliedRevision: null, selectionRevision: "absent" }, scope: "global-default", admissionEpoch: epoch, switchAllowed: true,
    canSelectModel: true, canToggleMode: true, canApplyOverlay: true };
}
function appliedSelection({ id, expectedRevision }: SessionProfileSelectRequest) {
  return id === null ? { selectedId: null, appliedRevision: null, selectionRevision: otherRevision }
    : { selectedId: id, sourceRevision: expectedRevision, appliedRevision: snapshotId, selectionRevision: otherRevision };
}
function success<T>(value: T): RemoteResult<T> { return { ok: true, value }; }
const translate: PropsLocale<"settings.dsmm-profiles">["t"] = (key, values) => {
  const copy = Object.hasOwn(en, key) ? en[key as keyof typeof en] : key;
  return copy.replace(/\{([^}]+)\}/gu, (placeholder, name: string) => values === undefined || !Object.hasOwn(values, name) ? placeholder : String(values[name]));
};
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
function modelObservation() {
  let snapshot: unknown = { lastUsed: null, next: { provider: "native", model: "current-native" } };
  const listeners = new Set<() => void>();
  return {
    source: { getSnapshot: () => snapshot, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } },
    change(value: unknown, notify = true) { snapshot = value; if (notify) for (const listener of listeners) listener(); },
    invalidate() { for (const listener of listeners) listener(); },
  };
}
function fixture(overrides: Partial<DsmmProfilesRemote> = {}) {
  const calls: string[] = [];
  const selections: SessionProfileSelectRequest[] = [];
  const remote: DsmmProfilesRemote = {
    describe: async () => { calls.push("describe"); return success(snapshot); },
    read: async (id) => { calls.push(`read:${id}`); return success({ id, content, revision }); },
    save: async (request) => { calls.push("save"); return success({ id: request.id, content: request.content, revision: otherRevision }); },
    select: async (request) => { calls.push("select"); return success({ ...snapshot, selectedId: request.id, appliedRevision: request.id === null ? null : request.expectedRevision! }); },
    describeSession: async (id) => { calls.push(`describeSession:${id}`); return success(session(id)); },
    selectSession: async (id, request) => {
      calls.push(`selectSession:${id}`); selections.push(request);
      const selection = appliedSelection(request);
      return success({ ...session(id, "epoch-2"), selection, admittedSelection: selection, scope: request.id === null ? "deployment-baseline" : "session-override" });
    },
    ...overrides,
  };
  const controller = new ProfilesController(remote), observation = modelObservation();
  const events: SessionEventSource = { getSnapshot: () => ({ entries: [], hasMore: false, revision: 0, change: { kind: "replace", entries: [] } }), subscribe: () => () => {} };
  const interaction = { getSnapshot: () => ({ status: "ready" as const }), subscribe: () => () => {} };
  let currentBinding: string | null = null;
  // Unit fixture for the real native adapter's read-only keyed projection seat.
  controller.store.subscribe(() => {
    const id = controller.store.getSnapshot().currentSessionId;
    if (id !== currentBinding) {
      currentBinding = id;
      controller.attachModelSelectionSource(id, id === null ? null : observation.source);
      controller.attachModelEventSource(id, id === null ? null : events);
      controller.attachModelInteractionSource(id, id === null ? null : interaction);
    }
  });
  return { controller, calls, selections, modelObservation: observation };
}
async function settle(controller: ProfilesController) {
  for (let round = 0; round < 100 && controller.store.getSnapshot().sessionBusy !== null; round++) await setImmediate();
  assert.equal(controller.store.getSnapshot().sessionBusy, null);
}

type HeaderInput = ProfilesActions & {
  sessionId?: string;
  placement?: "input" | "header";
  readProfileView(): ProfilesViewSnapshot;
  useProfiles(selector: (value: ProfilesViewSnapshot) => ProfilesViewSnapshot): ProfilesViewSnapshot;
  useRouting?(selector: (value: SubagentRoutingViewSnapshot | null) => SubagentRoutingViewSnapshot | null): SubagentRoutingViewSnapshot | null;
  readRoutingView?(): SubagentRoutingViewSnapshot | null;
  setRoutingEnabled?(enabled: boolean | null): Promise<void>;
  setRoutingPolicy?(policy: SubagentEncouragementPolicy | null): Promise<void>;
  setRoutingProfile?(scope: SubagentRoutingSessionProfileScope, profileId?: string | null): Promise<void>;
  refreshRouting?(): Promise<void>;
  useInputToolbarMounted?(selector: (value: boolean) => boolean): boolean;
  acquireInputToolbarMount?(): () => void;
  observeRoleCalls?(sessionId: string): HostObservable<RoleCallObservationState>;
  t: PropsLocale<"settings.dsmm-profiles">["t"];
};
type HeaderComponent = (props: HeaderInput) => unknown;
function NativeProfileMenu() { throw new Error("Tree contract only; native Menu browser behavior is verified separately"); }
function NativeProfileButton() { throw new Error("Tree contract only; native Button is not rendered in this fixture"); }
function NativeProfileIcon() { throw new Error("Tree contract only; native SVG is not rendered in this fixture"); }
type HeaderHookRuntime = {
  useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void];
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
};
async function nativeHeaderComponent(name: "SessionProfiles" | "ProfilesSection" | "SessionScope" = "SessionProfiles", hooks?: HeaderHookRuntime): Promise<HeaderComponent> {
  const require = createRequire(import.meta.url);
  const module = { exports: {} as { SessionProfiles: HeaderComponent; ProfilesSection: HeaderComponent; SessionScope: typeof SessionScope } };
  const sourceRoot = fileURLToPath(new URL("..", import.meta.url));
  const compiled = await build({ absWorkingDir: sourceRoot, stdin: { resolveDir: sourceRoot, contents: 'export {SessionProfiles,SessionScope} from "./src/client/SessionProfiles.tsx";export {ProfilesSection} from "./src/client/ProfilesSection.tsx";' }, bundle: true, write: false, platform: "node", format: "cjs", external: ["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives", "jsonc-parser"] });
  const load = (id: string) => {
    // JSX tree contract only, not a renderer/browser substitute. All header
    // behavior runs from the compiled production module and real controller.
    if (id === "react") return {
      ...require("react"),
      useId: () => "header-unit",
      useRef: () => ({ current: null }),
      useState: hooks ? hooks.useState : (initial: unknown) => [typeof initial === "function" ? (initial as () => unknown)() : initial, () => {}],
      useEffect: hooks ? hooks.useEffect : () => {},
    };
    if (id === "@deepseek-ai/dsh-client-ui-primitives") return {
      Button: NativeProfileButton,
      Menu: NativeProfileMenu,
      IconBranchOutlineRegular: NativeProfileIcon,
      IconCheckOutlineRegular: NativeProfileIcon,
      IconChevronDownOutlineRegular: NativeProfileIcon,
      IconRefreshOutlineRegular: NativeProfileIcon,
      Input() { throw new Error("Header tree must not render an editor"); },
    };
    return require(id);
  };
  runInContext(compiled.outputFiles[0].text, createContext({ module, exports: module.exports, require: load, TextEncoder, TextDecoder }));
  return name === "SessionScope" ? props => module.exports.SessionScope({ state: props.readProfileView(), actions: props, t: props.t }) : module.exports[name];
}
function createStatefulHeaderHooks() {
  const states: unknown[] = [];
  const effects: Array<{ deps?: readonly unknown[]; cleanup?: void | (() => void) }> = [];
  let stateIndex = 0;
  let effectIndex = 0;
  const pendingEffects: Array<{ index: number; effect: () => void | (() => void); deps?: readonly unknown[] }> = [];
  const depsChanged = (prev?: readonly unknown[], next?: readonly unknown[]) =>
    prev === undefined || next === undefined || prev.length !== next.length || prev.some((v, i) => !Object.is(v, next[i]));
  const runtime: HeaderHookRuntime = {
    useState<T>(initial: T | (() => T)) {
      const slot = stateIndex++;
      if (!(slot in states)) states[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
      return [states[slot] as T, (next: T | ((prev: T) => T)) => {
        states[slot] = typeof next === "function" ? (next as (prev: T) => T)(states[slot] as T) : next;
      }];
    },
    useEffect(effect, deps) {
      const slot = effectIndex++;
      const prev = effects[slot];
      if (prev === undefined || depsChanged(prev.deps, deps)) pendingEffects.push({ index: slot, effect, deps });
    },
  };
  return {
    runtime,
    render<T>(fn: () => T): T {
      stateIndex = 0;
      effectIndex = 0;
      pendingEffects.length = 0;
      const out = fn();
      for (const item of pendingEffects) {
        effects[item.index]?.cleanup?.();
        effects[item.index] = { deps: item.deps, cleanup: item.effect() };
      }
      return out;
    },
    unmount() {
      for (const item of effects) item?.cleanup?.();
      effects.length = 0;
    },
  };
}
function headerTree(component: HeaderComponent, controller: ProfilesController, id = controller.store.getSnapshot().currentSessionId): unknown {
  return component({ ...controller.actions, readProfileView: controller.store.getSnapshot, sessionId: id ?? undefined, useProfiles: (select) => select(controller.store.getSnapshot()), t: translate });
}
function elements(tree: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(tree)) return [];
  return [tree, ...elements(tree.props.children), ...elements(tree.props.anchor), ...elements(tree.props.icon)];
}

test("one editable choice stores suggestion IDs and exact custom effort through save and read", async () => {
  function NativeChoiceInput() { throw new Error("Element contract only; native input behavior is exercised in browser QA"); }
  function NativeChoiceButton() { throw new Error("Element contract only; dropdown pointer behavior is exercised in browser QA"); }
  const require = createRequire(import.meta.url);
  const compiled = await build({ entryPoints: [fileURLToPath(new URL("../src/client/EditableChoice.tsx", import.meta.url))], bundle: true, write: false,
    platform: "node", format: "cjs", external: ["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives"] });
  const module = { exports: {} as { EditableChoice(props: EditableChoiceProps): unknown } };
  runInContext(compiled.outputFiles![0]!.text, createContext({ module, exports: module.exports,
    require: (id: string) => id === "@deepseek-ai/dsh-client-ui-primitives" ? { Input: NativeChoiceInput, Button: NativeChoiceButton, IconChevronDownOutlineRegular: NativeProfileIcon }
      : id === "react" ? { ...require(id), useRef: () => ({ current: null }), useState: (initial: unknown) => [initial === false ? true : initial, () => {}], useEffect: () => {} } : require(id) }));
  let saved = content, savedRevision = revision;
  const f = fixture({ save: async request => { saved = request.content; savedRevision = otherRevision; return success({ id: request.id, content: saved, revision: savedRevision }); },
    read: async id => success({ id, content: saved, revision: savedRevision }) });
  const writes: string[] = [], selected: string[] = [], path = ["settings", "roleRouting", "dsmm-planner", "primary", "reasoningEffort"];
  const writeValue = (value: string) => { writes.push(value); f.controller.actions.editPath(path, value); };
  let choices = [{ id: "high", name: "High" }];
  const control = () => elements(module.exports.EditableChoice({ id: "exact-effort", label: "Exact effort", value: structuredDocument(f.controller.store.getSnapshot().editor!.content)!.roleRouting["dsmm-planner"].primary!.reasoningEffort ?? "",
    options: choices, disabled: false, onChange: writeValue, onSelect: value => { selected.push(value); writeValue(value); } }));
  try {
    await f.controller.refresh(); await f.controller.actions.open("p");
    const nodes = control(), inputs = nodes.filter(node => node.type === NativeChoiceInput);
    assert.equal(inputs.length, 1);
    const list = nodes.find(node => node.props.role === "listbox")!;
    assert.equal(inputs[0]!.props["aria-controls"], list.props.id);
    const option = nodes.find(node => node.props.role === "option" && node.props["data-value"] === "high")!;
    const change = inputs[0]!.props.onChange as (event: { currentTarget: { value: string } }) => void;
    (option.props.onClick as () => void)();
    assert.equal(control().find(node => node.type === NativeChoiceInput)!.props.value, "high");
    await f.controller.actions.save(); await f.controller.actions.open("p");
    assert.equal(structuredDocument(f.controller.store.getSnapshot().editor!.content)!.roleRouting["dsmm-planner"].primary!.reasoningEffort, "high");
    change({ currentTarget: { value: "Exact-Custom-Medium" } });
    assert.deepEqual(writes, ["high", "Exact-Custom-Medium"]);
    assert.deepEqual(selected, ["high"]);
    assert.equal(control().find(node => node.type === NativeChoiceInput)!.props.value, "Exact-Custom-Medium");
    choices = [];
    assert.equal(control().find(node => node.type === NativeChoiceInput)!.props.value, "Exact-Custom-Medium");
    choices = [{ id: "low", name: "Low" }, { id: "high", name: "High" }];
    assert.equal(control().find(node => node.type === NativeChoiceInput)!.props.value, "Exact-Custom-Medium");
    assert.deepEqual(writes, ["high", "Exact-Custom-Medium"]);
    await f.controller.actions.save(); await f.controller.actions.open("p");
    assert.equal(structuredDocument(f.controller.store.getSnapshot().editor!.content)!.roleRouting["dsmm-planner"].primary!.reasoningEffort, "Exact-Custom-Medium");
    assert.ok(saved.includes("/* route comment */"));
    assert.deepEqual(structuredDocument(saved)!.roleRouting["dsmm-planner"].fallbackRoutes, structuredDocument(content)!.roleRouting["dsmm-planner"].fallbackRoutes);
  } finally { f.controller.dispose(); }
});

test("EditableChoice opens, stays open, closes on selection and keeps its keyboard and disabled contracts", async () => {
  function NativeChoiceInput(props: Record<string, unknown>) { return createElement("input", props); }
  function NativeChoiceButton(props: Record<string, unknown>) { return createElement("button", props); }
  const require = createRequire(import.meta.url);
  const compiled = await build({ entryPoints: [fileURLToPath(new URL("../src/client/EditableChoice.tsx", import.meta.url))], bundle: true, write: false,
    platform: "node", format: "cjs", external: ["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives"] });
  const module = { exports: {} as { EditableChoice(props: EditableChoiceProps): unknown } };
  let openState = false, activeIdState: string | null = null;
  const openCalls: boolean[] = [], activeIdCalls: (string | null)[] = [];
  runInContext(compiled.outputFiles![0]!.text, createContext({ module, exports: module.exports,
    require: (id: string) => id === "@deepseek-ai/dsh-client-ui-primitives" ? { Input: NativeChoiceInput, Button: NativeChoiceButton, IconChevronDownOutlineRegular: NativeProfileIcon }
      : id === "react" ? { ...require(id), useRef: () => ({ current: { focus() {} } }), useEffect: () => {},
        useState: (initial: unknown) => typeof initial === "boolean"
          ? [openState, (value: boolean | ((previous: boolean) => boolean)) => { openState = typeof value === "function" ? value(openState) : value; openCalls.push(openState); }]
          : [activeIdState, (value: string | null | ((previous: string | null) => string | null)) => { activeIdState = typeof value === "function" ? value(activeIdState) : value; activeIdCalls.push(activeIdState); }] }
      : require(id) }));
  const render = (props: Partial<EditableChoiceProps> = {}) => elements(module.exports.EditableChoice({
    id: "provider", label: "Provider", value: "apai", options: [{ id: "apai", name: "Apai" }, { id: "openai", name: "OpenAI" }], disabled: false, onChange() {}, ...props }));
  const control = (type: "input" | "button", props: Partial<EditableChoiceProps> = {}) => render(props).find(node => node.type === (type === "input" ? NativeChoiceInput : NativeChoiceButton))!;
  const option = (value: string, onSelect: (value: string) => void) => render({ onSelect }).find(node => node.props.role === "option" && node.props["data-value"] === value)!;
  const click = (node: { props: Record<string, unknown> }) => (node.props.onClick as () => void)();
  const keyDown = (node: { props: Record<string, unknown> }, event: unknown) => (node.props.onKeyDown as (event: unknown) => void)(event);
  let selected = "", keyEvent = { prevented: false, stopped: false };
  const rows: Array<{ name: string; open: boolean; act: () => void; opens: boolean[]; active?: (string | null)[]; selected?: string; arrowDown?: true }> = [
    { name: "closed input click opens", open: false, act: () => click(control("input")), opens: [true], active: [null] },
    { name: "open input click stays open", open: true, act: () => click(control("input")), opens: [] },
    { name: "option selection closes", open: true, act: () => click(option("openai", value => { selected = value; })), opens: [false], selected: "openai" },
    { name: "ArrowDown opens and activates the first option", open: false, arrowDown: true, opens: [true], active: ["apai"], act: () => keyDown(control("input"), { key: "ArrowDown", nativeEvent: { isComposing: false },
      preventDefault() { keyEvent.prevented = true; }, stopPropagation() { keyEvent.stopped = true; } }) },
    { name: "toggle opens", open: false, act: () => click(control("button")), opens: [true] },
    { name: "toggle closes", open: true, act: () => click(control("button")), opens: [false] },
    { name: "disabled input ignores clicks", open: false, act: () => click(control("input", { disabled: true })), opens: [] }
  ];
  for (const row of rows) {
    openState = row.open; openCalls.length = 0; activeIdCalls.length = 0; selected = ""; keyEvent = { prevented: false, stopped: false };
    row.act();
    assert.deepEqual(openCalls, row.opens, row.name);
    if (row.active !== undefined) assert.deepEqual(activeIdCalls, row.active, row.name);
    if (row.selected !== undefined) assert.equal(selected, row.selected, row.name);
    if (row.arrowDown) assert.deepEqual(keyEvent, { prevented: true, stopped: true }, row.name);
  }
});

test("displayRoleLabel strips the DW prefix and preserves plain labels", async () => {
  const { displayRoleLabel } = await import("../src/client/session-labels.js");
  assert.equal(displayRoleLabel("DW Orchestrator"), "Orchestrator");
  assert.equal(displayRoleLabel("dsmm-custom"), "dsmm-custom");
});

test("known route edits and fallback moves retain opaque JSONC parameters without interpreting them", () => {
  const raw = `{
    "version": 1, "id": "opaque", "settings": {"roleRouting": {"dsmm-builder": {
      "primary": {"provider":"custom", "model":"main", "reasoningEffort":"medium", /* opaque primary */ "temperature":0.25, "vendorKnob":{"nested":[1,"Keep Case"]}},
      "fallbackRoutes": [
        {"provider":"custom", "model":"first", "reasoningEffort":"high", /* opaque first */ "vendorFlag":false},
        {"provider":"custom", "model":"second", "reasoningEffort":"high", "vendorFlag":{"deep":true}}
      ],
      "levels":{"low":{"provider":"custom", "model":"level", "reasoningEffort":"medium", "vendorLevel":["unchanged"]}, "high":{"reasoningEffort":"Exact-Level", "vendorLevel":{"opaque":true}}}
    }}}
  }`;
  const original = parse(raw).settings.roleRouting["dsmm-builder"];
  assert.ok(currentDocument(raw));
  let next = editCurrentPath(raw, ["settings", "roleRouting", "dsmm-builder", "primary", "reasoningEffort"], "Exact-Custom")!;
  next = editCurrentPath(next, ["settings", "roleRouting", "dsmm-builder", "levels", "low", "model"], "new-level-model")!;
  next = editCurrentPath(next, ["settings", "roleRouting", "dsmm-builder", "levels", "high", "reasoningEffort"], "New-Exact-Level")!;
  next = moveCurrentFallback(next, "dsmm-builder", 0, 1)!;
  const expected = structuredClone(original);
  expected.primary.reasoningEffort = "Exact-Custom"; expected.levels.low.model = "new-level-model"; expected.levels.high.reasoningEffort = "New-Exact-Level";
  expected.fallbackRoutes.reverse();
  assert.deepEqual(parse(next).settings.roleRouting["dsmm-builder"], expected);
  assert.ok(next.includes("/* opaque primary */")); assert.ok(next.includes("/* opaque first */"));
  for (const unsafe of [raw.replace('"temperature":0.25', '"temperature":0.25,"temperature":0.5'), raw.replace('"vendorKnob":', '"__proto__":')]) {
    assert.equal(editCurrentPath(unsafe, ["settings", "roleRouting", "dsmm-builder", "primary", "model"], "rewritten"), null);
  }
});

test("accepted editor replacements keep structured and advanced controls distinct across refreshes", async () => {
  const component = await nativeHeaderComponent("ProfilesSection"), f = fixture();
  const editorKeys = () => {
    const editor = elements(headerTree(component, f.controller)).find(node => node.type === "div" && node.props.className === "dsmm-editor");
    assert.ok(editor);
    const children = editor.props.children as unknown[];
    const keys = children.filter(isValidElement).map(node => node.key).filter(key => key !== null);
    assert.ok(keys.length >= 2, "Both stateful editor controls need reconciliation identities");
    assert.equal(new Set(keys).size, keys.length, "Sibling editor keys must not duplicate stale editable controls");
    return keys;
  };
  try {
    await f.controller.refresh(); await f.controller.actions.open("p");
    const acceptedKeys = editorKeys();
    await f.controller.refresh();
    assert.deepEqual(editorKeys(), acceptedKeys);
    f.controller.actions.editContent(content + "\n// current draft\n");
    assert.deepEqual(editorKeys(), acceptedKeys);
    await f.controller.actions.save();
    const savedKeys = editorKeys();
    assert.notDeepEqual(savedKeys, acceptedKeys);
    await f.controller.refresh();
    assert.deepEqual(editorKeys(), savedKeys);
  } finally { f.controller.dispose(); }
});

test("documenting activation refusal retains safe code and field without accepting either Apply", async () => {
  const refusal = () => ({ ok: false as const, error: new RemoteError("dsmm-profiles/refused", "The Host refused the profile operation.", {
    code: "activation", message: "The configured provider, model or exact reasoning effort is unavailable in the native model catalog.",
    field: "settings.roleRouting.dsmm-documenting.primary",
  }) });
  const f = fixture({ select: async () => refusal(), selectSession: async () => refusal() });
  try {
    await f.controller.refresh(); await f.controller.actions.open("p");
    const editor = f.controller.store.getSnapshot().editor;
    await f.controller.actions.apply();
    const future = f.controller.store.getSnapshot();
    assert.deepEqual(future.issue, { kind: "domain", code: "activation", field: "settings.roleRouting.dsmm-documenting.primary" });
    assert.equal(future.notice, null); assert.deepEqual(future.snapshot, snapshot); assert.deepEqual(future.editor, editor);
    f.controller.setSession("documenting-packet"); await settle(f.controller);
    const admission = f.controller.store.getSnapshot().session;
    f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession();
    const current = f.controller.store.getSnapshot();
    assert.deepEqual(current.sessionIssue, future.issue);
    assert.equal(current.sessionNotice, null); assert.deepEqual(current.session, admission); assert.deepEqual(current.editor, editor);
  } finally { f.controller.dispose(); }
});

test("named legacy editor keeps its pinned selection inspectable and disables every library mutation", async () => {
  const component = await nativeHeaderComponent("ProfilesSection");
  const f = fixture({ describe: async () => success({ ...snapshot, origin: "legacy", readOnly: true, selectedId: "p", appliedRevision: revision }) });
  await f.controller.refresh(); await f.controller.actions.open("p");
  f.controller.actions.editContent(content + "\n// local unsaved edit\n");
  assert.equal(f.controller.store.getSnapshot().dirty, true);
  const nodes = elements(headerTree(component, f.controller));
  for (const copy of [en.new, en.save, en.apply, en.reset]) {
    const button = nodes.find(node => node.type === NativeProfileButton && node.props.children === copy);
    assert.ok(button, copy); assert.equal(button.props.disabled, true, copy);
  }
  assert.ok(nodes.some(node => node.props.children === en.readOnlyOrigin));
  assert.ok(nodes.some(node => node.type === "textarea" && node.props.readOnly === true && String(node.props.value).includes("untouched document comment")));
  const refresh = nodes.find(node => node.type === NativeProfileButton && node.props.children === en.refresh);assert.equal(refresh?.props.disabled, false);
  assert.equal(f.controller.store.getSnapshot().snapshot?.appliedRevision, revision);
  assert.equal(f.calls.some(call => call === "save" || call === "select"), false);
  f.controller.dispose();
});

test("a broken default target can be replaced or reset only with its observed pointer revision", async () => {
  const component = await nativeHeaderComponent("ProfilesSection");
  for (const [code, selectionRevision, enabled] of [
    ["not-found", otherRevision, true], ["validation", otherRevision, true], ["not-found", "unavailable", false],
    ["validation", "absent", false], ["corrupt-selection", otherRevision, false],
  ] as const) {
    const writes: unknown[] = [];
    const f = fixture({ describe: async () => success({ ...snapshot, selectionRevision, selectionError: { code, message: code } }),
      select: async request => { writes.push(request); return success(snapshot); } });
    try {
      await f.controller.refresh(); await f.controller.open("p");
      const nodes = elements(headerTree(component, f.controller));
      for (const label of [en.apply, en.reset]) {
        const action = nodes.find(node => node.type === NativeProfileButton && node.props.children === label);
        assert.equal(action?.props.disabled, !enabled);
      }
      await f.controller.actions.apply(); await f.controller.refresh(); await f.controller.actions.reset();
      assert.deepEqual(writes, enabled ? [{ id: "p", expectedRevision: revision, expectedSelectionRevision: otherRevision },
        { id: null, expectedSelectionRevision: otherRevision }] : []);
    } finally { f.controller.dispose(); }
  }
});

test("profile control is an icon-only native portaled menu with no standalone visible label or status", async () => {
  const component = await nativeHeaderComponent(), f = fixture();
  await f.controller.refresh(); f.controller.setSession("native-menu-root"); await settle(f.controller);
  const nodes = elements(headerTree(component, f.controller));
  const menu = nodes.find((node) => node.type === NativeProfileMenu);
  assert.ok(menu, "released labeled select must be replaced by the actual native Menu primitive");
  assert.equal(menu.props.portal, true); assert.equal(menu.props.autoFocus, true);
  assert.equal(nodes.some((node) => ["label", "select", "p", "details", "summary"].includes(String(node.type))), false);
  const trigger = nodes.find((node) => node.type === NativeProfileButton); assert.ok(trigger);
  assert.equal(trigger.props.children, undefined); assert.equal(trigger.props["aria-label"], en.headerProfileLabel);
  assert.ok(nodes.some((node) => node.type === NativeProfileIcon));
  f.controller.dispose();
});

test("root menu without native preparation rejects stale welcome actions and applies only to the bound session", async () => {
  const component = await nativeHeaderComponent(), f = fixture();
  try {
    await f.controller.refresh();
    const welcome = headerMenu(headerTree(component, f.controller));
    const entries = welcome.props.items;
    assert.ok(entries.some(entry => "type" in entry && entry.type === "label" && entry.id === "@status" && entry.text.length > 0));
    const leafItems = flattenMenuEntries(entries).filter(entry => !("type" in entry) && !("submenu" in entry && entry.submenu !== undefined));
    assert.ok(leafItems.length > 0 && leafItems.every(entry => "disabled" in entry && entry.disabled));
    assert.equal(f.controller.store.getSnapshot().currentSessionId, null);

    await f.controller.open("p");
    f.controller.setSession("header-root"); await settle(f.controller);
    const blank = headerTree(component, f.controller, null);
    assert.equal(menuRowDisabled(blank, "p"), false, "the root header follows the binding without a session prop");
    welcome.props.onSelect("p"); await settle(f.controller);
    assert.equal(f.selections.length, 0);

    headerMenu(blank).props.onSelect("p"); await settle(f.controller);
    assert.deepEqual(f.selections, [{ sessionId: "header-root", id: "p", expectedRevision: revision, expectedSelectionRevision: "absent", expectedAdmissionEpoch: "epoch-1" }]);
    const applied = headerTree(component, f.controller);
    assert.equal(selectedProfileId(applied), "p");
    assert.equal(f.controller.store.getSnapshot().sessionChoice, "p");
    assert.equal(f.controller.store.getSnapshot().session!.admissionEpoch, "epoch-2");
    assert.equal(menuRowDisabled(applied, ""), false);

    headerMenu(applied).props.onSelect(""); await settle(f.controller);
    assert.equal(f.selections.length, 2);
    assert.deepEqual(f.selections[1], { sessionId: "header-root", id: null, expectedSelectionRevision: otherRevision, expectedAdmissionEpoch: "epoch-2" });
    assert.equal(selectedProfileId(headerTree(component, f.controller)), "");
    const state = f.controller.store.getSnapshot();
    assert.equal(state.sessionChoice, null);
    assert.equal(state.snapshot!.selectedId, null);
    assert.equal(state.editor!.content, content);
    assert.equal(f.calls.includes("select"), false);
  } finally { f.controller.dispose(); }
});

test("sessionless header keeps a Profile choice until the user explicitly chooses its workspace", async () => {
  const component = await nativeHeaderComponent(), f = fixture(), blocks = await nativeComposerBlocks(), id = SessionId("header-prepared-blank");
  const connections: string[] = [], opened: string[] = [];
  try {
    f.controller.attachComposerBlocks(blocks, () => en.sessionSelectionBlock);
    f.controller.attachBlankNative({
      workspaces: createSnapshotStore([{ id: "not-assumed", label: "Other" }, { id: "explicit", label: "Chosen" }]),
      beginNavigation: () => new AbortController().signal,
      connectWorkspace: async workspace => { connections.push(workspace); return id; },
      retain: target => ({ sessionId: target, ready: Promise.resolve({ sessionId: target }), release() {} }),
      openSession: target => { opened.push(target); f.controller.setSession(target); },
    });
    await f.controller.refresh();
    const first = headerTree(component, f.controller);
    assert.equal(menuRowDisabled(first, "p"), false); assert.deepEqual(connections, []);
    headerMenu(first).props.onSelect("p");
    assert.equal(f.controller.store.getSnapshot().sessionPreparationPending, true);
    assert.equal(connections.length, 0); assert.equal(f.selections.length, 0);
    headerMenu(headerTree(component, f.controller)).props.onSelect("@workspace:explicit"); await settle(f.controller);
    assert.deepEqual(connections, ["explicit"]); assert.deepEqual(opened, [id]);
    assert.equal(f.selections[0]?.id, "p"); assert.equal(f.selections[0]?.sessionId, id);
    assert.equal(f.calls.includes("select"), false); assert.equal(f.calls.includes("save"), false);
  } finally { f.controller.dispose(); }
});

function headerMenu(tree: unknown) {
  const menu = elements(tree).find((element) => element.type === NativeProfileMenu); assert.ok(menu);
  return menu as ReactElement<{ side?: string; submenuBackLabel?: string; items: MenuEntry[]; footer: { id: string; disabled?: boolean }[]; onSelect(id: string): void; onClose(): void }>;
}
function flattenMenuEntries(entries: readonly MenuEntry[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const entry of entries) {
    out.push(entry);
    if (!("type" in entry) && entry.submenu !== undefined) out.push(...flattenMenuEntries(entry.submenu));
  }
  return out;
}
function submenuEntries(tree: unknown, submenuId: string): readonly MenuEntry[] {
  const entry = headerMenu(tree).props.items.find(row => !("type" in row) && row.id === submenuId);
  assert.ok(entry && !("type" in entry) && entry.submenu !== undefined, `missing submenu ${submenuId}`);
  return entry.submenu;
}
function findMenuEntry(tree: unknown, id: string): MenuEntry | undefined {
  return flattenMenuEntries(headerMenu(tree).props.items).find(entry => entry.id === id);
}
function selectedSubmenuItemIds(entries: readonly MenuEntry[]): string[] {
  const ids: string[] = [];
  for (const entry of entries) {
    if ("type" in entry || entry.submenu !== undefined) continue;
    if (elements(entry.label).some(node => node.props["data-dsmm-selected"] === "true")) ids.push(entry.id);
  }
  return ids;
}
function selectedProfileId(tree: unknown): string | undefined {
  const ids = selectedSubmenuItemIds(submenuEntries(tree, "@submenu-profiles"));
  return ids[0];
}
function selectedRoutingIds(tree: unknown): string[] {
  return selectedSubmenuItemIds(submenuEntries(tree, "@submenu-routing"));
}
function menuRowDisabled(tree: unknown, id = "p"): boolean {
  const entry = flattenMenuEntries(headerMenu(tree).props.items).find((entry) => entry.id === id && !("type" in entry) && entry.submenu === undefined); assert.ok(entry);
  return "disabled" in entry && entry.disabled === true;
}
function menuFeedback(tree: unknown): string {
  const entry = headerMenu(tree).props.items.find((entry) => entry.id === "@status");
  return entry !== undefined && "type" in entry && entry.type === "label" ? entry.text : "";
}

test("structured path editing keeps explicit empty-chain and inheritance semantics", () => {
  const next = editStructuredPath(content, ["settings", "roleRouting", "dsmm-planner", "rateLimit", "maxRetries"], 4)!;
  const empty = editStructuredPath(next, ["settings", "roleRouting", "dsmm-planner", "fallbackRoutes"], [])!;
  assert.deepEqual(structuredDocument(empty)!.roleRouting["dsmm-planner"].fallbackRoutes, []);
  const inherited = editStructuredPath(empty, ["settings", "roleRouting", "dsmm-planner", "fallbackRoutes"], undefined)!;
  assert.equal(Object.hasOwn(structuredDocument(inherited)!.roleRouting["dsmm-planner"], "fallbackRoutes"), false);
  assert.equal(structuredDocument(content)!.roleRouting["dsmm-planner"].rateLimit!.maxRetries, 0);
});

test("fallback reorder preserves original object text/comments and never mutates an out-of-range index", () => {
  const next = moveFallback(content, "dsmm-planner", 1, 0)!;
  assert.deepEqual(structuredDocument(next)!.roleRouting["dsmm-planner"].fallbackRoutes!.map((route) => route.provider), ["two", "one"]);
  assert.ok(next.includes('{ "provider": "one", /* first preserved */ "model": "m1" }'));
  assert.ok(next.includes('{ "provider": "two", /* second preserved */ "model": "m2", "reasoningEffort": "max" }'));
  assert.equal(moveFallback(content, "dsmm-planner", 0, -1), null);
});

test("invalid raw syntax, duplicate keys, unsafe keys and malformed policies cannot be normalized by structured controls", () => {
  for (const invalid of [content.slice(0, -4), content.replace('"version": 1', '"version": 1, "version": 1'), content.replace('"reviewCap": 2', '"__proto__": {}'), content.replace('"maxRetries": 0', '"maxRetries": 99'), content.replace('"strategy": "rate-limit-fallback"', '"strategy": "unknown"')]) {
    assert.equal(structuredDocument(invalid), null);
    assert.equal(editStructuredPath(invalid, ["label"], "normalized"), null);
  }
});

test("explicit routes require nonblank provider and model before save", async () => {
  const f = fixture();
  const root = ["settings", "roleRouting", "dsmm-planner"];
  const paths = [[...root, "primary"], [...root, "fallbackRoutes", 0], [...root, "levels", "high"]];
  try {
    await f.controller.refresh(); await f.controller.open("p");
    for (const path of paths) {
      f.controller.actions.editPath(path, { provider: "", model: "" });
      assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [`${path.join(".")}.provider`, `${path.join(".")}.model`]);
      for (const blank of ["", " \t "]) {
        f.controller.actions.editRoute(path, "manual", blank);
        assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [`${path.join(".")}.model`]);
        await f.controller.save();
        f.controller.actions.editRoute(path, blank, "unlisted");
        assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [`${path.join(".")}.provider`]);
        await f.controller.save();
      }
      f.controller.actions.editRoute(path, "manual", "unlisted");
      assert.deepEqual(f.controller.store.getSnapshot().invalidFields, []);
    }
    assert.equal(f.calls.includes("save"), false);
    await f.controller.save();
    assert.equal(f.calls.filter(call => call === "save").length, 1);
  } finally { f.controller.dispose(); }
});

test("route invalid fields follow inheritance, removal, fallback order and JSONC without clearing numeric drafts", async () => {
  const f = fixture();
  const root = ["settings", "roleRouting", "dsmm-planner"];
  const numericKey = [...root, "rateLimit", "maxRetries"].join(".");
  const primary = [...root, "primary"], fallback = [...root, "fallbackRoutes"], level = [...root, "levels", "high"];
  try {
    await f.controller.refresh(); await f.controller.open("p");
    f.controller.actions.setNumberDraft(numericKey, { draft: "999", invalid: true, sourceValue: 0 });
    f.controller.actions.setFieldInvalid(numericKey, true);
    f.controller.actions.editRoute(primary, "manual", "");
    f.controller.actions.editPath(primary, undefined);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [numericKey]);

    f.controller.actions.editPath(level, { provider: "", model: "" });
    f.controller.actions.editPath(level, { reasoningEffort: "high" });
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [numericKey]);
    f.controller.actions.editPath(level, { provider: "", model: "" });
    f.controller.actions.editPath(level, undefined);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [numericKey]);

    f.controller.actions.editRoute([...fallback, 0], "one", "");
    f.controller.actions.moveFallback("dsmm-planner", 0, 1);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [numericKey, `${fallback.join(".")}.1.model`]);
    f.controller.actions.editPath([...fallback, 1], undefined);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [numericKey]);

    const rawInvalidRoute = editStructuredPath(content, primary, { provider: " ", model: "" })!;
    f.controller.actions.editContent(rawInvalidRoute);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [numericKey, `${primary.join(".")}.provider`, `${primary.join(".")}.model`]);
    f.controller.actions.editContent(rawInvalidRoute + "{ invalid");
    f.controller.actions.editContent(content);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [numericKey]);
    assert.deepEqual(f.controller.actions.getNumberDraft(numericKey), { draft: "999", invalid: true, sourceValue: 0 });
    await f.controller.save();
    assert.equal(f.calls.includes("save"), false);
    f.controller.actions.editContent(editStructuredPath(content, [...root, "rateLimit", "maxRetries"], 1)!);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, []);
    assert.equal(f.controller.actions.getNumberDraft(numericKey), undefined);
    await f.controller.save();
    assert.equal(f.calls.filter(call => call === "save").length, 1);
  } finally { f.controller.dispose(); }
});

test("native catalog refresh retains exact manual route/effort and only explicit model edits clear effort", async () => {
  const f = fixture();
  await f.controller.refresh(); await f.controller.open("p");
  const catalog: ModelCatalog = { default: { provider: "listed", model: "other" }, routableProviders: ["listed"], groups: [], failures: [] };
  f.controller.attachCatalog({ catalog: async () => success(catalog) });
  await setImmediate();
  assert.equal(f.controller.store.getSnapshot().editor!.content, content);
  assert.equal(f.controller.store.getSnapshot().dirty, false);
  f.controller.actions.editRoute(["settings", "roleRouting", "dsmm-planner", "primary"], "manual", "new-unlisted");
  const next = f.controller.store.getSnapshot().editor!.content;
  assert.equal(structuredDocument(next)!.roleRouting["dsmm-planner"].primary!.reasoningEffort, undefined);
  assert.ok(next.includes('/* route comment */'));
  assert.ok(next.includes('"workflow": { "reviewCap": 2 }, // untouched workflow bytes'));
  assert.deepEqual(f.calls, ["describe", "read:p"]);
  f.controller.dispose();
});

test("manual medium and fallback routes pass unchanged through save and both profile Apply boundaries", async () => {
  const manual = { provider: "manual-provider", model: "unlisted-model", reasoningEffort: "medium" };
  const fallbacks = [
    { provider: "fallback-one", model: "fallback-model", reasoningEffort: "high" },
    { provider: "fallback-two", model: "fallback-model", reasoningEffort: "high" },
  ];
  const draft = JSON.stringify({ version: 1, id: "p", settings: { roleRouting: { "dsmm-documenting": { primary: manual, fallbackRoutes: fallbacks } } } });
  for (const scope of ["future-default", "current-session"] as const) {
    const saves: string[] = [], defaults: unknown[] = [];
    const f = fixture({
      read: async id => success({ id, content: draft, revision }),
      save: async request => { saves.push(request.content); return success({ id: request.id, content: request.content, revision: otherRevision }); },
      select: async request => { defaults.push(request); return success({ ...snapshot, profiles: [{ id: "p", revision: otherRevision }], selectedId: request.id, appliedRevision: otherRevision, selectionRevision: otherRevision }); },
    });
    try {
      await f.controller.refresh(); await f.controller.actions.open("p");
      f.controller.attachCatalog({ catalog: async () => success({ default: { provider: "listed", model: "other" }, routableProviders: ["listed"], groups: [], failures: [] }) });
      await setImmediate();
      assert.equal(f.controller.store.getSnapshot().editor!.content, draft);
      f.controller.actions.editPath(["label"], "Manual profile");
      const submitted = f.controller.store.getSnapshot().editor!.content;
      await f.controller.actions.save();
      assert.deepEqual(saves, [submitted]);
      assert.deepEqual(structuredDocument(submitted)!.roleRouting["dsmm-documenting"], { primary: manual, fallbackRoutes: fallbacks });
      if (scope === "future-default") {
        await f.controller.actions.apply();
        assert.deepEqual(defaults, [{ id: "p", expectedRevision: otherRevision, expectedSelectionRevision: "absent" }]);
        assert.equal(f.controller.store.getSnapshot().issue, null);
        assert.equal(f.controller.store.getSnapshot().notice?.key, "applied");
      } else {
        f.controller.setSession("manual-medium"); await settle(f.controller);
        f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession();
        assert.deepEqual(f.selections, [{ sessionId: "manual-medium", id: "p", expectedRevision: otherRevision, expectedSelectionRevision: "absent", expectedAdmissionEpoch: "epoch-1" }]);
        assert.deepEqual(defaults, []);
        assert.equal(f.controller.store.getSnapshot().sessionIssue, null);
        assert.equal(f.controller.store.getSnapshot().sessionNotice, "applied");
      }
      assert.equal(f.controller.store.getSnapshot().editor!.content, submitted);
    } finally { f.controller.dispose(); }
  }
});

test("session labels keep captured profile A distinct from future global B without changing CAS or a dirty draft", async () => {
  const captured: SessionProfileSnapshot = {
    ...session("native-admitted-a"),
    globalDefault: { selectedId: "profile-b", appliedRevision: otherRevision, selectionRevision: otherRevision },
    admittedSelection: { selectedId: "profile-a", appliedRevision: revision, selectionRevision: revision },
  };
  const f = fixture({ describeSession: async () => success(captured) });
  await f.controller.refresh(); await f.controller.open("p");
  f.controller.actions.editPath(["label"], "Keep this dirty draft");
  const draft = f.controller.store.getSnapshot().editor!.content;
  f.controller.setSession(captured.sessionId); await settle(f.controller);
  const state = f.controller.store.getSnapshot();
  const labels = sessionProfileLabels(state.session!, translate);
  assert.ok(labels.admitted.includes("profile-a"));
  assert.equal(labels.admitted.includes("profile-b"), false);
  assert.ok(labels.futureDefault.includes("profile-b"));
  assert.deepEqual(state.session!.selection, { selectedId: null, appliedRevision: null, selectionRevision: "absent" });
  assert.equal(state.sessionChoice, "profile-a", "the selector shows admitted configuration while sidecar CAS stays independent");
  assert.equal(state.editor!.content, draft); assert.equal(state.dirty, true);
  assert.equal(f.calls.includes("select"), false); assert.deepEqual(f.selections, []);
  f.controller.dispose();
});

test("old session DTO labels remain honest when exact admitted identity is absent", () => {
  const old = { ...session("old-native"), globalDefault: { selectedId: "new-global", appliedRevision: otherRevision, selectionRevision: otherRevision } };
  const labels = sessionProfileLabels(old, translate);
  assert.ok(labels.admitted.includes(en.sessionGlobalCaptured));
  assert.equal(labels.admitted.includes("new-global"), false);
  assert.equal(labels.admitted.includes("deployment baseline"), false);
  assert.ok(labels.futureDefault.includes("new-global"));
  const explicit = { ...old, scope: "session-override" as const, selection: { selectedId: "pinned-old", appliedRevision: revision, selectionRevision: revision } };
  assert.equal(sessionProfileLabels(explicit, translate).admitted.includes("pinned-old"), false, "a sidecar alone is not an exact live admission");
});

test("the menu identifies a fallback only for an explicit override, and writes against its disk revision", async () => {
  const component = await nativeHeaderComponent();
  const selection = { selectedId: "missing-a", appliedRevision: revision, selectionRevision: otherRevision };
  for (const actual of ["profile-b", null]) {
    const admittedSelection = { selectedId: actual, appliedRevision: actual === null ? null : revision, selectionRevision: revision };
    const view: SessionProfileSnapshot = { ...session("fallback"), scope: "session-override", selection, admittedSelection };
    const f = fixture({ describeSession: async () => success(view) });
    try {
      await f.controller.refresh(); f.controller.setSession(view.sessionId); await settle(f.controller);
      const tree = headerTree(component, f.controller);
      const menu = headerMenu(tree);
      assert.equal(selectedProfileId(tree), actual ?? "");
      const hint = findMenuEntry(tree, "@fallback");
      assert.ok(hint && "type" in hint && hint.type === "label" && hint.text.includes("missing-a") && hint.text.includes(actual ?? en.sessionBaseline));
      menu.props.onSelect("p"); await settle(f.controller);
      assert.equal(f.selections[0]?.expectedSelectionRevision, otherRevision);
      view.scope = "global-default"; view.selection = session(view.sessionId).selection;
      await f.controller.actions.refreshSession();
      assert.equal(findMenuEntry(headerTree(component, f.controller), "@fallback"), undefined);
    } finally { f.controller.dispose(); }
  }
});

test("native profile menu keeps an admitted but unavailable identity as the selected disabled row", async () => {
  const component = await nativeHeaderComponent();
  const admitted = { ...session("header-root"), admittedSelection: { selectedId: "missing-pinned", appliedRevision: revision, selectionRevision: revision } };
  const f = fixture({ describeSession: async () => success(admitted) });
  await f.controller.refresh(); f.controller.setSession(admitted.sessionId); await settle(f.controller);
  const tree = headerTree(component, f.controller);
  assert.equal(selectedProfileId(tree), "missing-pinned", "an absent sidecar must not mislabel the admitted profile as baseline");
  assert.equal(menuRowDisabled(tree, "missing-pinned"), true);
  assert.deepEqual(f.selections, []);
  f.controller.dispose();
});

test("header refusal retains admitted selection and dirty drafts disable selection without automatic discard", async () => {
  const component = await nativeHeaderComponent();
  const admitted = { ...session("header-root"), admittedSelection: { selectedId: "old-profile", appliedRevision: revision, selectionRevision: revision } };
  const f = fixture({ describeSession: async () => success(admitted), selectSession: async () => ({ ok: false, error: new RemoteError("dsmm-profiles/refused", "refused", { code: "conflict", message: "Epoch changed" }) }) });
  await f.controller.refresh(); f.controller.setSession(admitted.sessionId); await settle(f.controller);
  headerMenu(headerTree(component, f.controller)).props.onSelect("p"); await settle(f.controller);
  const refused = headerTree(component, f.controller);
  assert.equal(selectedProfileId(refused), "old-profile");
  assert.equal(menuFeedback(refused), en.headerConflict);
  assert.ok(elements(refused).some((node) => node.type === "span" && node.props.role === "alert"));
  await f.controller.open("p"); f.controller.actions.editPath(["label"], "Keep dirty header draft");
  const draft = f.controller.store.getSnapshot().editor!.content;
  const dirty = headerTree(component, f.controller); assert.equal(menuRowDisabled(dirty), true);
  headerMenu(dirty).props.onSelect(""); await settle(f.controller);
  assert.equal(f.controller.store.getSnapshot().editor!.content, draft);
  assert.equal(f.controller.store.getSnapshot().session!.admissionEpoch, "epoch-1");
  f.controller.dispose();
});

test("refused activation exposes only its canonical code and configuration field with an in-menu recovery hint", async () => {
  const component = await nativeHeaderComponent();
  const field = "settings.roleRouting.dsmm-doc-search.primary";
  const f = fixture({ selectSession: async () => ({ ok: false, error: new RemoteError("dsmm-profiles/refused", "PRIVATE_PROVIDER_TOKEN must not be rendered", { code: "activation", field, message: "PRIVATE_PROVIDER_TOKEN must not be rendered" }) }) });
  await f.controller.refresh(); f.controller.setSession("activation-refused"); await settle(f.controller);
  headerMenu(headerTree(component, f.controller)).props.onSelect("p"); await settle(f.controller);
  const menu = headerMenu(headerTree(component, f.controller));
  const diagnostics = flattenMenuEntries(menu.props.items).filter((entry) => "type" in entry && entry.type === "label").map((entry) => "text" in entry ? entry.text : "").join(" ");
  assert.ok(diagnostics.includes("activation"), "generic refusal copy currently hides the actionable refusal code");
  assert.ok(diagnostics.includes(field), "canonical configuration fields must remain actionable");
  assert.ok(diagnostics.includes("Refresh") && diagnostics.includes("retry"));
  assert.equal(diagnostics.includes("PRIVATE_PROVIDER_TOKEN"), false);
  assert.equal(f.controller.store.getSnapshot().session!.admissionEpoch, "epoch-1");
  f.controller.dispose();
});

test("refusal menu never echoes raw messages, filesystem paths or credential-shaped fields", async () => {
  const component = await nativeHeaderComponent();
  for (const field of ["C:\\private\\PRIVATE_PATH", "../../PRIVATE_PATH", "settings.roleRouting.dsmm-doc-search.primary?token=PRIVATE_TOKEN", "settings.roleRouting.custom-secret.primary"]) {
    const f = fixture({ selectSession: async () => ({ ok: false, error: new RemoteError("dsmm-profiles/refused", "PRIVATE_MESSAGE", { code: "activation", field, message: "PRIVATE_MESSAGE" }) }) });
    await f.controller.refresh(); f.controller.setSession("private-refusal"); await settle(f.controller);
    headerMenu(headerTree(component, f.controller)).props.onSelect("p"); await settle(f.controller);
    const diagnostics = JSON.stringify(headerMenu(headerTree(component, f.controller)).props.items);
    assert.ok(diagnostics.includes("unavailable"), "invalid diagnostic DTO fails closed before presentation");
    assert.equal(diagnostics.includes(field), false); assert.equal(/PRIVATE_|custom-secret/u.test(diagnostics), false);
    f.controller.dispose();
  }
});

test("header fences a retained menu against an old view while unknown captured defaults stay distinct from baseline", async () => {
  const component = await nativeHeaderComponent(); const pending = deferred<RemoteResult<SessionProfileSnapshot>>();
  const f = fixture({ selectSession: async () => pending.promise });
  await f.controller.refresh(); f.controller.setSession("old-header"); await settle(f.controller);
  assert.equal(selectedProfileId(headerTree(component, f.controller)), "__dsmm_captured_default__");
  const retainedMenu = headerMenu(headerTree(component, f.controller));
  retainedMenu.props.onSelect("p");
  assert.equal(menuRowDisabled(headerTree(component, f.controller)), true);
  f.controller.setSession("new-header"); await settle(f.controller);
  pending.resolve(success({ ...session("old-header", "old-new-epoch"), scope: "session-override", selection: { selectedId: "p", appliedRevision: revision, selectionRevision: otherRevision } })); await setImmediate();
  assert.equal(headerTree(component, f.controller, "old-header"), null);
  assert.equal(selectedProfileId(headerTree(component, f.controller)), "__dsmm_captured_default__");
  const count = f.selections.length; retainedMenu.props.onSelect("p"); await settle(f.controller);
  assert.equal(f.selections.length, count, "a retained foreign-view menu callback cannot act on the new current session");
  assert.equal(f.controller.store.getSnapshot().sessionNotice, null);
  f.controller.dispose();
});

test("busy-session menu keeps its trigger inspectable, explains refusal inside and disables mutation rows", async () => {
  const component = await nativeHeaderComponent();
  let busy = true, reads = 0;
  const f = fixture({ describeSession: async (id) => {
    reads++;
    return busy ? success({ ...session(id), switchAllowed: false, switchUnavailableReason: "busy", canApplyOverlay: false, applyOverlayUnavailableReason: "busy" }) : success(session(id));
  } });
  await f.controller.refresh(); f.controller.setSession("busy-header"); await settle(f.controller);
  const tree = headerTree(component, f.controller);
  assert.equal(menuRowDisabled(tree), true);
  const overlayReason = findMenuEntry(tree, "@overlay-reason");
  assert.ok(overlayReason && "text" in overlayReason && overlayReason.text);
  const trigger = elements(tree).find((node) => node.type === NativeProfileButton); assert.ok(trigger); assert.notEqual(trigger.props.disabled, true);
  headerMenu(tree).props.onSelect("p"); await settle(f.controller);
  assert.deepEqual(f.selections, []);
  busy = false;
  (trigger.props.onClick as () => void)(); await settle(f.controller);
  assert.equal(reads, 2);
  assert.equal(menuRowDisabled(headerTree(component, f.controller)), false);
  f.controller.dispose();
});

test("unavailable capability and failed session read have distinct feedback and recover through refresh", async () => {
  const component = await nativeHeaderComponent();
  for (const failure of ["capability", "read"] as const) {
    let recovered = false;
    const f = fixture({ describeSession: async id => recovered ? success(session(id))
      : failure === "read" ? { ok: false, error: new RemoteError("dsmm-profiles/refused", "unavailable", { code: "unavailable", message: "unavailable" }) }
      : success({ ...session(id), canApplyOverlay: false, applyOverlayUnavailableReason: "runtime-unavailable" }) });
    const render = () => component({ ...f.controller.actions, readProfileView: f.controller.store.getSnapshot,
      useProfiles: select => select(f.controller.store.getSnapshot()), t: key => key });
    try {
      await f.controller.refresh(); f.controller.setSession("unavailable-header"); await settle(f.controller);
      const tree = render(), menu = headerMenu(tree);
      assert.equal(menuRowDisabled(tree, "p"), true);
      menu.props.onSelect("p"); await settle(f.controller);
      assert.deepEqual(f.selections, []);
      if (failure === "capability") {
        assert.equal(f.controller.store.getSnapshot().sessionIssue, null);
        const reason = findMenuEntry(tree, "@overlay-reason");
        assert.ok(reason && "text" in reason && reason.text === "headerRuntimeUnavailable");
        assert.equal(findMenuEntry(tree, "@diagnostic"), undefined);
      } else {
        assert.equal(f.controller.store.getSnapshot().session, null);
        assert.equal(menuFeedback(tree), "headerUnavailableRefused");
        assert.ok(elements(tree).some(node => node.props.role === "alert"));
        assert.ok(findMenuEntry(tree, "@diagnostic"));
      }
      assert.ok(menu.props.footer.some(entry => entry.id === "@refresh" && !entry.disabled));
      recovered = true;
      menu.props.onSelect("@refresh"); await settle(f.controller);
      assert.equal(menuRowDisabled(render(), "p"), false);
      assert.equal(findMenuEntry(render(), "@overlay-reason"), undefined);
      assert.equal(findMenuEntry(render(), "@diagnostic"), undefined);
    } finally { f.controller.dispose(); }
  }
});

function appliedWithModel(id: string, model = "profile-main"): SessionProfileSnapshot {
  return { ...session(id, "epoch-2"), scope: "session-override", selection: { selectedId: "p", appliedRevision: revision, selectionRevision: otherRevision },
    admittedSelection: { selectedId: "p", appliedRevision: revision, selectionRevision: otherRevision },
    profileModel: { provider: "manual-provider", model, reasoningEffort: "exact-profile-effort" } };
}

test("the menu presents native readiness as status until its display deadline, then exposes diagnostic and Refresh", async t => {
  const component = await nativeHeaderComponent();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture({ describeSession: async () => ({ ok: false, error: new RemoteError("dsmm-profiles/refused", "waiting", { code: "unavailable", message: "waiting", field: "sessionId" }) }) });
  const id = SessionId("history-opening");
  const source = createSnapshotStore<SessionSnapshot>({ sessionId: id, running: false, pendingSubmissions: [], subagent: null, removed: false, openState: "open", openError: null,
    hasMore: false, loadingOlder: false, historyWasPartial: false, historyLoadStatus: "idle", promptError: null, blank: false, lastAgentError: null, promptAttempted: false, awaitingFirstTurn: false });
  try {
    await f.controller.refresh(); f.controller.attachSessionSource(id, source); f.controller.setSession(id); await settle(f.controller);
    const waitingTree = headerTree(component, f.controller);
    assert.ok(findMenuEntry(waitingTree, "@status"));
    assert.equal(findMenuEntry(waitingTree, "@diagnostic"), undefined);
    assert.ok(elements(headerTree(component, f.controller)).some(element => element.props.role === "status"));
    t.mock.timers.tick(10_000);
    const expiredTree = headerTree(component, f.controller);
    const expired = headerMenu(expiredTree);
    assert.ok(findMenuEntry(expiredTree, "@diagnostic"));
    assert.ok(expired.props.footer.some(entry => entry.id === "@refresh" && !entry.disabled));
    assert.ok(elements(headerTree(component, f.controller)).some(element => element.props.role === "alert"));
  } finally { f.controller.dispose(); }
});

test("running native model selection stays available while overlay requires a new session and mode is busy", async () => {
  const component = await nativeHeaderComponent(), scope = await nativeHeaderComponent("SessionScope");
  const frame = (id: string): SessionProfileSnapshot => ({ ...appliedWithModel(id), switchAllowed: false,
    canApplyOverlay: false, applyOverlayUnavailableReason: "new-session-required", canToggleMode: false, toggleModeUnavailableReason: "busy",
    deepwork: { active: false, explicit: false, locked: false, revision } });
  const models: SessionSelectModelRequest[] = []; let modes = 0;
  const f = fixture({ describeSession: async id => success(frame(id)), selectMode: async id => { modes++; return success(frame(id)); } });
  f.controller.attachModelSelector({ selectModel: async request => { models.push(request); return success({ selected: request }); } });
  try {
    await f.controller.refresh(); f.controller.setSession("running-capabilities"); await settle(f.controller);
    const tree = headerTree(component, f.controller);
    assert.equal(menuRowDisabled(tree, "p"), true); assert.equal(menuRowDisabled(tree, ""), true);
    assert.equal(menuRowDisabled(tree, "@mode"), true); assert.equal(menuRowDisabled(tree, "@use-model"), false);
    for (const id of ["@overlay-reason", "@mode-reason"]) {
      const entry = findMenuEntry(tree, id);
      assert.ok(entry && "text" in entry && entry.text);
    }
    const nodes = elements(headerTree(scope, f.controller));
    const buttons = nodes.filter(node => node.type === NativeProfileButton);
    assert.equal(buttons.find(node => node.props.children === en.headerUseCurrentModel)!.props.disabled, false);
    for (const label of [en.sessionApply, en.sessionReset]) {
      const button = buttons.find(node => node.props.children === label)!;
      assert.equal(button.props.disabled, true);
      assert.ok(nodes.some(node => node.props.id === button.props["aria-describedby"]));
    }
    headerMenu(tree).props.onSelect("p"); headerMenu(tree).props.onSelect("@mode");
    await f.controller.actions.applySession(); await f.controller.actions.resetSession(); await f.controller.actions.setDeepwork(true);
    assert.deepEqual(f.selections, []); assert.equal(modes, 0);
    headerMenu(tree).props.onSelect("@use-model"); await settle(f.controller);
    assert.equal(models.length, 1); assert.equal(models[0]!.model, "profile-main"); assert.deepEqual(f.selections, []);
    await f.controller.open("p"); f.controller.actions.setFieldInvalid("maxRetries", true); f.controller.actions.editContent(content);
    assert.equal(f.controller.store.getSnapshot().dirty, false);
    assert.equal(menuRowDisabled(headerTree(component, f.controller), "@use-model"), true);
    await f.controller.actions.useSessionProfileModel(); assert.equal(models.length, 1);
    f.controller.actions.setFieldInvalid("maxRetries", false);
    f.controller.actions.editPath(["label"], "Independent save"); await f.controller.save(); await f.controller.apply();
    assert.ok(f.calls.includes("save")); assert.ok(f.calls.includes("select")); assert.deepEqual(f.selections, []);
  } finally { f.controller.dispose(); }
});

test("mode capability is independent of overlay and profile-model capabilities", async () => {
  const component = await nativeHeaderComponent(); let modes = 0;
  const frame = (id: string): SessionProfileSnapshot => ({ ...session(id), switchAllowed: false,
    canApplyOverlay: false, applyOverlayUnavailableReason: "new-session-required", canSelectModel: false, selectModelUnavailableReason: "model-unconfigured",
    deepwork: { active: false, explicit: false, locked: false, revision } });
  const f = fixture({ describeSession: async id => success(frame(id)), selectMode: async (id, request) => {
    modes++; return success({ ...frame(id), deepwork: { active: request.active, explicit: true, locked: false, revision: otherRevision } });
  } });
  try {
    await f.controller.refresh(); f.controller.setSession("independent-mode"); await settle(f.controller);
    const tree = headerTree(component, f.controller);
    assert.equal(menuRowDisabled(tree, "@mode"), false); assert.equal(menuRowDisabled(tree, "@use-model"), true); assert.equal(menuRowDisabled(tree, "p"), true);
    headerMenu(tree).props.onSelect("@mode"); await settle(f.controller);
    assert.equal(modes, 1); assert.equal(f.controller.store.getSnapshot().session!.deepwork!.active, true); assert.deepEqual(f.selections, []);
  } finally { f.controller.dispose(); }
});

test("missing action capabilities fail closed despite a permissive legacy overlay flag", async () => {
  const component = await nativeHeaderComponent(); let modes = 0, models = 0;
  const frame = (id: string) => {
    const value = { ...appliedWithModel(id), deepwork: { active: false, explicit: false, locked: false, revision } };
    for (const key of ["canApplyOverlay", "canSelectModel", "canToggleMode"]) Reflect.deleteProperty(value, key);
    return value;
  };
  const f = fixture({ describeSession: async id => success(frame(id)), selectMode: async id => { modes++; return success(frame(id)); } });
  f.controller.attachModelSelector({ selectModel: async request => { models++; return success({ selected: request }); } });
  try {
    await f.controller.refresh(); f.controller.setSession("unknown-capabilities"); await settle(f.controller);
    const tree = headerTree(component, f.controller);
    for (const id of ["p", "", "@use-model", "@mode"]) assert.equal(menuRowDisabled(tree, id), true);
    await f.controller.actions.applySession(); await f.controller.actions.resetSession(); await f.controller.actions.useSessionProfileModel(); await f.controller.actions.setDeepwork(true);
    assert.deepEqual(f.selections, []); assert.equal(modes, 0); assert.equal(models, 0);
  } finally { f.controller.dispose(); }
});

test("model-only reread fences native selection when capability, admission, view or disposal changes", async () => {
  type Row = { name: string; hold: boolean; code?: string; reread: (id: string) => SessionProfileSnapshot;
    during?: (f: ReturnType<typeof fixture>, reads: () => number) => Promise<void> | void };
  const rows: Row[] = [
    { name: "capability withdrawn", hold: true, code: "maintenance", reread: id => ({ ...appliedWithModel(id), canSelectModel: false, selectModelUnavailableReason: "maintenance" }),
      during: async (f, reads) => {
        await f.controller.actions.useSessionProfileModel(); await f.controller.actions.applySession(); await f.controller.actions.resetSession();
        assert.equal(reads(), 2, "competing requests share the in-flight reread");
      } },
    { name: "admission changed", hold: false, code: "conflict", reread: id => ({ ...appliedWithModel(id), admissionEpoch: otherRevision }) },
    { name: "view switched", hold: true, reread: appliedWithModel, during: async f => { f.controller.setSession("new-model"); await settle(f.controller); } },
    { name: "disposed", hold: true, reread: appliedWithModel, during: f => f.controller.dispose() }
  ];
  for (const row of rows) {
    const accepted = deferred<RemoteResult<SessionProfileSnapshot>>(); let reads = 0, models = 0;
    const f = fixture({ describeSession: async id => {
      reads++;
      if (id !== "model-reread") return success(appliedWithModel(id));
      return reads === 1 ? success(appliedWithModel(id)) : row.hold ? accepted.promise : success(row.reread(id));
    } });
    f.controller.attachModelSelector({ selectModel: async request => { models++; return success({ selected: request }); } });
    f.controller.setSession("model-reread"); await settle(f.controller);
    const selecting = f.controller.actions.useSessionProfileModel();
    await row.during?.(f, () => reads);
    const before = f.controller.store.getSnapshot();
    accepted.resolve(success(row.reread("model-reread"))); await selecting;
    assert.equal(models, 0, row.name); assert.deepEqual(f.selections, [], row.name);
    const state = f.controller.store.getSnapshot();
    if (row.code === undefined) assert.equal(state, before, row.name);
    else { assert.equal(state.sessionIssue?.code, row.code, row.name); assert.equal(state.sessionNotice, null, row.name); }
    f.controller.dispose();
  }
});

test("model-only read also fences newer same-session preset intent before native selection", async () => {
  const accepted = deferred<RemoteResult<SessionProfileSnapshot>>(); let hold = false;
  const state = (id: string) => ({ ...appliedWithModel(id), deepwork: { active: true, explicit: false, locked: false, revision } });
  const f = fixture({ describeSession: async (id) => hold ? accepted.promise : success(state(id)) });
  let calls = 0;
  f.controller.attachModelSelector({ selectModel: async (request) => { calls++; return success({ selected: request }); } });
  f.controller.setSession("model-preset-race"); await settle(f.controller);
  const native = createSession(SessionId("model-preset-race"));
  let window: SessionEventWindow = { entries: [], revision: 0, hasMore: false, change: { kind: "replace", entries: [] } };
  let notify = () => {};
  f.controller.attachModelEventSource("model-preset-race", { getSnapshot: () => window, subscribe: (listener) => { notify = listener; return () => {}; } });
  hold = true; const selecting = f.controller.actions.useSessionProfileModel();
  const row = { type: "event" as const, event: native.append("agent-preset/selected", { agentPreset: "minimal" }) };
  window = { ...window, entries: [row], revision: 1, change: { kind: "append", entries: [row] } }; notify();
  accepted.resolve(success(state("model-preset-race"))); await selecting;
  assert.equal(calls, 0); assert.equal(f.controller.store.getSnapshot().sessionIssue!.code, "model-choice-changed"); assert.deepEqual(f.selections, []);
  f.controller.dispose();
});

test("normal switches, profile saves, model-field edits and session reads never select a native model", async () => {
  const calls: SessionSelectModelRequest[] = [];
  const f = fixture({ describeSession: async (id) => success({ ...session(id), profileModel: appliedWithModel(id).profileModel }), selectSession: async (id) => success(appliedWithModel(id)) });
  f.controller.attachModelSelector({ selectModel: async (request) => { calls.push(request); return success({ selected: request }); } });
  await f.controller.refresh(); f.controller.setSession("preserve-native"); await settle(f.controller);
  await f.controller.actions.refreshSession();
  f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession();
  await f.controller.open("p"); f.controller.actions.editRoute(["settings", "roleRouting", "dsmm-planner", "primary"], "edited-provider", "edited-model");
  await f.controller.actions.save();
  assert.deepEqual(calls, []);
  f.controller.dispose();
});

test("compact menu has one profile list and a model-only action using the admitted snapshot", async () => {
  const component = await nativeHeaderComponent(); const accepted = deferred<RemoteResult<SessionProfileSnapshot>>();
  const calls: SessionSelectModelRequest[] = [];
  let hold = false;
  const f = fixture({ describeSession: async (id) => hold ? accepted.promise : success(appliedWithModel(id)) });
  f.controller.attachModelSelector({ selectModel: async (request) => { calls.push(request); return success({ selected: request }); } });
  await f.controller.refresh(); f.controller.setSession("explicit-native"); await settle(f.controller);
  const tree = headerTree(component, f.controller);
  const menu = headerMenu(tree);
  const allEntries = flattenMenuEntries(menu.props.items);
  assert.equal(allEntries.filter((entry) => entry.id === "p").length, 1);
  assert.equal(allEntries.some((entry) => entry.id === "@model-hint" || entry.id.startsWith("@model:")), false);
  const option = findMenuEntry(tree, "@use-model"); assert.ok(option);
  assert.equal(isProfileId(option.id), false, "model-action options cannot collide with any profile ID");
  hold = true;
  menu.props.onSelect("@use-model");
  assert.deepEqual(calls, []);
  const admitted = appliedWithModel("explicit-native");
  accepted.resolve(success({ ...admitted, profileModel: { ...admitted.profileModel!, customParameters: { raw: false }, temperature: 0 } })); await settle(f.controller);
  assert.deepEqual(calls, [{ sessionId: "explicit-native", provider: "manual-provider", model: "profile-main", reasoningEffort: "exact-profile-effort" }]);
  assert.equal(f.controller.store.getSnapshot().sessionNotice, "applied-with-model");
  assert.equal(selectedProfileId(headerTree(component, f.controller)), "p", "the admitted ID, never an action prefix, remains selected");
  assert.equal(f.controller.store.getSnapshot().snapshot!.selectedId, null);
  assert.equal(f.selections.length, 0, "model-only action never re-admits the saved profile's latest revision");
  f.controller.dispose();
});

test("menu mode control uses accepted session state, preserves a dirty draft and never changes native models", async () => {
  const component = await nativeHeaderComponent();
  const writes: unknown[] = [], models: unknown[] = [];
  let mode = { active: false, explicit: false, locked: false, revision };
  const f = fixture({ describeSession: async (id) => success({ ...session(id), deepwork: mode }), selectMode: async (id, request) => {
    writes.push(request); mode = { ...mode, active: request.active, explicit: true, revision: otherRevision };
    return success({ ...session(id), deepwork: mode });
  } });
  f.controller.attachModelSelector({ selectModel: async (request) => { models.push(request); return success({ selected: request }); } });
  await f.controller.refresh(); f.controller.setSession("mode-menu"); await settle(f.controller);
  await f.controller.open("p"); f.controller.actions.editContent(content + "\n// draft retained");
  const draft = f.controller.store.getSnapshot().editor!.content;
  const tree = headerTree(component, f.controller);
  assert.equal(menuRowDisabled(tree, "@mode"), false, "mode intent is independent of unsaved profile edits");
  headerMenu(tree).props.onSelect("@mode"); await settle(f.controller);
  assert.deepEqual(writes, [{ sessionId: "mode-menu", active: true, expectedModeRevision: revision, expectedAdmissionEpoch: session("mode-menu").admissionEpoch }]);
  assert.equal(f.controller.store.getSnapshot().session!.deepwork!.active, true);
  assert.equal(f.controller.store.getSnapshot().editor!.content, draft); assert.equal(f.controller.store.getSnapshot().dirty, true);
  assert.equal(f.controller.store.getSnapshot().sessionNotice, "mode-on"); assert.deepEqual(models, []); assert.deepEqual(f.selections, []);
  f.controller.dispose();
});

test("failed or late mode writes cannot optimistically toggle or publish into a different native session", async () => {
  const pending = deferred<RemoteResult<SessionProfileSnapshot>>();
  const f = fixture({ describeSession: async (id) => success({ ...session(id), deepwork: { active: false, explicit: false, locked: false, revision } }), selectMode: async () => pending.promise });
  f.controller.setSession("first-mode"); await settle(f.controller);
  const changing = f.controller.actions.setDeepwork(true);
  assert.equal(f.controller.store.getSnapshot().session!.deepwork!.active, false);
  f.controller.setSession("second-mode"); await settle(f.controller);
  pending.resolve(success({ ...session("first-mode"), deepwork: { active: true, explicit: true, locked: false, revision: otherRevision } }));
  await changing;
  assert.equal(f.controller.store.getSnapshot().session!.sessionId, "second-mode"); assert.equal(f.controller.store.getSnapshot().session!.deepwork!.active, false);
  f.controller.dispose();
  const failed = fixture({ describeSession: async (id) => success({ ...session(id), deepwork: { active: false, explicit: false, locked: false, revision } }), selectMode: async () => { throw new Error("PRIVATE_PROVIDER_KEY"); } });
  failed.controller.setSession("failed-mode"); await settle(failed.controller); await failed.controller.actions.setDeepwork(true);
  assert.equal(failed.controller.store.getSnapshot().session!.deepwork!.active, false); assert.equal(failed.controller.store.getSnapshot().sessionNotice, null);
  assert.doesNotMatch(JSON.stringify(failed.controller.store.getSnapshot()), /PRIVATE_PROVIDER_KEY/u);
  failed.controller.dispose();
});

test("resident native mode and preset events refresh the menu without loading history or applying profiles", async () => {
  let active = false, reads = 0;
  const f = fixture({ describeSession: async (id) => { reads++; return success({ ...session(id), deepwork: { active, explicit: true, locked: false, revision: active ? otherRevision : revision } }); } });
  f.controller.setSession("observed-mode"); await settle(f.controller);
  const native = createSession(SessionId("observed-mode"));
  let window: SessionEventWindow = { entries: [], revision: 0, hasMore: false, change: { kind: "replace", entries: [] } };
  let notify = () => {};
  f.controller.attachModelEventSource("observed-mode", { getSnapshot: () => window, subscribe: (listener) => { notify = listener; return () => { notify = () => {}; }; } });
  const emit = (event: ReturnType<typeof native.append>) => {
    const row = { type: "event" as const, event };
    window = { ...window, entries: [...window.entries, row], revision: window.revision + 1, change: { kind: "append", entries: [row] } };
    notify();
  };
  active = true; emit(native.append("deepwork/mode", { active: true })); await settle(f.controller);
  assert.equal(f.controller.store.getSnapshot().session!.deepwork!.active, true); assert.equal(reads, 2);
  notify(); await settle(f.controller); assert.equal(reads, 2, "identical observed metadata does not loop-refresh");
  active = false; emit(native.append("agent-preset/selected", { agentPreset: "minimal" })); await settle(f.controller);
  assert.equal(f.controller.store.getSnapshot().session!.deepwork!.active, false); assert.equal(reads, 3);
  assert.deepEqual(f.selections, []); f.controller.dispose();
});

test("mode/preset events during an older in-flight read coalesce one follow-up read instead of leaving stale mode", async () => {
  const oldRead = deferred<RemoteResult<SessionProfileSnapshot>>(); let reads = 0;
  const mode = (active: boolean) => ({ active, explicit: active, locked: false, revision: active ? otherRevision : revision });
  const f = fixture({ describeSession: async (id) => { reads++; return reads === 1 ? oldRead.promise : success({ ...session(id), deepwork: mode(true) }); } });
  f.controller.setSession("mode-inflight");
  const native = createSession(SessionId("mode-inflight"));
  let window: SessionEventWindow = { entries: [], revision: 0, hasMore: false, change: { kind: "replace", entries: [] } };
  let notify = () => {};
  f.controller.attachModelEventSource("mode-inflight", { getSnapshot: () => window, subscribe: (listener) => { notify = listener; return () => {}; } });
  const rows = [native.append("deepwork/mode", { active: true }), native.append("agent-preset/selected", { agentPreset: "minimal" })].map(event => ({ type: "event" as const, event }));
  window = { ...window, entries: rows, revision: 1, change: { kind: "append", entries: rows } }; notify(); notify();
  assert.equal(reads, 1);
  oldRead.resolve(success({ ...session("mode-inflight"), deepwork: mode(false) })); await settle(f.controller);
  assert.equal(reads, 2); assert.equal(f.controller.store.getSnapshot().session!.deepwork!.active, true);
  assert.deepEqual(f.selections, []); f.controller.dispose();
});

test("native model selection failure preserves the accepted profile and reports partial success without rollback", async () => {
  const f = fixture({ selectSession: async (id) => success(appliedWithModel(id)) });
  let calls = 0;
  f.controller.attachModelSelector({ selectModel: async () => { calls++; throw new Error("Do not expose private provider details"); } });
  await f.controller.refresh(); f.controller.setSession("model-failed"); await settle(f.controller);
  f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession({ useProfileModel: true });
  const state = f.controller.store.getSnapshot();
  assert.equal(calls, 1); assert.equal(state.session!.selection.selectedId, "p"); assert.equal(state.session!.admissionEpoch, "epoch-2");
  assert.equal(state.sessionNotice, null); assert.equal(state.sessionIssue!.source, "profile-model"); assert.equal(state.sessionIssue!.code, "model-selection-failed");
  assert.equal(state.sessionIssue!.message, undefined);
  assert.equal(state.snapshot!.selectedId, null);
  const component = await nativeHeaderComponent();
  assert.ok(menuFeedback(headerTree(component, f.controller)).length > 0);
  f.controller.dispose();
});

test("explicit missing profile model preserves current native model and reports the committed profile honestly", async () => {
  const f = fixture(); let calls = 0;
  f.controller.attachModelSelector({ selectModel: async (request) => { calls++; return success({ selected: request }); } });
  await f.controller.refresh(); f.controller.setSession("no-profile-main"); await settle(f.controller);
  f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession({ useProfileModel: true });
  assert.equal(calls, 0); assert.equal(f.controller.store.getSnapshot().session!.selection.selectedId, "p");
  assert.equal(f.controller.store.getSnapshot().sessionIssue!.code, "model-unconfigured");
  assert.equal(f.controller.store.getSnapshot().sessionNotice, null);
  f.controller.dispose();
});

test("pending profile-model dispatch is fenced by selector, view, disposal, native model intent and observation changes", async () => {
  type Row = { name: string; before?: (f: ReturnType<typeof fixture>) => void;
    during: (f: ReturnType<typeof fixture>, selectModel: (request: SessionSelectModelRequest) => Promise<RemoteResult<{ selected: SessionSelectModelRequest }>>) => void | Promise<void>;
    code?: string; view?: string };
  const rows: Row[] = [
    { name: "selector replaced", code: "model-service-unavailable", during: (f, selectModel) => { f.controller.attachModelSelector(null); f.controller.attachModelSelector({ selectModel }); } },
    { name: "view switched", view: "new-native", during: async f => { f.controller.setSession("new-native"); await settle(f.controller); } },
    { name: "disposed", during: f => f.controller.dispose() },
    { name: "native model choice changed", code: "model-choice-changed",
      during: f => f.modelObservation.change({ lastUsed: null, next: { provider: "native-manual", model: "manual-tab-later" } }) },
    { name: "same-value projection invalidated", code: "model-choice-changed", during: f => f.modelObservation.invalidate() },
    { name: "pending projection frame", code: "model-choice-changed",
      during: f => f.modelObservation.change({ lastUsed: { provider: "native", model: "current-native" }, next: { provider: "pending-native", model: "pending-model-choice" } }, false) },
    { name: "observation missing", code: "model-observation-unavailable", before: f => f.controller.attachModelSelectionSource(null, null), during: () => {} },
    { name: "observation withdrawn", code: "model-observation-unavailable", during: f => f.controller.attachModelSelectionSource(null, null) }
  ];
  for (const row of rows) {
    const accepted = deferred<RemoteResult<SessionProfileSnapshot>>(); let calls = 0;
    const selectModel = async (request: SessionSelectModelRequest) => { calls++; return success({ selected: request }); };
    const f = fixture({ selectSession: async () => accepted.promise });
    f.controller.attachModelSelector({ selectModel });
    await f.controller.refresh(); f.controller.setSession("model-dispatch"); await settle(f.controller);
    row.before?.(f);
    f.controller.actions.chooseSessionProfile("p"); const applying = f.controller.actions.applySession({ useProfileModel: true });
    await row.during(f, selectModel);
    accepted.resolve(success(appliedWithModel("model-dispatch"))); await applying;
    assert.equal(calls, 0, row.name);
    if (row.view === undefined && row.name !== "disposed") {
      const state = f.controller.store.getSnapshot();
      assert.equal(state.session!.selection.selectedId, "p", row.name);
      assert.equal(state.sessionIssue?.code, row.code, row.name);
    }
    f.controller.dispose();
  }
});

test("later native Models-tab selection wins because explicit profile action never echoes or reselects a model", async () => {
  const calls: SessionSelectModelRequest[] = []; let nativeModel = "previous-native";
  const selector = { selectModel: async (request: SessionSelectModelRequest) => { calls.push(request); nativeModel = request.model; return success({ selected: request }); } };
  const f = fixture({ selectSession: async (id) => success(appliedWithModel(id)) }); f.controller.attachModelSelector(selector);
  await f.controller.refresh(); f.controller.setSession("manual-later"); await settle(f.controller);
  f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession({ useProfileModel: true });
  assert.equal(nativeModel, "profile-main");
  await selector.selectModel({ sessionId: "manual-later" as SessionSelectModelRequest["sessionId"], provider: "native-manual", model: "manual-tab-later" });
  await f.controller.actions.refreshSession(); await f.controller.actions.refreshCatalog();
  assert.equal(nativeModel, "manual-tab-later"); assert.equal(calls.length, 2);
  assert.equal("selectedModel" in f.controller.store.getSnapshot(), false, "native projections, not a local model echo, own the picker");
  f.controller.dispose();
});

test("a switched view never receives the old session's delayed read or apply response, and disposal fences retained actions", async () => {
  for (const pending of ["read", "apply"] as const) {
    const old = deferred<RemoteResult<SessionProfileSnapshot>>();
    const f = fixture({
      describeSession: async id => pending === "read" && id === "native-old" ? old.promise : success(session(id)),
      selectSession: async () => pending === "apply" ? old.promise : success(session("unused")),
    });
    await f.controller.refresh(); f.controller.setSession("native-old");
    if (pending === "apply") { await settle(f.controller); f.controller.actions.chooseSessionProfile("p"); void f.controller.actions.applySession(); }
    f.controller.setSession("native-new"); await settle(f.controller);
    old.resolve(pending === "read" ? success(session("native-old", "stale-epoch"))
      : success({ ...session("native-old", "old-new-epoch"), scope: "session-override", selection: { selectedId: "p", appliedRevision: revision, selectionRevision: otherRevision } }));
    await setImmediate();
    const state = f.controller.store.getSnapshot();
    assert.equal(state.session!.sessionId, "native-new"); assert.equal(state.session!.admissionEpoch, "epoch-1");
    assert.equal(state.sessionNotice, null); assert.equal(state.snapshot!.selectedId, null);
    f.controller.dispose();
    f.controller.setSession("other"); f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.refreshSession(); await f.controller.actions.applySession();
    assert.equal(f.controller.store.getSnapshot(), state);
  }
});

test("native catalog withdrawal fences delayed catalog results without rewriting a manual draft", async () => {
  const catalog = deferred<RemoteResult<ModelCatalog>>();
  const f = fixture(); await f.controller.refresh(); await f.controller.open("p");
  f.controller.attachCatalog({ catalog: async () => catalog.promise });
  f.controller.attachCatalog(null);
  catalog.resolve(success({ default: { provider: "unexpected", model: "unexpected" }, routableProviders: [], groups: [], failures: [] }));
  await setImmediate();
  const state = f.controller.store.getSnapshot();
  assert.equal(state.catalog, null); assert.equal(state.catalogUnavailable, true); assert.equal(state.catalogBusy, false);
  assert.equal(state.editor!.content, content); assert.equal(state.dirty, false);
  f.controller.dispose();
});

test("session conflicts, busy sessions, invalid form fields and dirty drafts refuse commit without losing state", async () => {
  const f = fixture({ selectSession: async () => ({ ok: false, error: new RemoteError("dsmm-profiles/refused", "refused", { code: "conflict", message: "Session epoch changed" }) }) });
  await f.controller.refresh(); await f.controller.open("p"); f.controller.setSession("native-root"); await settle(f.controller);
  f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession();
  assert.equal(f.controller.store.getSnapshot().sessionIssue!.code, "conflict");
  assert.equal(f.controller.store.getSnapshot().session!.selection.selectedId, null);
  f.controller.actions.setFieldInvalid("maxRetries", true); await f.controller.actions.save();
  assert.equal(f.calls.includes("save"), false);
  f.controller.actions.editPath(["label"], "Draft");
  const dirty = f.controller.store.getSnapshot().editor!.content;
  assert.equal(parse(dirty).label, "Draft");
  await f.controller.actions.applySession();
  assert.equal(f.controller.store.getSnapshot().editor!.content, dirty);
  f.controller.dispose();
});

test("saved profile state uses recorded source version and keeps missing source metadata explicitly unknown", async () => {
  const component = await nativeHeaderComponent("ProfilesSection");
  const observed = "stat-v1-123456789-123456790", changed = "stat-v1-123456791-123456792";
  let sourceRevision: string | undefined = observed;
  const f = fixture({ describe: async () => success({ ...snapshot, profiles: [{ id: "p", revision: observed }], selectedId: "p", appliedRevision: snapshotId, selectionRevision: changed, ...(sourceRevision === undefined ? {} : { sourceRevision }) }),
    read: async id => success({ id, content, revision: observed }) });
  try {
    await f.controller.refresh(); await f.controller.open("p");
    const status = () => elements(headerTree(component, f.controller)).find(node => node.props["data-dsmm-editor-state"] !== undefined)!.props.children;
    assert.equal(status(), en.savedApplied);
    sourceRevision = changed; await f.controller.refresh(); assert.equal(status(), en.savedNotApplied);
    sourceRevision = undefined; await f.controller.refresh(); assert.equal(status(), en.savedRelationshipUnknown);
    assert.equal(f.calls.includes("select"), false); assert.equal(f.controller.store.getSnapshot().dirty, false);
  } finally { f.controller.dispose(); }
});

test("new-session page selects the retained native blank's profile and baseline with sidecar CAS, not future-default or model writes", async () => {
  const component = await nativeHeaderComponent(), scope = await nativeHeaderComponent("SessionScope");
  const future = { selectedId: "p", appliedRevision: revision, sourceRevision: revision, selectionRevision: revision };
  let accepted: SessionProfileSnapshot = { ...session("native-workspace-blank"), switchAllowed: false,
    admittedSelection: future, globalDefault: future };
  const selections: SessionProfileSelectRequest[] = [];
  const f = fixture({ describe: async () => success({ ...snapshot, ...future, profiles: [...snapshot.profiles, { id: "q", label: "Q", revision: otherRevision }] }),
    describeSession: async () => success(accepted), selectSession: async (id, request) => {
      selections.push(request);
      const selection = appliedSelection(request);
      accepted = { ...accepted, selection, admittedSelection: selection, admissionEpoch: `epoch-${selections.length + 1}`, scope: request.id === null ? "deployment-baseline" : "session-override" };
      return success(accepted);
    } });
  let models = 0;
  f.controller.attachModelSelector({ selectModel: async request => { models++; return success({ selected: request }); } });
  try {
    await f.controller.refresh();
    const sessionless = headerMenu(headerTree(component, f.controller));
    assert.equal(menuRowDisabled(headerTree(component, f.controller), "q"), true);
    sessionless.props.onSelect("q");
    assert.equal(selections.length, 0);
    // Native workspace navigation owns create/retain and the composer. DSMM
    // receives its real identity and never creates a substitute session.
    f.controller.setSession(accepted.sessionId); await settle(f.controller);
    assert.equal(selectedProfileId(headerTree(component, f.controller)), "p");
    assert.equal(elements(headerTree(scope, f.controller)).find(node => node.type === "select")!.props.value, "p");
    sessionless.props.onSelect("q"); assert.equal(selections.length, 0, "retained sessionless callbacks cannot act on a new binding");
    const menu = headerMenu(headerTree(component, f.controller));
    menu.props.onClose(); assert.equal(selections.length, 0, "dismissing the menu does not apply a choice");
    menu.props.onSelect("q"); await settle(f.controller);
    assert.equal(selections[0]!.expectedSelectionRevision, "absent", "admitted future-default revision is not session sidecar CAS");
    assert.equal(selectedProfileId(headerTree(component, f.controller)), "q");
    headerMenu(headerTree(component, f.controller)).props.onSelect(""); await settle(f.controller);
    assert.equal(selections[1]!.id, null); assert.equal(selections[1]!.expectedRevision, undefined);
    assert.equal(selections[1]!.expectedSelectionRevision, otherRevision);
    assert.equal(selectedProfileId(headerTree(component, f.controller)), "");
    assert.equal(f.controller.store.getSnapshot().snapshot!.selectedId, "p");
    assert.equal(f.calls.includes("select"), false); assert.equal(models, 0);
  } finally { f.controller.dispose(); }
});

async function nativeComposerBlocks(): Promise<ComposerBlocks> {
  const compiled = await build({ entryPoints: [sourceRequire.resolve("@deepseek-ai/dsh-client-ui-conversation/src/client/input/blocks.ts")],
    write: false, platform: "node", format: "cjs" });
  const module = { exports: {} as { ComposerBlockRegistry: new () => ComposerBlocks } };
  runInThisContext(`(function(require,module,exports){${compiled.outputFiles[0].text}\n})`)(sourceRequire, module, module.exports);
  return new module.exports.ComposerBlockRegistry();
}

test("native composer block is acquired before profile RPC and released only from its exact owned seat", async () => {
  for (const boundary of ["accepted", "navigation", "dispose", "withdrawal", "foreign", "forget"] as const) {
    const pending = deferred<RemoteResult<SessionProfileSnapshot>>(), blocks = await nativeComposerBlocks();
    const id = SessionId(`blank-block-${boundary}`);
    const f = fixture({ selectSession: async () => { assert.ok(blocks.storeFor(id).getSnapshot()); return pending.promise; } });
    try {
      await f.controller.refresh(); f.controller.setSession(id); await settle(f.controller);
      f.controller.attachComposerBlocks(blocks, () => en.sessionSelectionBlock);
      f.controller.actions.chooseSessionProfile("p"); const applying = f.controller.actions.applySession();
      const owned = blocks.storeFor(id).getSnapshot(); assert.ok(owned);
      const foreign = { reason: "Native model unavailable" };
      if (boundary === "navigation") f.controller.setSession("another-root");
      if (boundary === "dispose") f.controller.dispose();
      if (boundary === "withdrawal") f.controller.attachComposerBlocks(null);
      if (boundary === "foreign") blocks.set(id, foreign);
      if (boundary === "forget") { blocks.forget(id); blocks.set(id, foreign); }
      pending.resolve(success(appliedWithModel(id))); await applying;
      assert.equal(blocks.storeFor(id).getSnapshot(), boundary === "foreign" || boundary === "forget" ? foreign : undefined);
    } finally { f.controller.dispose(); }
  }
  const blocks = await nativeComposerBlocks(), id = SessionId("blank-existing-block"), foreign = { reason: en.sessionSelectionBlock };
  blocks.set(id, foreign);
  const f = fixture();
  try {
    await f.controller.refresh(); f.controller.setSession(id); await settle(f.controller);
    f.controller.attachComposerBlocks(blocks, () => en.sessionSelectionBlock);
    f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession();
    f.controller.dispose();
    assert.equal(blocks.storeFor(id).getSnapshot(), foreign, "even equal reason text cannot confer ownership of an existing native block");
  } finally { f.controller.dispose(); }
});

test("an unconfirmed profile result requires a successful reread, never automatic retry", async () => {
  const component = await nativeHeaderComponent();
  for (const refusal of ["transport", "cancelled"] as const) {
    const blocks = await nativeComposerBlocks(), id = SessionId(`blank-unconfirmed-${refusal}`);
    let writes = 0, unreadable = false;
    const f = fixture({ selectSession: async () => { writes++; return refusal === "transport"
      ? { ok: false, error: new RemoteError("gateway/cancelled", "lost reply", {}) }
      : { ok: false, error: new RemoteError("dsmm-profiles/refused", "cancelled", { code: "cancelled", message: "cancelled" }) }; },
      describeSession: async () => unreadable ? { ok: false, error: new RemoteError("gateway/cancelled", "read unavailable", {}) } : success(session(id)) });
    try {
      await f.controller.refresh(); f.controller.setSession(id); await settle(f.controller);
      f.controller.attachComposerBlocks(blocks, () => en.sessionSelectionBlock);
      f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession();
      assert.equal(f.controller.store.getSnapshot().sessionUnconfirmed, true);
      assert.equal(menuRowDisabled(headerTree(component, f.controller), "p"), true);
      assert.equal(menuFeedback(headerTree(component, f.controller)), en.sessionUnconfirmedRefresh);
      await f.controller.actions.applySession(); await f.controller.actions.resetSession(); assert.equal(writes, 1);
      unreadable = true; await f.controller.refreshSession();
      assert.ok(blocks.storeFor(id).getSnapshot()); assert.equal(f.controller.store.getSnapshot().sessionUnconfirmed, true);
      unreadable = false; await f.controller.refreshSession();
      assert.equal(blocks.storeFor(id).getSnapshot(), undefined); assert.equal(f.controller.store.getSnapshot().sessionUnconfirmed, false);
      assert.equal(writes, 1);
    } finally { f.controller.dispose(); }
  }
});

test("a native composer notification that changes the current view prevents dispatch of the old selection", async () => {
  const blocks = await nativeComposerBlocks(), id = SessionId("blank-reentrant-navigation"), f = fixture();
  try {
    await f.controller.refresh(); f.controller.setSession(id); await settle(f.controller);
    f.controller.attachComposerBlocks(blocks, () => en.sessionSelectionBlock);
    const stop = blocks.storeFor(id).subscribe(() => { if (blocks.storeFor(id).getSnapshot() !== undefined) f.controller.setSession(null); });
    f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession(); stop();
    assert.equal(f.selections.length, 0); assert.equal(f.controller.store.getSnapshot().currentSessionId, null);
    assert.equal(blocks.storeFor(id).getSnapshot(), undefined);
  } finally { f.controller.dispose(); }
});

test("committed refresh-required selection is visible as pending confirmation and cannot replay", async () => {
  const component = await nativeHeaderComponent(), blocks = await nativeComposerBlocks(), id = SessionId("blank-committed-refresh");
  let writes = 0, accepted = session(id);
  const f = fixture({ describeSession: async () => success(accepted), selectSession: async () => {
    writes++; accepted = { ...appliedWithModel(id), refreshRequired: true }; return success(accepted);
  } });
  try {
    await f.controller.refresh(); f.controller.setSession(id); await settle(f.controller);
    f.controller.attachComposerBlocks(blocks, () => en.sessionSelectionBlock);
    headerMenu(headerTree(component, f.controller)).props.onSelect("p"); await settle(f.controller);
    assert.equal(selectedProfileId(headerTree(component, f.controller)), "p");
    assert.equal(menuFeedback(headerTree(component, f.controller)), en.sessionCommittedRefresh);
    assert.equal(f.controller.store.getSnapshot().sessionNotice, null); assert.ok(blocks.storeFor(id).getSnapshot());
    await f.controller.actions.applySession(); await f.controller.actions.resetSession(); assert.equal(writes, 1);
    accepted = appliedWithModel(id); await f.controller.refreshSession();
    assert.equal(blocks.storeFor(id).getSnapshot(), undefined); assert.equal(writes, 1);
  } finally { f.controller.dispose(); }
});

test("connection generations and leave-return navigation invalidate retained menus and late selection replies", async () => {
  const component = await nativeHeaderComponent(), pending = deferred<RemoteResult<SessionProfileSnapshot>>();
  const connection = createSnapshotStore<ConnectionGeneration | undefined>({ id: 1, host: { home: "isolated" } });
  let writes = 0;
  const f = fixture({ selectSession: async () => { writes++; return pending.promise; } });
  try {
    f.controller.bindConnection(connection); await f.controller.refresh();
    f.controller.setSession("same-native-id"); await settle(f.controller);
    const old = headerMenu(headerTree(component, f.controller));
    f.controller.setSession(null); f.controller.setSession("same-native-id"); await settle(f.controller);
    old.props.onSelect("p"); assert.equal(writes, 0);
    const retained = headerMenu(headerTree(component, f.controller)); retained.props.onSelect("p");
    await f.controller.open("p"); // A pending selection cannot replace the editor.
    connection.set(undefined);
    await f.controller.actions.applySession(); retained.props.onSelect("p"); assert.equal(writes, 1);
    pending.resolve(success(appliedWithModel("same-native-id"))); await setImmediate();
    assert.equal(f.controller.store.getSnapshot().session, null); assert.equal(f.controller.store.getSnapshot().sessionNotice, null);
    connection.set({ id: 2, host: { home: "isolated" } }); await settle(f.controller);
    retained.props.onSelect("p"); assert.equal(writes, 1);
    assert.equal(f.controller.store.getSnapshot().session!.admissionEpoch, "epoch-1");
    await f.controller.open("p"); f.controller.actions.editPath(["label"], "Keep disconnected settings draft");
    const draft = f.controller.store.getSnapshot().editor!.content;
    connection.set(undefined); connection.set({ id: 3, host: { home: "isolated" } }); await settle(f.controller);
    assert.equal(f.controller.store.getSnapshot().editor!.content, draft); assert.equal(f.controller.store.getSnapshot().dirty, true);
  } finally { f.controller.dispose(); }
});

test("returning to a blank with an in-flight selection waits for completion and rereads rather than replaying", async () => {
  const component = await nativeHeaderComponent(), pending = deferred<RemoteResult<SessionProfileSnapshot>>();
  const blocks = await nativeComposerBlocks(), id = SessionId("blank-return-pending");
  let accepted = session(id), writes = 0, reads = 0;
  const f = fixture({ describeSession: async () => { reads++; return success(accepted); }, selectSession: async () => { writes++; return pending.promise; } });
  try {
    await f.controller.refresh(); f.controller.setSession(id); await settle(f.controller);
    f.controller.attachComposerBlocks(blocks, () => en.sessionSelectionBlock);
    f.controller.actions.chooseSessionProfile("p"); const applying = f.controller.actions.applySession();
    f.controller.setSession(null); f.controller.setSession(id); await settle(f.controller);
    assert.equal(f.controller.store.getSnapshot().sessionUnconfirmed, true);
    assert.equal(menuRowDisabled(headerTree(component, f.controller), "p"), true);
    assert.ok(blocks.storeFor(id).getSnapshot());
    await f.controller.actions.applySession(); assert.equal(writes, 1);
    accepted = appliedWithModel(id); pending.resolve(success(accepted)); await applying; await settle(f.controller);
    assert.equal(reads, 3); assert.equal(writes, 1);
    assert.equal(selectedProfileId(headerTree(component, f.controller)), "p");
    assert.equal(f.controller.store.getSnapshot().sessionUnconfirmed, false); assert.equal(blocks.storeFor(id).getSnapshot(), undefined);
  } finally { f.controller.dispose(); }
});

test("version presentation exposes metadata state while CAS keeps its actual observation token", () => {
  const observed = "stat-v1-123456789-123456790";
  assert.equal(configurationVersionState(observed), "versionObserved"); assert.equal(writableSelectionVersion(observed), true);
  assert.equal(configurationVersionState(revision), "versionObserved"); assert.equal(configurationVersionState("native-v1-17"), "versionObserved");
  assert.equal(configurationVersionState("absent"), "versionAbsent"); assert.equal(writableSelectionVersion("absent"), true);
  assert.equal(configurationVersionState(null), "versionUnknown"); assert.equal(configurationVersionState("unavailable"), "versionUnknown");
  assert.equal(configurationVersionState(snapshotId), "versionUnknown"); assert.equal(writableSelectionVersion(snapshotId), false); assert.equal(writableSelectionVersion("unavailable"), false);
});

test("committed session selection awaiting reread blocks profile and mode replay even with an observed stat version", async () => {
  const observed = "stat-v1-123456789-123456790";
  let refreshRequired = true, modeWrites = 0; const selections: SessionProfileSelectRequest[] = [];
  const frame = (id: string): SessionProfileSnapshot => ({ ...session(id, "c".repeat(64)),
    selection: { selectedId: "p", appliedRevision: snapshotId, selectionRevision: observed, sourceRevision: observed, ...(refreshRequired ? { refreshRequired: true } : {}) },
    deepwork: { active: false, explicit: false, locked: false, revision } });
  const f = fixture({ describe: async () => success({ ...snapshot, profiles: [{ id: "p", revision: observed }] }),
    describeSession: async id => success(frame(id)), selectSession: async (id, request) => { selections.push(request); return success(frame(id)); },
    selectMode: async (id, request) => { modeWrites++; return success({ ...frame(id), deepwork: { active: request.active, explicit: true, locked: false, revision: otherRevision } }); } });
  try {
    await f.controller.refresh(); f.controller.setSession("pending-selection"); await settle(f.controller);
    f.controller.actions.chooseSessionProfile("p"); await f.controller.actions.applySession(); await f.controller.actions.setDeepwork(true);
    assert.equal(selections.length, 0); assert.equal(modeWrites, 0);
    const component = await nativeHeaderComponent(); const tree = headerTree(component, f.controller);
    assert.equal(menuRowDisabled(tree, "p"), true); assert.equal(menuRowDisabled(tree, "@mode"), true);
    refreshRequired = false; await f.controller.refreshSession();
    refreshRequired = true; await f.controller.actions.applySession({ useProfileModel: true });
    assert.equal(selections.length, 1); assert.equal(f.controller.store.getSnapshot().sessionIssue, null); assert.equal(f.controller.store.getSnapshot().session?.selection.refreshRequired, true);
    await f.controller.actions.setDeepwork(true); assert.equal(modeWrites, 0);
    refreshRequired = false; await f.controller.refreshSession();
    await f.controller.actions.applySession(); await f.controller.actions.setDeepwork(true);
    assert.equal(selections.length, 2); assert.equal(selections[0]!.expectedRevision, observed); assert.equal(selections[0]!.expectedSelectionRevision, observed); assert.equal(modeWrites, 1);
  } finally { f.controller.dispose(); }
});

test("committed profile save with unavailable version requires explicit reread and cannot replay Save or Apply", async () => {
  let stored = content, storedRevision = revision, writes = 0;
  const f = fixture({ read: async id => success({ id, content: stored, revision: storedRevision }), save: async request => {
    writes++; stored = request.content; storedRevision = otherRevision;
    return success({ id: request.id, content: stored, revision: "unavailable", refreshRequired: true });
  } });
  try {
    await f.controller.refresh(); await f.controller.open("p"); f.controller.actions.editPath(["label"], "Committed source"); await f.controller.save();
    const accepted = f.controller.store.getSnapshot(); assert.equal(accepted.notice?.key, "saved"); assert.equal(accepted.dirty, false); assert.equal(accepted.editor?.refreshRequired, true);
    f.controller.actions.editPath(["label"], "Do not replay"); await f.controller.save(); await f.controller.apply();
    assert.equal(writes, 1); assert.equal(f.calls.includes("select"), false); assert.equal(f.controller.store.getSnapshot().editor?.content, stored);
    await f.controller.reload(); assert.equal(f.controller.store.getSnapshot().editor?.refreshRequired, undefined);
    await f.controller.apply(); assert.equal(f.calls.includes("select"), true); assert.equal(writes, 1);
  } finally { f.controller.dispose(); }
});

for (const recovery of ["correct", "discard"] as const) test(`future-default Apply blocks invalid numeric drafts despite clean JSONC until ${recovery}`, async () => {
  const component = await nativeHeaderComponent("ProfilesSection"), f = fixture();
  const path = ["settings", "roleRouting", "dsmm-planner", "rateLimit", "maxRetries"];
  const key = path.join(".");
  const applyButton = () => {
    const summary = elements(headerTree(component, f.controller)).find(node => node.props["data-dsmm-effective-summary"] === true);
    assert.ok(summary);
    const button = elements(summary).find(node => node.type === NativeProfileButton);
    assert.ok(button);
    return button;
  };
  try {
    await f.controller.refresh(); await f.controller.open("p");
    assert.equal(applyButton().props.disabled, false);
    assert.equal(structuredDocument(content)!.roleRouting["dsmm-planner"].rateLimit!.maxRetries, 0);
    f.controller.actions.setNumberDraft(key, { draft: "999", invalid: true, sourceValue: 0 });
    f.controller.actions.setFieldInvalid(key, true);
    f.controller.actions.editContent(content + "\n{ invalid");
    f.controller.actions.editContent(content);
    assert.equal(f.controller.store.getSnapshot().dirty, false);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [key]);
    const disabled = applyButton().props.disabled;
    await f.controller.actions.apply();
    assert.deepEqual({ disabled, requests: f.calls.filter(call => call === "select").length }, { disabled: true, requests: 0 });
    assert.equal(f.controller.store.getSnapshot().snapshot!.selectedId, null);
    assert.equal(f.controller.actions.getNumberDraft(key)?.draft, "999");

    if (recovery === "correct") {
      f.controller.actions.setNumberDraft(key, null);
      f.controller.actions.setFieldInvalid(key, false);
      f.controller.actions.editPath(path, 0);
    } else {
      f.controller.actions.discard();
      assert.equal(f.controller.store.getSnapshot().pendingEditor, "p");
      await f.controller.actions.discardAndOpen();
    }
    assert.equal(f.controller.store.getSnapshot().dirty, false);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, []);
    assert.equal(f.controller.actions.getNumberDraft(key), undefined);
    const recoveredButton = applyButton();
    assert.equal(recoveredButton.props.disabled, false);
    (recoveredButton.props.onClick as () => void)();
    await setImmediate();
    assert.equal(f.calls.filter(call => call === "select").length, 1);
    assert.equal(f.controller.store.getSnapshot().snapshot!.selectedId, "p");
  } finally { f.controller.dispose(); }
});

test("open, reload and discard protect unsaved state when dirty is false but invalidFields is non-empty", async () => {
  const f = fixture();
  try {
    await f.controller.refresh();
    await f.controller.open("p");
    const originalContent = f.controller.store.getSnapshot().editor!.content;
    assert.equal(f.controller.store.getSnapshot().dirty, false);
    assert.equal(f.controller.store.getSnapshot().invalidFields.length, 0);

    // Staging an invalid field marks field invalid
    f.controller.actions.setFieldInvalid("rateLimit:reviewer:maxRetries", true);
    // Even if content is edited back to equal the accepted content making dirty false:
    f.controller.actions.editContent(originalContent);
    assert.equal(f.controller.store.getSnapshot().dirty, false);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, ["rateLimit:reviewer:maxRetries"]);

    // Attempting to open another profile must not silently discard the invalid draft
    await f.controller.open("p2");
    assert.equal(f.controller.store.getSnapshot().pendingEditor, "p2");
    assert.equal(f.controller.store.getSnapshot().editor?.id, "p");

    // Cancelling discard clears pendingEditor
    f.controller.actions.cancelDiscard();
    assert.equal(f.controller.store.getSnapshot().pendingEditor, null);

    // Reload also prompts when invalidFields is non-empty
    await f.controller.reload();
    assert.equal(f.controller.store.getSnapshot().pendingEditor, "p");
    f.controller.actions.cancelDiscard();
    assert.equal(f.controller.store.getSnapshot().pendingEditor, null);

    // Discard action directly prompts
    f.controller.actions.discard();
    assert.equal(f.controller.store.getSnapshot().pendingEditor, "p");

    // Discard and open clears invalidFields and resets
    await f.controller.actions.discardAndOpen();
    assert.equal(f.controller.store.getSnapshot().pendingEditor, null);
    assert.equal(f.controller.store.getSnapshot().invalidFields.length, 0);
  } finally { f.controller.dispose(); }
});

test("git write guard edits keep the explicit scope when the guard is switched off, and scope edits can inherit", async () => {
  const f = fixture();
  try {
    await f.controller.refresh();
    await f.controller.open("p");

    f.controller.actions.editPath(["settings", "guards", "gitWriteGuard"], "deny");
    let doc = structuredDocument(f.controller.store.getSnapshot().editor!.content);
    assert.equal(doc?.guards?.gitWriteGuard, "deny");

    f.controller.actions.editPath(["settings", "guards", "gitWriteScope"], "high-risk");
    doc = structuredDocument(f.controller.store.getSnapshot().editor!.content);
    assert.equal(doc?.guards?.gitWriteScope, "high-risk");

    f.controller.actions.editPath(["settings", "guards", "gitWriteGuard"], "off");
    doc = structuredDocument(f.controller.store.getSnapshot().editor!.content);
    assert.equal(doc?.guards?.gitWriteGuard, "off");
    assert.equal(doc?.guards?.gitWriteScope, "high-risk");

    f.controller.actions.editPath(["settings", "guards", "gitWriteScope"], undefined);
    doc = structuredDocument(f.controller.store.getSnapshot().editor!.content);
    assert.equal(doc?.guards?.gitWriteScope, undefined);
  } finally { f.controller.dispose(); }
});

test("discardAndOpen preserves invalidFields and dirty draft when read fails", async () => {
  let shouldFail = false;
  const f = fixture({
    read: async (id) => {
      if (shouldFail) {
        return { ok: false, error: new RemoteError("gateway/bad-request", "Network failure", {}) };
      }
      return { ok: true, value: { id, content, revision: "rev-1", warnings: [] } };
    },
  });
  try {
    await f.controller.refresh();
    await f.controller.open("p");
    f.controller.actions.setFieldInvalid("rateLimit:reviewer:maxRetries", true);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, ["rateLimit:reviewer:maxRetries"]);
    const dirtyContent = f.controller.store.getSnapshot().editor!.content + "// my dirty edit";
    f.controller.actions.editContent(dirtyContent);
    assert.equal(f.controller.store.getSnapshot().dirty, true);

    // Trigger discard prompt
    f.controller.actions.discard();
    assert.equal(f.controller.store.getSnapshot().pendingEditor, "p");

    // Make read fail
    shouldFail = true;
    await f.controller.actions.discardAndOpen();

    // After failed read, pendingEditor is cleared, but invalidFields is NOT cleared
    assert.equal(f.controller.store.getSnapshot().pendingEditor, null);
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, ["rateLimit:reviewer:maxRetries"]);
    // Draft content and dirty flag are preserved
    assert.equal(f.controller.store.getSnapshot().editor?.content, dirtyContent);
    assert.equal(f.controller.store.getSnapshot().dirty, true);
    // Issue is reported from failed read
    assert.equal(f.controller.store.getSnapshot().issue?.kind, "transport");
  } finally { f.controller.dispose(); }
});

test("stale in-flight discard read cannot overwrite newer draft after connection reset", async () => {
  let finishOldRead!: (value: unknown) => void;
  const oldReadPromise = new Promise((resolve) => { finishOldRead = resolve; });
  let readCount = 0;

  const f = fixture({
    read: async (id) => {
      readCount++;
      if (readCount === 1) {
        return { ok: true, value: { id: "p", content, revision: "rev-p", warnings: [] } };
      }
      // Second read (from discard) hangs until we release it
      return oldReadPromise as Promise<any>;
    },
    save: async (request) => {
      if (request.id === "INVALID") {
        return {
          ok: false,
          error: new RemoteError("dsmm-profiles/refused", "Validation failed", {
            code: "validation",
            message: "Invalid ID",
            field: "id",
          }),
        };
      }
      return { ok: true, value: { id: request.id, content: request.content, revision: "rev-new", warnings: [] } };
    },
  });

  try {
    const connection = createSnapshotStore<ConnectionGeneration | undefined>({ id: 1, host: { home: "isolated" } });
    f.controller.bindConnection(connection);
    await f.controller.refresh();
    await f.controller.open("p");
    f.controller.actions.editContent(content + "// draft for p\n");
    assert.equal(f.controller.store.getSnapshot().dirty, true);

    // Trigger discard of p
    f.controller.actions.discard();
    assert.equal(f.controller.store.getSnapshot().pendingEditor, "p");

    // Start discardAndOpen - its read will hang in oldReadPromise
    const discardPromise = f.controller.actions.discardAndOpen();

    // Now connection resets/replaces, invalidating the in-flight read's generation and freeing busy
    connection.set({ id: 2, host: { home: "isolated" } });
    while (f.controller.store.getSnapshot().busy !== null) await setImmediate();

    // User creates a new profile with an invalid ID and saves it
    await f.controller.actions.create();
    await f.controller.actions.discardAndOpen();
    f.controller.actions.editId("INVALID");
    await f.controller.actions.save();

    // Verify current state is the new draft with validation issue on id
    assert.equal(f.controller.store.getSnapshot().editor?.id, "INVALID");
    assert.equal(f.controller.store.getSnapshot().issue?.field, "id");
    assert.equal(f.controller.store.getSnapshot().issue?.code, "validation");

    // NOW release the old discard read
    finishOldRead({ ok: true, value: { id: "p", content: content + "// old accepted\n", revision: "rev-old", warnings: [] } });
    await discardPromise;

    // The new editor, its content, and its issue must NOT be overwritten by the old read response
    assert.equal(f.controller.store.getSnapshot().editor?.id, "INVALID");
    assert.equal(f.controller.store.getSnapshot().issue?.field, "id");
    assert.equal(f.controller.store.getSnapshot().issue?.code, "validation");
  } finally { f.controller.dispose(); }
});

test("two controller instances isolate numberDrafts and invalidFields (clean B does not clear A)", async () => {
  const fA = fixture();
  const fB = fixture();
  try {
    await fA.controller.refresh();
    await fA.controller.open("p");
    await fB.controller.refresh();
    await fB.controller.open("p");

    const key = "settings.roleRouting.dsmm-builder.rateLimit.maxRetries";
    // Controller A records invalid draft
    fA.controller.actions.setNumberDraft(key, { draft: "999", invalid: true, sourceValue: 0 });
    fA.controller.actions.setFieldInvalid(key, true);

    assert.deepEqual(fA.controller.store.getSnapshot().invalidFields, [key]);
    assert.deepEqual(fA.controller.actions.getNumberDraft(key), { draft: "999", invalid: true, sourceValue: 0 });

    // Controller B is clean and has no drafts or invalidFields
    assert.deepEqual(fB.controller.store.getSnapshot().invalidFields, []);
    assert.equal(fB.controller.actions.getNumberDraft(key), undefined);

    // Controller B performing actions does not clear Controller A's state
    fB.controller.actions.setFieldInvalid(key, false);
    fB.controller.actions.setNumberDraft(key, null);

    assert.deepEqual(fA.controller.store.getSnapshot().invalidFields, [key]);
    assert.deepEqual(fA.controller.actions.getNumberDraft(key), { draft: "999", invalid: true, sourceValue: 0 });

    // When Controller A successfully accepts, its drafts are cleared
    await fA.controller.actions.discard();
    await fA.controller.actions.discardAndOpen();
    assert.equal(fA.controller.store.getSnapshot().invalidFields.length, 0);
    assert.equal(fA.controller.actions.getNumberDraft(key), undefined);
  } finally {
    fA.controller.dispose();
    fB.controller.dispose();
  }
});

test("unmounted numeric drafts synchronize changed source paths and preserve unrelated invalid fields", async () => {
  const f = fixture();
  try {
    await f.controller.refresh();
    await f.controller.open("p");
    const key = "settings.roleRouting.dsmm-builder.rateLimit.maxRetries";
    const otherKey = "settings.runtimePolicy.rateLimit.maxRetries";
    f.controller.actions.editPath(["settings", "roleRouting", "dsmm-builder", "rateLimit", "maxRetries"], 0);
    const validContent = f.controller.store.getSnapshot().editor!.content;
    f.controller.actions.setNumberDraft(key, { draft: "999", invalid: true, sourceValue: 0 });
    f.controller.actions.setFieldInvalid(key, true);
    f.controller.actions.setNumberDraft(otherKey, { draft: "999", invalid: true, sourceValue: undefined });
    f.controller.actions.setFieldInvalid(otherKey, true);
    f.controller.actions.setFieldInvalid("unrelated-route", true);
    assert.equal(f.controller.actions.getNumberDraft(key)?.draft, "999");
    f.controller.actions.editContent(validContent + "{ invalid");
    f.controller.actions.editContent(validContent);
    assert.equal(f.controller.actions.getNumberDraft(key)?.draft, "999");
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [key, otherKey, "unrelated-route"]);
    await f.controller.save();
    assert.equal(f.calls.includes("save"), false);

    const newContent = editCurrentPath(validContent, ["settings", "roleRouting", "dsmm-builder", "rateLimit", "maxRetries"], 3);
    assert.ok(newContent);
    f.controller.actions.editContent(newContent);

    assert.equal(f.controller.actions.getNumberDraft(key), undefined);
    assert.equal(f.controller.actions.getNumberDraft(otherKey)?.draft, "999");
    assert.deepEqual(f.controller.store.getSnapshot().invalidFields, [otherKey, "unrelated-route"]);
    await f.controller.save();
    assert.equal(f.calls.includes("save"), false);

    f.controller.actions.setFieldInvalid("unrelated-route", false);
    f.controller.actions.editPath(["settings", "runtimePolicy", "rateLimit", "maxRetries"], 2);
    assert.equal(f.controller.store.getSnapshot().invalidFields.length, 0);
    await f.controller.save();
    assert.equal(f.calls.filter(call => call === "save").length, 1);
  } finally {
    f.controller.dispose();
  }
});

test("header menu integrates per-session native subagent routing controls with selectedIds and stale-view guards", async () => {
  const component = await nativeHeaderComponent();
  const f = fixture();
  const calls: string[] = [];
  const makeRoutingState = (overrides: Partial<SubagentRoutingViewSnapshot> = {}): SubagentRoutingViewSnapshot => ({
    snapshot: {
      profiles: [{ id: "r1", label: "Fast Routing", revision }, { id: "r2", label: "Heavy Routing", revision: otherRevision }],
      selectedId: "r1",
      appliedRevision: revision,
      selectionRevision: revision,
      routingEnabled: true,
      orchestratorEnabled: true,
      encourageSubagent: false,
      encouragementPolicy: "standard",
    },
    editor: null,
    dirty: false,
    busy: null,
    issue: null,
    notice: null,
    pendingEditor: null,
    catalog: null,
    catalogBusy: false,
    catalogUnavailable: false,
    editorEpoch: 0,
    currentSessionId: "routing-session",
    session: {
      sessionId: "routing-session",
      enabled: true,
      enabledOverride: null,
      defaultEnabled: true,
      profileId: "r1",
      profileLabel: "Fast Routing",
      appliedRevision: revision,
      profileScope: "inherit",
      defaultProfileId: "r1",
      encourageSubagent: false,
      encouragementPolicy: "standard",
      encouragementPolicyOverride: null,
      inheritedEncouragementPolicy: "standard",
      revision: "routing-rev-1",
      canModify: true,
    },
    sessionBusy: null,
    sessionIssue: null,
    sessionViewEpoch: 1,
    ...overrides,
  });

  try {
    await f.controller.refresh();
    f.controller.setSession("routing-session");
    await settle(f.controller);

    let liveRouting: SubagentRoutingViewSnapshot | null = makeRoutingState();
    const render = (state: SubagentRoutingViewSnapshot | null = liveRouting) => component({
      ...f.controller.actions,
      readProfileView: f.controller.store.getSnapshot,
      useProfiles: select => select(f.controller.store.getSnapshot()),
      useRouting: select => select(state),
      readRoutingView: () => liveRouting,
      setRoutingEnabled: async enabled => { calls.push(`enabled:${String(enabled)}`); },
      setRoutingPolicy: async policy => { calls.push(`policy:${String(policy)}`); },
      setRoutingProfile: async (scope, profileId) => { calls.push(`profile:${scope}:${profileId ?? ""}`); },
      refreshRouting: async () => { calls.push("refreshRouting"); },
      t: translate,
    });

    const tree = render();
    const nodes = elements(tree);
    assert.equal(nodes.some(node => ["label", "select", "p", "details", "summary"].includes(String(node.type))), false);
    const trigger = nodes.find(node => node.type === NativeProfileButton);
    assert.ok(trigger);
    assert.equal(trigger.props.children, undefined);
    assert.equal(trigger.props["aria-label"], en.headerProfileLabel);
    assert.equal(trigger.props["data-active-dot"], undefined);

    const menu = headerMenu(tree);
    assert.equal(selectedProfileId(tree), "__dsmm_captured_default__");
    assert.deepEqual(selectedRoutingIds(tree), ["@routing-policy:inherit", "@routing-profile:inherit"]);
    assert.ok(findMenuEntry(tree, "@routing-toggle"));
    assert.equal(findMenuEntry(tree, "@routing-toggle-inherit"), undefined);
    assert.ok(findMenuEntry(tree, "@routing-policy:inherit"));
    assert.ok(findMenuEntry(tree, "@routing-policy:standard"));
    assert.ok(findMenuEntry(tree, "@routing-policy:all"));
    assert.ok(findMenuEntry(tree, "@routing-policy:starred-only"));
    assert.ok(findMenuEntry(tree, "@routing-profile:r1"));
    assert.ok(findMenuEntry(tree, "@routing-profile:r2"));
    assert.equal(menuRowDisabled(tree, "@routing-toggle"), false);
    assert.equal(menuRowDisabled(tree, "@routing-policy:starred-only"), false);
    assert.equal(menuRowDisabled(tree, "@routing-profile:r2"), false);
    assert.equal(findMenuEntry(tree, "@status-refresh"), undefined);
    const routingStatusRow = findMenuEntry(tree, "@status-routing");
    assert.ok(routingStatusRow && "text" in routingStatusRow && routingStatusRow.text.includes("Fast Routing") && routingStatusRow.text.includes(en.headerRoutingPolicyStandard));

    menu.props.onSelect("@routing-toggle");
    menu.props.onSelect("@routing-policy:starred-only");
    menu.props.onSelect("@routing-policy:all");
    menu.props.onSelect("@routing-policy:standard");
    menu.props.onSelect("@routing-policy:inherit");
    menu.props.onSelect("@routing-profile:r2");
    menu.props.onSelect("@routing-profile:none");
    menu.props.onSelect("@routing-profile:inherit");
    menu.props.onSelect("@refresh");
    assert.deepEqual(calls, [
      "enabled:false",
      "policy:starred-only",
      "policy:all",
      "policy:standard",
      "policy:null",
      "profile:selected:r2",
      "profile:none:",
      "profile:inherit:",
      "refreshRouting",
    ]);

    // Explicit session override shows @routing-toggle-inherit and selects policy & profile independently
    calls.length = 0;
    liveRouting = makeRoutingState({
      sessionViewEpoch: 2,
      session: {
        ...makeRoutingState().session!,
        enabled: false,
        enabledOverride: false,
        encouragementPolicy: "starred-only",
        encouragementPolicyOverride: "starred-only",
        profileScope: "selected",
        profileId: "r2",
      },
    });
    // Stale menu rendered at epoch 1 must not dispatch after live view advances to epoch 2
    menu.props.onSelect("@routing-toggle");
    menu.props.onSelect("@routing-policy:all");
    assert.deepEqual(calls, []);

    const overrideTree = render();
    const overrideMenu = headerMenu(overrideTree);
    assert.deepEqual(selectedRoutingIds(overrideTree), ["@routing-policy:starred-only", "@routing-profile:r2"]);
    assert.ok(findMenuEntry(overrideTree, "@routing-toggle-inherit"));
    overrideMenu.props.onSelect("@routing-toggle");
    overrideMenu.props.onSelect("@routing-toggle-inherit");
    overrideMenu.props.onSelect("@routing-policy:inherit");
    assert.deepEqual(calls, ["enabled:true", "enabled:null", "policy:null"]);

    // Updating routing disables routing actions AND footer @refresh
    liveRouting = makeRoutingState({
      sessionViewEpoch: 3,
      sessionBusy: "update",
    });
    const updatingTree = render();
    assert.equal(menuRowDisabled(updatingTree, "@routing-toggle"), true);
    assert.equal(menuRowDisabled(updatingTree, "@routing-policy:starred-only"), true);
    assert.equal(menuRowDisabled(updatingTree, "@routing-profile:r1"), true);
    assert.equal(headerMenu(updatingTree).props.footer[0]?.disabled, true);

    // Read-only routing session disables routing actions
    liveRouting = makeRoutingState({
      sessionViewEpoch: 4,
      session: {
        ...makeRoutingState().session!,
        canModify: false,
        unavailableReason: "not-owned",
      },
    });
    const readOnlyTree = render();
    assert.equal(menuRowDisabled(readOnlyTree, "@routing-toggle"), true);
    assert.equal(menuRowDisabled(readOnlyTree, "@routing-policy:all"), true);
    assert.equal(menuRowDisabled(readOnlyTree, "@routing-profile:r1"), true);

    // Running profile session (busy overlay/mode) does NOT block routing menu operations
    const runningCalls: string[] = [];
    const runningFixture = fixture({
      describeSession: async id => success({
        ...session(id),
        canApplyOverlay: false,
        applyOverlayUnavailableReason: "busy",
        canToggleMode: false,
        toggleModeUnavailableReason: "busy",
      }),
    });
    try {
      await runningFixture.controller.refresh();
      runningFixture.controller.setSession("routing-session");
      await settle(runningFixture.controller);
      liveRouting = makeRoutingState({ sessionViewEpoch: 5 });
      const runningTree = component({
        ...runningFixture.controller.actions,
        readProfileView: runningFixture.controller.store.getSnapshot,
        useProfiles: select => select(runningFixture.controller.store.getSnapshot()),
        useRouting: select => select(liveRouting),
        readRoutingView: () => liveRouting,
        setRoutingEnabled: async enabled => { runningCalls.push(`enabled:${String(enabled)}`); },
        setRoutingPolicy: async policy => { runningCalls.push(`policy:${String(policy)}`); },
        setRoutingProfile: async (scope, profileId) => { runningCalls.push(`profile:${scope}:${profileId ?? ""}`); },
        refreshRouting: async () => { runningCalls.push("refreshRouting"); },
        t: translate,
      });
      assert.equal(menuRowDisabled(runningTree, "@routing-toggle"), false);
      assert.equal(menuRowDisabled(runningTree, "@routing-policy:starred-only"), false);
      assert.equal(menuRowDisabled(runningTree, "@routing-profile:r2"), false);
      headerMenu(runningTree).props.onSelect("@routing-policy:starred-only");
      headerMenu(runningTree).props.onSelect("@routing-profile:r2");
      assert.deepEqual(runningCalls, ["policy:starred-only", "profile:selected:r2"]);
    } finally {
      runningFixture.controller.dispose();
    }
  } finally {
    f.controller.dispose();
  }
});

test("composer toolbar placement opens upward, suppresses header duplicate, and subscribes to direct subagents only while open", async () => {
  const inputHooks = createStatefulHeaderHooks();
  const inputComponent = await nativeHeaderComponent("SessionProfiles", inputHooks.runtime);
  const headerComponent = await nativeHeaderComponent("SessionProfiles");
  const f = fixture({
    describeSession: async id => success({
      ...session(id),
      modules: [{
        descriptor: { id: "deepwork", label: "Deepwork", key: "modules.deepwork.enabled" },
        hostBundleEnabled: "unknown",
        desired: { enabled: true, source: "defaults", capture: "admission" },
        startupMounted: true,
        admitted: true,
        nextRoot: { admitted: true, reason: null },
        reason: null,
        pending: false,
      }],
      roles: [{ id: "dsmm-planner", admitted: true, enabled: true, levels: ["normal"], routeSource: "inherit" } as never],
    }),
  });
  let mountCount = 0;
  const acquireInputToolbarMount = () => {
    let active = true;
    mountCount += 1;
    return () => {
      if (!active) return;
      active = false;
      mountCount -= 1;
    };
  };
  let activeSubagentSubscriptions = 0;
  const subagentListeners = new Set<() => void>();
  let obsState: RoleCallObservationState = { sessionId: "toolbar-session", status: "connecting", calls: new Map() };
  const observeRoleCalls = (sessionId: string): HostObservable<RoleCallObservationState> => ({
    getSnapshot: () => ({ ...obsState, sessionId }),
    subscribe: listener => {
      activeSubagentSubscriptions += 1;
      subagentListeners.add(listener);
      return () => {
        activeSubagentSubscriptions -= 1;
        subagentListeners.delete(listener);
      };
    },
  });
  try {
    await f.controller.refresh();
    f.controller.setSession("toolbar-session");
    await settle(f.controller);

    const renderInput = () => inputHooks.render(() => inputComponent({
      ...f.controller.actions,
      placement: "input",
      readProfileView: f.controller.store.getSnapshot,
      useProfiles: select => select(f.controller.store.getSnapshot()),
      acquireInputToolbarMount,
      observeRoleCalls,
      t: translate,
    }));
    const renderHeader = () => headerComponent({
      ...f.controller.actions,
      placement: "header",
      readProfileView: f.controller.store.getSnapshot,
      useProfiles: select => select(f.controller.store.getSnapshot()),
      useInputToolbarMounted: select => select(mountCount > 0),
      t: translate,
    });

    // Closed initially: mounts toolbar ownership, suppresses header duplicate, does NOT subscribe to subagents stream.
    const closedTree = renderInput();
    assert.equal(mountCount, 1);
    assert.equal(renderHeader(), null, "header fallback must yield while input toolbar is mounted");
    assert.equal(activeSubagentSubscriptions, 0, "subagent stream stays idle while dropdown is closed");
    const closedMenu = headerMenu(closedTree);
    assert.equal(closedMenu.props.side, "top");
    assert.equal(closedMenu.props.submenuBackLabel, en.headerMenuBack);
    const trigger = elements(closedTree).find(node => node.type === NativeProfileButton)!;
    assert.equal(String(trigger.props.className).includes("dsmm-input-trigger"), true);
    assert.equal(trigger.props["data-active-dot"], undefined);

    // Opening the dropdown subscribes on demand and shows connecting state first.
    (trigger.props.onClick as () => void)();
    const connectingTree = renderInput();
    assert.equal(activeSubagentSubscriptions, 1);
    const connectingRow = findMenuEntry(connectingTree, "@status-agents-summary");
    assert.ok(connectingRow && "text" in connectingRow && connectingRow.text === en.headerStatusAgentsLoading);

    // Live subagent observation updates the compact status submenu without verbose diagnostics/details.
    obsState = {
      sessionId: "toolbar-session",
      status: "live",
      calls: new Map([
        ["call-1", {
          kind: "role",
          parentSessionId: "toolbar-session",
          parentAdmissionEpoch: "epoch-1",
          callId: "call-1",
          rootCallId: "call-1",
          childId: "child-1",
          role: "dsmm-planner",
          level: "high",
          routeSource: "primary",
          initialRoute: { status: "unknown", reason: "missing-invocation-capture" },
          actualRoute: { status: "known", source: "own-native-request-header", route: { provider: "p", model: "m-plan" } },
          phase: "active",
          delivery: "caller",
        }],
      ]),
    };
    for (const listener of subagentListeners) listener();
    const liveTree = renderInput();
    const agentsSummaryRow = findMenuEntry(liveTree, "@status-agents-summary");
    assert.ok(agentsSummaryRow && "text" in agentsSummaryRow && agentsSummaryRow.text === "Direct subagents: 1 active · 0 done");
    assert.ok(findMenuEntry(liveTree, "@status-profile"));
    assert.ok(findMenuEntry(liveTree, "@status-mode"));
    assert.ok(findMenuEntry(liveTree, "@status-routing"));
    assert.equal(findMenuEntry(liveTree, "@status-agent:call-1"), undefined);
    assert.equal(findMenuEntry(liveTree, "@status-module:deepwork"), undefined);
    assert.equal(findMenuEntry(liveTree, "@status-role:dsmm-planner"), undefined);
    assert.equal(findMenuEntry(liveTree, "@status-diagnostics-heading"), undefined);
    assert.equal(findMenuEntry(liveTree, "@status-refresh"), undefined);

    // Closing the menu immediately unsubscribes.
    headerMenu(liveTree).props.onClose();
    renderInput();
    assert.equal(activeSubagentSubscriptions, 0);

    // Unmounting input toolbar restores header fallback visibility.
    inputHooks.unmount();
    assert.equal(mountCount, 0);
    assert.notEqual(renderHeader(), null);
  } finally {
    inputHooks.unmount();
    f.controller.dispose();
  }
});

test("compact status submenu shows diagnostics section and warn pill only when attention is needed", async () => {
  const component = await nativeHeaderComponent();
  const f = fixture({
    describeSession: async id => success({
      ...session(id),
      warnings: [{ severity: "warning", code: "blank-label", field: "label", reason: "The label is blank; the profile ID is used for display." }],
      subagentRuntime: { binding: "stock", deliveryFenceReady: true, restartRequired: true },
    }),
  });
  try {
    await f.controller.refresh();
    f.controller.setSession("attention-session");
    await settle(f.controller);

    const tree = headerTree(component, f.controller);
    const statusItem = headerMenu(tree).props.items.find(entry => !("type" in entry) && entry.id === "@submenu-status");
    assert.ok(statusItem && !("type" in statusItem));
    const warnPill = elements(statusItem.label).find(node => String(node.props.className ?? "").includes("is-warn"));
    assert.ok(warnPill, "attention conditions must surface the warn pill on @submenu-status");
    assert.ok(findMenuEntry(tree, "@status-diagnostics-heading"));
    assert.ok(findMenuEntry(tree, "@warning:blank-label"));
    assert.ok(findMenuEntry(tree, "@status-restart"));
  } finally {
    f.controller.dispose();
  }
});
