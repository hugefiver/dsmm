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
import { parseStructuredRoutingDocument, editRoutingPath, moveRoutingChainItem, editRoutingRouteModel, isAliasRouteEntry } from "../src/client/subagent-routing-structured.ts";
import { subagentRoutingEn, subagentRoutingZh } from "../src/client/subagent-routing-locales.ts";
import type { SubagentRoutingController as ControllerType, SubagentRoutingViewSnapshot } from "../src/client/subagent-routing-controller.js";
import type { DsmmSubagentRoutingRemote } from "../src/subagent-routing-remote.js";
import type { SubagentRoutingProfileSnapshot, SubagentRoutingSessionSnapshot } from "../src/subagent-routing-types.js";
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
  assert.ok(moved !== null);
  assert.ok(moved.includes("// profile comment"));
  assert.ok(moved.includes("// category comment"));
  const movedDoc = parseStructuredRoutingDocument(moved);
  assert.ok(movedDoc !== null);
  assert.equal("model" in movedDoc.categories.quick.chain[0] ? movedDoc.categories.quick.chain[0].model : "", "m2");
  assert.equal("model" in movedDoc.categories.quick.chain[1] ? movedDoc.categories.quick.chain[1].model : "", "m1");

  const editedRoute = editRoutingRouteModel(moved, ["categories", "quick", "chain", 0], "p3", "m3");
  const editedFirst = parseStructuredRoutingDocument(editedRoute!)?.categories.quick.chain[0];
  assert.equal(editedFirst && "provider" in editedFirst ? editedFirst.provider : "", "p3");

  const withCustom = editRoutingPath(editedRoute!, ["categories", "security"], { description: "Security review", chain: [] });
  assert.ok(withCustom!.includes("// profile comment"));
  assert.deepEqual(Object.keys(parseStructuredRoutingDocument(withCustom!)?.categories ?? {}), ["quick", "security"]);

  const withAliases = `{
  // aliases and flags
  "version": 1,
  "id": "aliased",
  "encourageSubagent": true,
  "aliases": {
    "fast": { "provider": "p1", "model": "m-fast", "reasoningEffort": "low" }
  },
  "categories": {
    "quick": {
      "description": "Fast tasks",
      "starred": true,
      "chain": [
        { "alias": "fast", "reasoningEffort": "medium" },
        { "provider": "p2", "model": "m2" }
      ],
      "difficulties": {
        "high": { "alias": "fast" }
      }
    }
  }
}\n`;
  const parsedAliases = parseStructuredRoutingDocument(withAliases);
  assert.ok(parsedAliases !== null);
  assert.equal(parsedAliases.encourageSubagent, true);
  assert.deepEqual(parsedAliases.aliases?.fast, { provider: "p1", model: "m-fast", reasoningEffort: "low" });
  assert.equal(parsedAliases.categories.quick.starred, true);
  assert.equal(isAliasRouteEntry(parsedAliases.categories.quick.chain[0]), true);
  assert.deepEqual(parsedAliases.categories.quick.chain[0], { alias: "fast", reasoningEffort: "medium" });
  assert.deepEqual(parsedAliases.categories.quick.difficulties?.high, { alias: "fast" });

  const withPolicy = `{
  "version": 1,
  "id": "policy-doc",
  "encouragementPolicy": "starred-only",
  "categories": { "quick": { "description": "Fast tasks", "chain": [] } }
}\n`;
  assert.equal(parseStructuredRoutingDocument(withPolicy)?.encouragementPolicy, "starred-only");
  const invalidPolicy = `{
  "version": 1,
  "id": "policy-doc",
  "encouragementPolicy": "bogus",
  "categories": { "quick": { "description": "Fast tasks", "chain": [] } }
}\n`;
  assert.equal(parseStructuredRoutingDocument(invalidPolicy), null);
});

test("SubagentRoutingController manages CRUD, aliases, starred, encourageSubagent, and session overrides", async () => {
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
    encourageSubagent: false,
    encouragementPolicy: "standard",
  };
  let sessionRevision = 1;
  let sessionState: SubagentRoutingSessionSnapshot = {
    sessionId: "ses-1",
    enabled: true,
    enabledOverride: null,
    defaultEnabled: true,
    profileId: "my-routing",
    profileLabel: "My Routing",
    appliedRevision: rev1,
    profileScope: "inherit",
    defaultProfileId: "my-routing",
    encourageSubagent: false,
    encouragementPolicy: "standard",
    encouragementPolicyOverride: null,
    inheritedEncouragementPolicy: "standard",
    revision: `session-v${sessionRevision}`,
    canModify: true,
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
    describeSession: async (sessionId) => ok({ ...sessionState, sessionId }),
    updateSession: async (sessionId, req) => {
      sessionRevision += 1;
      const nextEnabledOverride = req.enabled === undefined ? sessionState.enabledOverride : req.enabled;
      const nextScope = req.profileScope ?? sessionState.profileScope;
      const nextProfileId = nextScope === "none"
        ? null
        : nextScope === "selected"
          ? (req.profileId ?? null)
          : sessionState.defaultProfileId;
      const nextPolicyOverride = req.encouragementPolicy === undefined
        ? sessionState.encouragementPolicyOverride
        : req.encouragementPolicy;
      const nextPolicy = nextPolicyOverride ?? sessionState.inheritedEncouragementPolicy;
      sessionState = {
        ...sessionState,
        sessionId,
        enabledOverride: nextEnabledOverride,
        enabled: nextEnabledOverride ?? sessionState.defaultEnabled,
        profileScope: nextScope,
        profileId: nextProfileId,
        encouragementPolicyOverride: nextPolicyOverride,
        encouragementPolicy: nextPolicy,
        encourageSubagent: nextPolicy === "all",
        revision: `session-v${sessionRevision}`,
      };
      return ok(sessionState);
    },
  };

  const controller = new SubagentRoutingController(remote);
  await controller.refresh();
  assert.equal(controller.store.getSnapshot().snapshot?.profiles.length, 0);
  assert.equal(controller.store.getSnapshot().catalog, null);

  controller.create();
  controller.editId("my-routing");
  // Legacy bool sets encourageSubagent and clears encouragementPolicy; new policy clears legacy bool; inherit clears both.
  controller.setEncourageSubagent(true);
  assert.equal(parseStructuredRoutingDocument(controller.store.getSnapshot().editor!.content)!.encourageSubagent, true);
  controller.setEncouragementPolicy("starred-only");
  let policyDoc = parseStructuredRoutingDocument(controller.store.getSnapshot().editor!.content)!;
  assert.equal(policyDoc.encouragementPolicy, "starred-only");
  assert.equal(policyDoc.encourageSubagent, undefined);
  controller.setEncourageSubagent(true);
  policyDoc = parseStructuredRoutingDocument(controller.store.getSnapshot().editor!.content)!;
  assert.equal(policyDoc.encourageSubagent, true);
  assert.equal(policyDoc.encouragementPolicy, undefined);
  controller.setEncouragementPolicy(undefined);
  policyDoc = parseStructuredRoutingDocument(controller.store.getSnapshot().editor!.content)!;
  assert.equal(policyDoc.encouragementPolicy, undefined);
  assert.equal(policyDoc.encourageSubagent, undefined);
  controller.setEncouragementPolicy("all");
  assert.equal(controller.addAlias("fast", "openai", "gpt-5-mini", "low"), true);
  assert.equal(controller.addAlias("fast", "openai", "dup"), false);
  assert.equal(controller.addAlias("INVALID!", "openai", "bad"), false);
  controller.editAlias("fast", "openai", "gpt-5-nano");
  controller.editAliasEffort("fast", "medium");
  controller.addCategory("triage", "Triage", "Quick triage");
  controller.toggleCategoryStarred("triage");
  controller.addChainRoute("triage");
  controller.editChainRoute("triage", 0, "openai", "gpt-5-mini");
  controller.setChainRouteMode("triage", 0, "alias");
  controller.setDifficultyMode("triage", "high", "alias");
  controller.editDifficultyAlias("triage", "high", "fast");
  const editedDoc = parseStructuredRoutingDocument(controller.store.getSnapshot().editor!.content)!;
  assert.equal(editedDoc.encouragementPolicy, "all");
  assert.equal(editedDoc.encourageSubagent, undefined);
  assert.deepEqual(editedDoc.aliases?.fast, { provider: "openai", model: "gpt-5-nano", reasoningEffort: "medium" });
  assert.equal(editedDoc.categories.triage.starred, true);
  assert.deepEqual(editedDoc.categories.triage.chain[0], { alias: "fast" });
  assert.deepEqual(editedDoc.categories.triage.difficulties?.high, { alias: "fast" });

  controller.setChainRouteMode("triage", 0, "direct");
  assert.deepEqual(parseStructuredRoutingDocument(controller.store.getSnapshot().editor!.content)!.categories.triage.chain[0], { provider: "openai", model: "gpt-5-nano" });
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

  // Session overrides
  controller.setSession("ses-1");
  for (let i = 0; i < 20 && controller.store.getSnapshot().sessionBusy !== null; i++) await Promise.resolve();
  assert.equal(controller.store.getSnapshot().session?.sessionId, "ses-1");
  await controller.setSessionEnabled(false);
  assert.equal(controller.store.getSnapshot().session?.enabled, false);
  assert.equal(controller.store.getSnapshot().session?.enabledOverride, false);
  await controller.setSessionProfile("none");
  assert.equal(controller.store.getSnapshot().session?.profileScope, "none");
  assert.equal(controller.store.getSnapshot().session?.profileId, null);
  await controller.setSessionProfile("selected", "my-routing");
  assert.equal(controller.store.getSnapshot().session?.profileScope, "selected");
  assert.equal(controller.store.getSnapshot().session?.profileId, "my-routing");
  await controller.setSessionEnabled(null);
  assert.equal(controller.store.getSnapshot().session?.enabledOverride, null);
  assert.equal(controller.store.getSnapshot().session?.enabled, true);
  await controller.setSessionPolicy("starred-only");
  assert.equal(controller.store.getSnapshot().session?.encouragementPolicy, "starred-only");
  assert.equal(controller.store.getSnapshot().session?.encouragementPolicyOverride, "starred-only");
  await controller.setSessionPolicy(null);
  assert.equal(controller.store.getSnapshot().session?.encouragementPolicyOverride, null);
  assert.equal(controller.store.getSnapshot().session?.encouragementPolicy, "standard");

  await controller.clearDefault();
  assert.equal(controller.store.getSnapshot().snapshot?.selectedId, null);

  await controller.remove("my-routing");
  assert.equal(controller.store.getSnapshot().snapshot?.profiles.length, 0);

  // Render SubagentRoutingSection with starred-only empty hint, then starred category, in EN and ZH
  controller.create();
  controller.addAlias("fast", "openai", "gpt-5-mini");
  controller.setEncouragementPolicy("starred-only");
  const noStarSnap: SubagentRoutingViewSnapshot = controller.store.getSnapshot();
  const noStarTextEn = collectText(SubagentRoutingSection({
    ...controller.actions,
    useRouting: (select: (s: SubagentRoutingViewSnapshot) => unknown) => select(noStarSnap),
    t: translateEn,
  }));
  assert.ok(noStarTextEn.includes(subagentRoutingEn.starredOnlyNoStarredHint));

  controller.toggleCategoryStarred("quick");
  const viewSnap: SubagentRoutingViewSnapshot = controller.store.getSnapshot();
  const textEn = collectText(SubagentRoutingSection({
    ...controller.actions,
    useRouting: (select: (s: SubagentRoutingViewSnapshot) => unknown) => select(viewSnap),
    t: translateEn,
  }));
  assert.ok(textEn.includes(subagentRoutingEn.title));
  assert.ok(textEn.includes(subagentRoutingEn.aliasesHeading));
  assert.ok(textEn.includes(subagentRoutingEn.categoryStarredTag));
  assert.ok(textEn.includes(subagentRoutingEn.policyStarredOnly));
  assert.equal(textEn.includes(subagentRoutingEn.starredOnlyNoStarredHint), false);
  assert.ok(textEn.includes("quick"));
  assert.ok(textEn.includes("fast"));

  const textZh = collectText(SubagentRoutingSection({
    ...controller.actions,
    useRouting: (select: (s: SubagentRoutingViewSnapshot) => unknown) => select(viewSnap),
    t: translateZh,
  }));
  assert.ok(textZh.includes(subagentRoutingZh.title));
  assert.ok(textZh.includes(subagentRoutingZh.aliasesHeading));
  assert.ok(textZh.includes(subagentRoutingZh.categoryStarredTag));
  assert.ok(textZh.includes(subagentRoutingZh.policyStarredOnly));

  controller.removeAlias("fast");
  assert.equal(parseStructuredRoutingDocument(controller.store.getSnapshot().editor!.content)!.aliases, undefined);

  // Invalid raw JSONC renders fallback alert
  controller.editContent("{ broken json");
  const brokenSnap = controller.store.getSnapshot();
  const brokenText = collectText(SubagentRoutingSection({
    ...controller.actions,
    useRouting: (select: (s: SubagentRoutingViewSnapshot) => unknown) => select(brokenSnap),
    t: translateEn,
  }));
  assert.ok(brokenText.includes(subagentRoutingEn.rawInvalidNotice));

  controller.editContent(starterContent);
  remote.describe = async () => { throw new Error("offline"); };
  await controller.save();
  const committed = controller.store.getSnapshot();
  assert.deepEqual(committed.notice, { key: "saved", id: "starter" });
  assert.equal(committed.issue?.kind, "transport");
  assert.equal(committed.editor?.revision, rev1);
  assert.equal(committed.dirty, false);
  sessionState = { ...sessionState, canModify: false };
  await controller.refresh();
  assert.equal(controller.store.getSnapshot().session?.canModify, false);

  controller.dispose();
});

test("SubagentRoutingController fences stale session reads and blocks updates when canModify is false", async () => {
  const oldRead = Promise.withResolvers<RemoteResult<SubagentRoutingSessionSnapshot>>();
  let updates = 0;
  const makeSession = (sessionId: string, canModify: boolean): SubagentRoutingSessionSnapshot => ({
    sessionId,
    enabled: true,
    enabledOverride: null,
    defaultEnabled: true,
    profileId: null,
    appliedRevision: null,
    profileScope: "inherit",
    defaultProfileId: null,
    encourageSubagent: false,
    encouragementPolicy: "standard",
    encouragementPolicyOverride: null,
    inheritedEncouragementPolicy: "standard",
    revision: "rev-1",
    canModify,
    ...(canModify ? {} : { unavailableReason: "busy" }),
  });
  const remote: DsmmSubagentRoutingRemote = {
    describe: async () => ok({ profiles: [], selectedId: null, appliedRevision: null, selectionRevision: "absent" }),
    read: async (id) => ok({ id, content: "", revision: "1".repeat(64) }),
    save: async (req) => ok({ id: req.id, content: req.content, revision: "1".repeat(64) }),
    select: async () => ok({ profiles: [], selectedId: null, appliedRevision: null, selectionRevision: "absent" }),
    delete: async () => ok({ profiles: [], selectedId: null, appliedRevision: null, selectionRevision: "absent" }),
    describeSession: async (sessionId) => sessionId === "ses-old"
      ? oldRead.promise
      : ok(makeSession(sessionId, false)),
    updateSession: async (sessionId) => {
      updates += 1;
      return ok(makeSession(sessionId, true));
    },
  };
  const controller = new SubagentRoutingController(remote);
  try {
    controller.setSession("ses-old");
    controller.setSession("ses-new");
    for (let i = 0; i < 20 && controller.store.getSnapshot().sessionBusy !== null; i++) await Promise.resolve();
    assert.equal(controller.store.getSnapshot().session?.sessionId, "ses-new");

    oldRead.resolve(ok(makeSession("ses-old", true)));
    await Promise.resolve();
    assert.equal(controller.store.getSnapshot().session?.sessionId, "ses-new");

    await controller.setSessionEnabled(false);
    await controller.setSessionProfile("none");
    assert.equal(updates, 0);

    remote.describe = async () => ok({
      selectedId: "broken", appliedRevision: null, selectionRevision: "b".repeat(64),
      selectionError: { code: "not-found", message: "Missing draft" },
      profiles: [{ id: "valid", revision: "1".repeat(64) }],
    });
    await controller.refresh();
    assert.equal(controller.store.getSnapshot().editor?.id, "valid");
    assert.equal(controller.store.getSnapshot().issue?.code, "not-found");
  } finally {
    controller.dispose();
  }
});

test("SubagentRoutingController preserves in-flight session policy update across concurrent refreshSession and refresh", async () => {
  const pendingUpdate = Promise.withResolvers<RemoteResult<SubagentRoutingSessionSnapshot>>();
  let describeSessionCalls = 0;
  let describeCalls = 0;
  const baseSession: SubagentRoutingSessionSnapshot = {
    sessionId: "ses-race",
    enabled: true,
    enabledOverride: null,
    defaultEnabled: true,
    profileId: "default",
    appliedRevision: "1".repeat(64),
    profileScope: "inherit",
    defaultProfileId: "default",
    encourageSubagent: false,
    encouragementPolicy: "standard",
    encouragementPolicyOverride: null,
    inheritedEncouragementPolicy: "standard",
    revision: "rev-1",
    canModify: true,
  };
  const remote: DsmmSubagentRoutingRemote = {
    describe: async () => {
      describeCalls += 1;
      return ok({
        profiles: [],
        selectedId: null,
        appliedRevision: null,
        selectionRevision: `sel-${describeCalls}`,
        encouragementPolicy: "standard",
      });
    },
    read: async (id) => ok({ id, content: "", revision: "1".repeat(64) }),
    save: async (req) => ok({ id: req.id, content: req.content, revision: "1".repeat(64) }),
    select: async () => ok({ profiles: [], selectedId: null, appliedRevision: null, selectionRevision: "absent" }),
    delete: async () => ok({ profiles: [], selectedId: null, appliedRevision: null, selectionRevision: "absent" }),
    describeSession: async () => {
      describeSessionCalls += 1;
      return ok(baseSession);
    },
    updateSession: async () => pendingUpdate.promise,
  };
  const controller = new SubagentRoutingController(remote);
  try {
    controller.setSession("ses-race");
    for (let i = 0; i < 20 && controller.store.getSnapshot().sessionBusy !== null; i++) await Promise.resolve();
    assert.equal(describeSessionCalls, 1);
    assert.equal(controller.store.getSnapshot().session?.revision, "rev-1");

    const updateTask = controller.setSessionPolicy("starred-only");
    assert.equal(controller.store.getSnapshot().sessionBusy, "update");

    // Trigger concurrent refreshSession() and refresh() while updateSession is still in flight
    await controller.refreshSession();
    await controller.refresh();
    assert.equal(describeSessionCalls, 1, "refreshSession must skip while an update is in flight");
    assert.equal(describeCalls, 1, "refresh still updates the global snapshot");
    assert.equal(controller.store.getSnapshot().snapshot?.selectionRevision, "sel-1");
    assert.equal(controller.store.getSnapshot().sessionBusy, "update");

    pendingUpdate.resolve(ok({
      ...baseSession,
      encouragementPolicy: "starred-only",
      encouragementPolicyOverride: "starred-only",
      revision: "rev-2",
    }));
    await updateTask;

    const finalSnap = controller.store.getSnapshot();
    assert.equal(finalSnap.sessionBusy, null);
    assert.equal(finalSnap.session?.encouragementPolicy, "starred-only");
    assert.equal(finalSnap.session?.encouragementPolicyOverride, "starred-only");
    assert.equal(finalSnap.session?.revision, "rev-2");
  } finally {
    controller.dispose();
  }
});
