import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Context } from "@deepseek-ai/cordis";
import * as JsonlSessionPersistence from "@deepseek-ai/dsh-session-persistence-jsonl";
import { SessionId } from "@deepseek-ai/dsh-session";
import { SessionStore, pluginRecordOf } from "@deepseek-ai/dsh-session-store";
import * as SqliteSessionPersistence from "@deepseek-ai/dsh-session-persistence-sqlite";
import { PersistedSessionDataService } from "@deepseek-ai/dsh-session-data-persisted";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { appendModeRecord, appendModelSelectionRecord, appendRolePolicyRecord, appendSubagentRoutingRecord,
  readDelegationCeiling, readModelSelectionRecord, readSubagentRoutingRecord } from "../src/session-metadata.ts";
import { nativeRoutingFixture, runFixtureTurn } from "./native-routing-fixture.ts";
import { sessionEvents } from "../src/session-scope.ts";
import { isDeepworkActive } from "../src/state.ts";

const backends = [["JSONL", JsonlSessionPersistence], ["SQLite", SqliteSessionPersistence]] as const;

for (const [name, persistence] of backends) test(`official ${name} preserves model-hidden DSMM plugin records and native messages`, async t => {
  const root = await mkdtemp(join(tmpdir(), "dsmm-native-records-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const policy = { version: 1, role: "dsmm-reviewer", policy: "a".repeat(64) } as const;
  const route = { provider: "fixture", model: "selected" };
  const routing = { version: 1, enabled: true, profileScope: "selected", profileId: "focus" } as const;
  const id = SessionId("dsmm-plugin-records");
  const writerContext = new Context();
  let messages;
  try {
    await writerContext.plugin(persistence, { root, compression: "none" }).await();
    await writerContext.plugin(PersistedSessionDataService).await();
    await writerContext.plugin(SessionStore).await();
    const writerData = await writerContext.sessionData.create(id);
    const session = writerContext.sessions.prepare(writerData, { mode: "create" });
    await writerData.flush();
    const detachWriter = writerContext.sessions.enter(session);
    try {
      writerContext.sessions.announce(session);
      appendModeRecord(session, true);
      appendRolePolicyRecord(session, policy);
      const selection = session.append("model/selection", route);
      appendModelSelectionRecord(session, { version: 1, source: "dsmm-selection", selectionSeq: selection.seq, route });
      appendSubagentRoutingRecord(session, routing);
      session.append("user/message", createUserMessage({ content: [{ type: "text", text: "preserved native input" }], source: { kind: "user" } }), { surfaceOp: "append" });
      await writerContext.sessions.flush(session);
      messages = session.deriveMessages();
    } finally {
      detachWriter();
      await writerData.close();
    }
  } finally { await writerContext.fiber.dispose(); }

  const readerContext = new Context();
  try {
    await readerContext.plugin(persistence, { root, compression: "none" }).await();
    await readerContext.plugin(PersistedSessionDataService).await();
    await readerContext.plugin(SessionStore).await();
    const readerData = await readerContext.sessionData.open(id, { mode: "write" });
    const restored = readerContext.sessions.prepare(readerData, { mode: "restore" });
    await readerData.flush();
    const detachReader = readerContext.sessions.enter(restored);
    try {
      readerContext.sessions.announce(restored);
      const events = restored.snapshotEvents();
      for (const index of [0, 1, 3, 4]) assert.equal(events[index]?.ignorable, true);
      assert.deepEqual(pluginRecordOf(events[1])?.data, policy);
      assert.equal(events[2].type, "model/selection");
      assert.deepEqual(readModelSelectionRecord(events[3]), { version: 1, source: "dsmm-selection", selectionSeq: events[2].seq, route, recordSeq: events[3].seq });
      assert.deepEqual(pluginRecordOf(events[4])?.data, routing);
      assert.deepEqual(readSubagentRoutingRecord(restored), { ...routing, encouragementPolicy: null });
      assert.equal(isDeepworkActive(sessionEvents(restored)), true);
      assert.deepEqual(restored.deriveMessages(), messages);
      assert.equal(restored.deriveMessages().length, 1);
    } finally {
      detachReader();
      await readerData.close();
    }
  } finally { await readerContext.fiber.dispose(); }
});

for (const [name] of backends) test(`${name} cold resume preserves the child's own delegation ceiling and original task`, async t => {
  const profileDir = await mkdtemp(join(tmpdir(), "dsmm-cold-session-"));
  t.after(() => rm(profileDir, { recursive: true, force: true }));
  const options = { profileDir, persistenceRoot: join(profileDir, "sessions"), persistence: name === "SQLite" ? "sqlite" : true,
    controller: true, dsmmLlm: true, nativePermissionSettings: true } as const;
  const config = { presets: { root: join(profileDir, "presets") }, lsp: { enabled: false },
    subagents: { enableRunInBackground: true, backgroundMode: "continuable" as const } };
  const writer = await nativeRoutingFixture(config, options);
  let original;
  try {
    const parent = await writer.create({ agentPreset: "dsmm-orchestrator", cwd: profileDir });
    const child = await writer.createAuxiliary("dsmm-code-search", undefined, "continuable", parent,
      { prompt: [{ type: "text", text: "Find the durable search target" }] });
    await runFixtureTurn(child);
    assert.ok(writer.adapter.calls.some(call => call.sessionId === child.id));
    const ceiling = readDelegationCeiling(child.session);
    assert.ok(ceiling);
    assert.equal(ceiling.childId, child.id);
    assert.equal(ceiling.creatorId, parent.id);
    assert.equal(ceiling.readOnly, true);
    await writer.releaseAuxiliary(child);
    await writer.ctx.sessionPersistence.flush();
    original = { parentId: parent.id, childId: child.id, ceiling };
  } finally { await writer.dispose(); }

  const reader = await nativeRoutingFixture(config, { ...options, reopenProfile: true });
  try {
    const errors: unknown[] = [];
    reader.ctx.on("agent/error", ({ error }) => { errors.push(error); }, { global: true });
    const result = await reader.ctx.sessionController.resolveAgent(original.parentId);
    if ("error" in result) throw result.error;
    assert.equal(reader.agents.get(original.childId), undefined);
    await reader.subagents.sendMessage(result.agent, original.childId, [{ type: "text", text: "Continue the search" }], { signal: new AbortController().signal });
    const resumed = reader.agents.get(original.childId);
    assert.ok(resumed);
    await resumed.whenIdle();
    assert.equal(reader.subagents.rootOf(resumed), result.agent);
    assert.equal(reader.ctx.dsmmNativeAdmission.invocation(resumed)?.target, "dsmm-code-search");
    assert.deepEqual(readDelegationCeiling(resumed.session), original.ceiling);
    assert.deepEqual(errors, []);
    const call = reader.adapter.calls.find(call => call.sessionId === original.childId);
    assert.ok(call);
    assert.match(JSON.stringify(call.messages), /Find the durable search target/);
    assert.match(JSON.stringify(call.messages), /Continue the search/);
  } finally { await reader.dispose(); }
});
