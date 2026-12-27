import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { nativeFixturePlugin, nativeRoutingFixture, runFixtureTurn } from "./native-routing-fixture.ts";

interface Recovery {
  watch(signal: AbortSignal): AsyncIterable<{ items: { sessionId: string; status: string; error?: string }[] }>;
}

async function start(root: string, reopenProfile: boolean) {
  const fixture = await nativeRoutingFixture({
    defaultActive: true, lsp: { enabled: false }, presets: { root: join(root, "presets") },
    subagents: { enableRunInBackground: true, backgroundMode: "continuable" },
  }, {
    home: join(root, "home"), profileDir: join(root, "profile"), persistenceRoot: join(root, "sessions"),
    dsmmLlm: true, nativePermissionSettings: true, controller: true, reopenProfile,
  });
  try {
    // The controller fixture uses volatile storage. Only recovery needs a durable domain across boots.
    const scope = fixture.ctx.isolate("storage").isolate("storageDomain");
    const storage = await nativeFixturePlugin("@deepseek-ai/dsh-storage");
    await scope.plugin(storage.default).await();
    await scope.plugin(await nativeFixturePlugin("@deepseek-ai/dsh-storage-json"), { root: join(root, "storage") }).await();
    await scope.plugin(await nativeFixturePlugin("@deepseek-ai/dsh-storage-domain"), { backend: "json" }).await();
    const plugin = await nativeFixturePlugin("@deepseek-ai/dsh-session-auto-resume");
    const fiber = scope.plugin(plugin.default, { policy: "resume", unsettledPolicy: "resume" });
    await fiber.await();
    const recovery = scope.get("sessionAutoResume") as Recovery;
    assert.ok(recovery);
    return { ...fixture, recovery, async dispose() {
      try { await fiber.dispose(); } finally { await fixture.dispose(); }
    } };
  } catch (error) {
    await fixture.dispose();
    throw error;
  }
}

test("Host restart resumes an interrupted root once and leaves its child cold until an explicit message", {
  skip: !process.env.DSMM_TEST_DSH_ENTRY && "requires an installed DSH with session-auto-resume", timeout: 20000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "dsmm-auto-resume-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "profile"));
  await mkdir(join(root, "home"));
  const first = await start(root, false);
  let parent: Agent, child: Agent;
  try {
    parent = await first.create({ agentPreset: "dsmm-orchestrator", cwd: first.profileDir });
    child = await first.createAuxiliary("dsmm-code-search", undefined, "continuable", parent);
    const entered = Promise.withResolvers<void>();
    first.adapter.beforeStream = async options => {
      if (first.adapter.calls.length === 2) entered.resolve();
      await new Promise<void>(resolve => options.signal!.addEventListener("abort", () => resolve(), { once: true }));
    };
    const turns = Promise.all([runFixtureTurn(child), runFixtureTurn(parent)]);
    await entered.promise;
    await first.disposeAgent(parent);
    await turns;
    await first.ctx.sessionPersistence.flush();
    assert.deepEqual(new Set(first.adapter.calls.map(call => call.sessionId)), new Set([parent.id, child.id]));
    assert.equal(child.session.header.origin, "subagent");
    for (const agent of [parent, child]) {
      const last = agent.session.snapshotEvents().filter(event => event.type === "turn/end").at(-1);
      assert.equal(last?.data.reason.kind, "aborted");
    }
  } finally { await first.dispose(); }

  const second = await start(root, true);
  try {
    for await (const { items } of second.recovery.watch(t.signal)) {
      assert.deepEqual(items.map(item => item.sessionId), [parent.id]);
      if (items[0].status === "resuming" || items[0].status === "queued") continue;
      assert.equal(items[0].status, "resumed", JSON.stringify(items));
      assert.equal(items[0].error, undefined);
      break;
    }
    const resumed = second.agents.get(parent.id);
    assert.ok(resumed);
    await resumed.whenIdle();
    assert.deepEqual(sources(resumed).filter(kind => kind === "user" || kind === "session-auto-resume"), ["user", "session-auto-resume"]);
    assert.equal(resumed.session.snapshotEvents().filter(event => event.type === "assistant/message").length, 1);
    assert.deepEqual(second.adapter.calls.map(call => call.sessionId), [parent.id]);
    assert.equal(second.agents.get(child.id), undefined);
    // Native settlement wakes the parent after the child itself becomes idle.
    const settled = Promise.withResolvers<void>();
    second.ctx.on("subagent/end", info => { if (info.id === child.id) settled.resolve(); }, { global: true });
    const message = "Continue the interrupted child task";
    await second.subagents.sendMessage(resumed, child.id, [{ type: "text", text: message }], { signal: t.signal });
    const continued = second.agents.get(child.id);
    assert.ok(continued);
    await continued.whenIdle();
    assert.equal(second.subagents.rootOf(continued), resumed);
    assert.equal(second.ctx.dsmmNativeAdmission.invocation(continued)?.target, "dsmm-code-search");
    assert.equal(sources(continued).includes("session-auto-resume"), false);
    assert.equal(continued.session.snapshotEvents().filter(event => event.type === "assistant/message").length, 1);
    const requests = second.adapter.calls.filter(call => call.sessionId === child.id);
    assert.equal(requests.length, 1);
    assert.ok(JSON.stringify(requests[0].messages).includes(message));
    await settled.promise;
    await resumed.whenIdle();
    assert.equal(sources(resumed).filter(kind => kind === "session-auto-resume").length, 1);
    assert.equal(resumed.session.snapshotEvents().filter(event => event.type === "assistant/message").length, 2);
    await second.ctx.sessionPersistence.flush();
  } finally { await second.dispose(); }

  const third = await start(root, true);
  try {
    let candidates: string[] | undefined;
    for await (const { items } of third.recovery.watch(t.signal)) {
      candidates = items.map(item => item.sessionId);
      break;
    }
    assert.deepEqual(candidates, []);
    assert.equal(third.agents.get(parent.id), undefined);
    assert.equal(third.agents.get(child.id), undefined);
    assert.equal(third.adapter.calls.length, 0);
  } finally { await third.dispose(); }
});

function sources(agent: Agent): string[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === "user/message" ? [event.data.source.kind] : []);
}
