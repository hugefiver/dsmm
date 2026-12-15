import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PromptContentPart } from "@deepseek-ai/dsh-attachment";
import { SessionId } from "@deepseek-ai/dsh-session";
import { TYPERT } from "@deepseek-ai/dsh-subagent/typert";
import type { TypertContribution } from "@deepseek-ai/dsh-typert-registry";
import { nativeControlFixture, gate, remoteErrorOf, ROLE_CONTROL_REMOTE } from "./role-control-fixture.ts";
import { FixtureAttachments, fixturePng } from "./native-controller-fixture.ts";
import { VisionFixtureAdapter } from "./native-routing-fixture.ts";
import type { ChildSessionSnapshot, RoleControlDescendantsSnapshot } from "../src/role-control-types.ts";

const refused = (code: string) => (error: unknown) => {
  const remote = remoteErrorOf(error);
  return remote?.code === "dsmm-children/refused" && remote.details.code === code;
};

test("real Gateway authenticates the exact operator and validates requests without warming cold sessions", { timeout: 20000 }, async () => {
  const f = await nativeControlFixture();
  try {
    const root = await f.create(), operator = f.ctx.connection.browserPeer;
    const independent = f.ctx.connection.createPeer({ principal: { kind: "owner" } });
    const request = f.request(root, "cold-child", "not accepted");
    for (const invalid of [{ ...request, owner: operator.id }, { ...request, mode: "one-shot" }, { ...request, delivery: "invalid" }])
      await assert.rejects(f.invoke("prompt", { sessionId: root.id, request: invalid }), error => String(remoteErrorOf(error)?.code) === "gateway/input-invalid");
    for (const peer of [{ ...operator, async dispose() {} }, independent])
      await assert.rejects(f.ctx.typertGateway.invoke({ namespace: "dsmmChildren", method: "describe", args: { sessionId: root.id }, peer }), refused("not-owned"));
    await assert.rejects(f.invoke("describe", { sessionId: "cold-root" }), refused("not-found"));
    await assert.rejects(f.invoke("prompt", { sessionId: root.id, request }), refused("not-owned"));
    assert.equal(f.agents.get(SessionId("cold-child")), undefined);
    await f.replaceConnection();
    await assert.rejects(f.ctx.typertGateway.invoke({ namespace: "dsmmChildren", method: "describe", args: { sessionId: root.id }, peer: operator }));
    assert.equal((await f.invoke("describe", { sessionId: root.id }) as ChildSessionSnapshot).sessionId, root.id);
  } finally { await f.dispose(); }
});

test("native Gateway queue/steer preserve request identity and interrupt acknowledges the live child", { timeout: 20000 }, async () => {
  const f = await nativeControlFixture(), held = gate();
  f.adapter.beforeStream = () => held.promise;
  try {
    let root = await f.create();
    const child = await f.start(root), other = await f.create();
    const view = await f.invoke("describe", { sessionId: root.id }) as ChildSessionSnapshot;
    assert.equal(view.children[0].id, child.id);
    assert.equal(view.children[0].invocation?.role, "dsmm-coding");
    assert.equal(view.children[0].label, "Coding: Native control task");
    assert.equal(view.children[0].controls.prompt.enabled, true);
    await assert.rejects(f.invoke("describe", { sessionId: child.id }), refused("not-owned"));
    await assert.rejects(f.invoke("prompt", { sessionId: other.id, request: f.request(other, child.id, "foreign") }), refused("not-owned"));
    for (const delivery of ["queue", "steer"] as const) {
      const request = { ...f.request(root, child.id, `browser ${delivery}`, delivery), clientTimeZone: "UTC" };
      const receipt = await f.invoke("prompt", { sessionId: root.id, request }) as { messageId: string };
      const message = (delivery === "queue" ? child.inbox.nextTurn : child.inbox.nextStep).find(message => message.id === receipt.messageId);
      assert.ok(message);
      assert.match(JSON.stringify(message.source), new RegExp(request.requestId));
    }
    assert.deepEqual(await f.invoke("interrupt", { sessionId: root.id, request: { parentSessionId: root.id, childSessionId: child.id, mode: "continuable" } }), { accepted: true });
    held.release();
    root = await f.restartRoot(root);
    const cold = await f.invoke("describe", { sessionId: root.id }) as ChildSessionSnapshot;
    assert.equal(cold.children[0].readonly, false);
    assert.equal(f.agents.get(child.id), undefined, "describe does not activate the child");
    await f.invoke("prompt", { sessionId: root.id, request: f.request(root, child.id, "cold") });
    const resumed = f.agents.get(child.id)!;
    assert.ok(resumed); assert.notEqual(resumed, child);
    await resumed.whenIdle();
    assert.equal(f.ctx.dsmmNativeAdmission.invocation(resumed)?.target, "dsmm-coding");
    await f.subagents.drainDescendants([root]);
  } finally { held.release(); await f.dispose(); }
});

for (const [initial, model] of [["text", "vision"], ["vision", "text"]]) test(`native cold child image prompt after ${initial} → ${model} selection`, async () => {
  const f = await nativeControlFixture({ roleRouting: { "dsmm-coding": { primary: { provider: "fixture", model: initial } } } }, new VisionFixtureAdapter());
  try {
    await f.ctx.plugin(FixtureAttachments).await();
    f.ctx.typert.register(TYPERT as TypertContribution);
    const root = await f.create();
    const child = await f.createAuxiliary("dsmm-coding", undefined, "continuable", root);
    await f.releaseAuxiliary(child);
    const parent = await f.restartRoot(root);
    assert.equal(f.agents.get(child.id), undefined);
    assert.equal(f.adapter.calls.find(call => call.sessionId === child.id)?.model, initial);
    const before = f.adapter.calls.length;
    const invoke = (method: string, request: Record<string, unknown>) => f.ctx.typertGateway.invoke({
      namespace: "subagents", method, args: { request }, peer: f.ctx.connection.browserPeer,
    });
    const choice = { provider: "fixture", model };
    assert.deepEqual(await invoke("selectModelByUser", { childSessionId: child.id, ...choice }), { selected: choice });
    assert.equal(f.agents.get(child.id), undefined);
    assert.equal(f.adapter.calls.length, before);
    const text = { type: "text", text: "Continue the child task" } as const;
    const prompt = (content: PromptContentPart[]) => invoke("prompt", { childSessionId: child.id, requestId: randomUUID(), delivery: "queue", content });
    const withImage = prompt([text, fixturePng]);
    if (model === "text") {
      await assert.rejects(withImage, {
        code: "subagent/attachment-invalid", details: { reason: "MODEL_DOES_NOT_SUPPORT_IMAGES" },
      });
      assert.equal(f.adapter.calls.length, before);
      await prompt([text]);
    } else await withImage;
    const resumed = f.agents.get(child.id)!;
    await resumed.whenIdle();
    assert.equal(resumed.session.snapshotEvents().filter(event => event.type === "turn/end").at(-1)?.data.reason.kind, "completed");
    const calls = f.adapter.calls.slice(before).filter(call => call.sessionId === child.id);
    assert.deepEqual(calls.map(call => call.model), [model]);
    const message = calls[0].messages.filter(message => message.role === "user").at(-1);
    assert.ok(message);
    assert.deepEqual(message.content.filter(part => part.type === "text"), [text]);
    const image = message.content.find(part => part.type === "image");
    if (model === "vision") {
      assert.ok(image && !image.offloaded);
      const stored = await f.ctx.attachments.readImage(image.attachment);
      assert.equal(Buffer.from(stored.data).toString("base64"), fixturePng.data);
    } else assert.equal(image, undefined);
    await f.subagents.drainDescendants([parent]);
  } finally { await f.dispose(); }
});

test("native catalog projections bound labels and keep external entries and descendant queries read-only", { timeout: 20000 }, async t => {
  const f = await nativeControlFixture();
  try {
    const root = await f.create(), id = SessionId("external-child");
    let label = "a".repeat(119) + "😀";
    t.mock.method(f.subagents, "listDescendants", async () => [{ kind: "child", id, parentId: root.id, mode: "external", depth: 1, hasChildren: false, label }]);
    const view = await f.invoke("describe", { sessionId: root.id }) as ChildSessionSnapshot;
    assert.equal(view.children[0].mode, "unknown");
    assert.equal(view.children[0].label, "a".repeat(119));
    assert.equal(view.children[0].readonly, true);
    label = "a".repeat(119) + "\nmore";
    const tree = await f.invoke("descendants", { sessionId: root.id }) as RoleControlDescendantsSnapshot;
    const row = tree.descendants[0];
    assert.ok(row.kind === "child");
    assert.equal(row.child.label, "a".repeat(119) + " ");
    assert.equal(row.child.controls.prompt.enabled, false);
    const codec = ROLE_CONTROL_REMOTE.descriptors.find(entry => entry.method === "describe")!.result;
    assert.equal(codec.mode, "strict");
    if (codec.mode !== "strict") throw new Error("Expected strict result codec");
    assert.throws(() => codec.create().parse({ ...view, secret: "private" }));
    assert.throws(() => codec.create().parse({ ...view, children: [{ ...view.children[0], label: "\ud83d" }] }));
    t.mock.method(f.subagents, "listDescendants", async () => { throw new Error("SECRET at private/session.jsonl"); });
    await assert.rejects(f.invoke("describe", { sessionId: root.id }), error => {
      assert.doesNotMatch(JSON.stringify(remoteErrorOf(error)), /SECRET|private/);
      return refused("unavailable")(error);
    });
  } finally { await f.dispose(); }
});

test("Gateway catalog awaits cannot outlive operator or owner retirement", { timeout: 20000 }, async t => {
  for (const change of ["operator", "owner"] as const) await t.test(change, async t => {
    const f = await nativeControlFixture(), entered = gate(), release = gate();
    try {
      const root = await f.create();
      t.mock.method(f.subagents, "listDescendants", async () => { entered.release(); await release.promise; return []; });
      const pending = f.invoke("describe", { sessionId: root.id });
      const rejection = assert.rejects(pending);
      await entered.promise;
      if (change === "operator") await f.ctx.connection.browserPeer.dispose();
      else await f.dsmmFiber.dispose();
      release.release(); await rejection;
    } finally { release.release(); await f.dispose(); }
  });
});
