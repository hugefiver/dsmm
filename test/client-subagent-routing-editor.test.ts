import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInThisContext } from "node:vm";
import { test } from "node:test";
import { isValidElement } from "react";
import type { ReactElement } from "react";
import { build } from "esbuild";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type { RemoteResult } from "@deepseek-ai/dsh-typert-protocol";
import { parseStructuredRoutingDocument, editRoutingPath, moveRoutingChainItem, editRoutingRouteModel } from "../src/client/subagent-routing-structured.ts";
import { subagentRoutingEn, subagentRoutingZh } from "../src/client/subagent-routing-locales.ts";
import type { SubagentRoutingController as ControllerType, SubagentRoutingViewSnapshot } from "../src/client/subagent-routing-controller.js";
import type { DsmmSubagentRoutingRemote } from "../src/subagent-routing-remote.js";
import type { SubagentRoutingProfileSnapshot } from "../src/subagent-routing-types.js";
import { createStarterSubagentRoutingProfile, formatSubagentRoutingProfileJsonc } from "../src/subagent-routing-profiles.ts";

const bundle = await build({
  entryPoints: [
    fileURLToPath(new URL("../src/client/subagent-routing-controller.ts", import.meta.url)),
    fileURLToPath(new URL("../src/client/SubagentRoutingSection.tsx", import.meta.url)),
  ],
  bundle: true,
  write: false,
  outdir: "out",
  platform: "node",
  format: "cjs",
  external: ["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives", "jsonc-parser"],
});

const sourceRequire = createRequire(import.meta.url);
const FakeButton = () => null;
const FakeInput = () => null;
const FakeIcon = () => null;
const uiStub = {
  Button: FakeButton,
  Input: FakeInput,
  IconChevronDownOutlineRegular: FakeIcon,
};

function loadBundled<T>(text: string): T {
  const mod = { exports: {} as T };
  const reactMod = sourceRequire("react") as Record<string, unknown>;
  let idSeq = 0;
  const reactStub = {
    ...reactMod,
    useId: () => `test-id-${++idSeq}`,
    useState: (initial: unknown) => [typeof initial === "function" ? (initial as () => unknown)() : initial, () => {}],
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: () => {},
  };
  runInThisContext(`(function(require,module,exports){${text}\n})`)(
    (id: string) => id === "@deepseek-ai/dsh-client-ui-primitives" ? uiStub : id === "react" ? reactStub : sourceRequire(id),
    mod,
    mod.exports,
  );
  return mod.exports;
}

function collectText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (!isValidElement<Record<string, unknown>>(node)) return "";
  if (typeof node.type === "function") {
    const fn = node.type as (props: Record<string, unknown>) => unknown;
    return collectText(fn(node.props));
  }
  return collectText(node.props.children);
}

const { SubagentRoutingController } = loadBundled<{ SubagentRoutingController: typeof ControllerType }>(bundle.outputFiles[0].text);
const { SubagentRoutingSection } = loadBundled<{ SubagentRoutingSection: (props: Record<string, unknown>) => ReactElement }>(bundle.outputFiles[1].text);

function ok<T>(value: T): RemoteResult<T> { return { ok: true, value }; }

const translateEn: PropsLocale<"settings.dsmm-subagent-routing-profiles">["t"] = (key, values) => {
  const copy = subagentRoutingEn[key as keyof typeof subagentRoutingEn] ?? String(key);
  return copy.replace(/\{([^}]+)\}/gu, (m, name: string) => values && Object.hasOwn(values, name) ? String(values[name]) : m);
};
const translateZh: PropsLocale<"settings.dsmm-subagent-routing-profiles">["t"] = (key, values) => {
  const copy = subagentRoutingZh[key as keyof typeof subagentRoutingZh] ?? String(key);
  return copy.replace(/\{([^}]+)\}/gu, (m, name: string) => values && Object.hasOwn(values, name) ? String(values[name]) : m);
};

test("subagent routing structured JSONC helpers preserve comments across route edits, reordering, and custom categories", () => {
  const initial = `{
  // profile comment
  "version": 1,
  "id": "team-routing",
  "categories": {
    "quick": {
      // category comment
      "description": "Fast tasks",
      "chain": [
        { "provider": "p1", "model": "m1", "reasoningEffort": "low" },
        { "provider": "p2", "model": "m2" }
      ]
    }
  }
}\n`;
  const moved = moveRoutingChainItem(initial, "quick", 0, 1);
  assert.ok(moved.includes("// profile comment"));
  assert.ok(moved.includes("// category comment"));
  const movedDoc = parseStructuredRoutingDocument(moved);
  assert.equal(movedDoc?.categories.quick.chain[0].model, "m2");
  assert.equal(movedDoc?.categories.quick.chain[1].model, "m1");

  const editedRoute = editRoutingRouteModel(moved, ["categories", "quick", "chain", 0], "p3", "m3");
  assert.equal(parseStructuredRoutingDocument(editedRoute)?.categories.quick.chain[0].provider, "p3");

  const withCustom = editRoutingPath(editedRoute, ["categories", "security"], { description: "Security review", chain: [] });
  assert.ok(withCustom.includes("// profile comment"));
  assert.deepEqual(Object.keys(parseStructuredRoutingDocument(withCustom)?.categories ?? {}), ["quick", "security"]);
});

test("SubagentRoutingController manages CRUD and works without remote.session model catalog", async () => {
  const rev1 = "1".repeat(64);
  const rev2 = "2".repeat(64);
  const selRev1 = "a".repeat(64);
  const starterContent = formatSubagentRoutingProfileJsonc(createStarterSubagentRoutingProfile("starter", "Starter"));
  let currentSnapshot: SubagentRoutingProfileSnapshot = {
    profiles: [],
    selectedId: null,
    appliedRevision: null,
    selectionRevision: "absent",
    routingEnabled: true,
    orchestratorEnabled: true,
  };
  const savedContents = new Map<string, string>();
  const remote: DsmmSubagentRoutingRemote = {
    describe: async () => ok(currentSnapshot),
    read: async (id) => ok({ id, content: savedContents.get(id) ?? starterContent, revision: rev1 }),
    save: async (req) => {
      savedContents.set(req.id, req.content);
      const rev = req.expectedRevision === null ? rev1 : rev2;
      currentSnapshot = {
        ...currentSnapshot,
        profiles: [{ id: req.id, label: req.id, revision: rev }],
      };
      return ok({ id: req.id, content: req.content, revision: rev });
    },
    select: async (req) => {
      currentSnapshot = {
        ...currentSnapshot,
        selectedId: req.id,
        appliedRevision: req.id === null ? null : req.expectedRevision ?? rev1,
        selectionRevision: selRev1,
      };
      return ok(currentSnapshot);
    },
    delete: async (req) => {
      savedContents.delete(req.id);
      currentSnapshot = { ...currentSnapshot, profiles: currentSnapshot.profiles.filter(p => p.id !== req.id) };
      return ok(currentSnapshot);
    },
  };

  const controller = new SubagentRoutingController(remote);
  await controller.refresh();
  assert.equal(controller.store.getSnapshot().snapshot?.profiles.length, 0);
  assert.equal(controller.store.getSnapshot().catalog, null);

  controller.create();
  controller.editId("my-routing");
  controller.addCategory("triage", "Triage", "Quick triage");
  controller.addChainRoute("triage");
  controller.editChainRoute("triage", 0, "openai", "gpt-5-mini");
  controller.setDifficultyMode("triage", "high", "route");
  controller.editDifficultyRoute("triage", "high", "openai", "gpt-5");
  await controller.save();

  let snap = controller.store.getSnapshot();
  assert.equal(snap.dirty, false);
  assert.equal(snap.editor?.revision, rev1);
  assert.equal(snap.snapshot?.profiles[0].id, "my-routing");

  await controller.apply();
  snap = controller.store.getSnapshot();
  assert.equal(snap.snapshot?.selectedId, "my-routing");

  await controller.clearDefault();
  assert.equal(controller.store.getSnapshot().snapshot?.selectedId, null);

  await controller.remove("my-routing");
  assert.equal(controller.store.getSnapshot().snapshot?.profiles.length, 0);

  // Render SubagentRoutingSection in EN and ZH without throwing
  controller.create();
  const viewSnap: SubagentRoutingViewSnapshot = controller.store.getSnapshot();
  const textEn = collectText(SubagentRoutingSection({
    ...controller.actions,
    useRouting: (select: (s: SubagentRoutingViewSnapshot) => unknown) => select(viewSnap),
    t: translateEn,
  }));
  assert.ok(textEn.includes(subagentRoutingEn.title));
  assert.ok(textEn.includes("quick"));

  const textZh = collectText(SubagentRoutingSection({
    ...controller.actions,
    useRouting: (select: (s: SubagentRoutingViewSnapshot) => unknown) => select(viewSnap),
    t: translateZh,
  }));
  assert.ok(textZh.includes(subagentRoutingZh.title));

  // Invalid raw JSONC renders fallback alert
  controller.editContent("{ broken json");
  const brokenSnap = controller.store.getSnapshot();
  const brokenText = collectText(SubagentRoutingSection({
    ...controller.actions,
    useRouting: (select: (s: SubagentRoutingViewSnapshot) => unknown) => select(brokenSnap),
    t: translateEn,
  }));
  assert.ok(brokenText.includes(subagentRoutingEn.rawInvalidNotice));

  controller.dispose();
});
