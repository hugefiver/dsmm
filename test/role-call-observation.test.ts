import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { RemoteError } from "@deepseek-ai/dsh-typert-protocol";
import { setImmediate } from "node:timers/promises";
import type { DsmmProfileRuntime } from "../src/profile-runtime.ts";
import { RemoteStream } from "@deepseek-ai/dsh-api-gateway/client";
import type { RemoteStreamOptions } from "@deepseek-ai/dsh-api-gateway/client";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { RoleCallObservation, RoleCallObservationFrame } from "../src/role-control-types.ts";
import { RoleCallObservationController } from "../src/client/role-call-observations.ts";
import { parseRoleCallObservationFrame } from "../lib/role-control-remote.js";
import { parseDsmmInvocationView } from "../lib/profile-remote.js";
import { actualRoleTool } from "../lib/client/RoleToolView-data.js";
import { gate, nativeControlFixture, remoteErrorOf } from "./role-control-fixture.ts";
import { executeFixtureTool } from "./native-routing-fixture.ts";

async function open(fixture: Awaited<ReturnType<typeof nativeControlFixture>>, root: Agent, signal: AbortSignal) {
  return await fixture.ctx.typertGateway.stream({ namespace: "dsmmChildren", method: "observe",
    args: { sessionId: root.id }, peer: fixture.ctx.connection.browserPeer, signal }) as AsyncIterable<RoleCallObservationFrame>;
}

async function nextCall(iterator: AsyncIterator<RoleCallObservationFrame>, predicate: (call: RoleCallObservation) => boolean): Promise<RoleCallObservation> {
  for (let count = 0; count < 20; count++) {
    const next = await iterator.next();
    if (next.done) throw new Error("Role call stream ended before the expected call");
    const calls = next.value.type === "snapshot" ? next.value.calls : next.value.type === "update" ? [next.value.call] : [];
    const call = calls.find(predicate);
    if (call !== undefined) return call;
  }
  throw new Error("Role call stream exceeded its bounded update window");
}

async function nextRemoval(iterator: AsyncIterator<RoleCallObservationFrame>, callId: string): Promise<void> {
  for (let count = 0; count < 20; count++) {
    const next = await iterator.next();
    if (next.done) throw new Error("Role call stream ended before duplicate removal");
    if (next.value.type === "remove" && next.value.callId === callId) return;
  }
  throw new Error("Role call stream exceeded its duplicate-removal window");
}

async function collectCalls(iterator: AsyncIterator<RoleCallObservationFrame>, expected: ReadonlySet<string>): Promise<Map<string, RoleCallObservation>> {
  const calls = new Map<string, RoleCallObservation>();
  for (let count = 0; count < 60; count++) {
    const next = await iterator.next();
    if (next.done) throw new Error("Role call stream ended before all expected calls");
    if (next.value.type === "remove") calls.delete(next.value.callId);
    else for (const call of next.value.type === "snapshot" ? next.value.calls : [next.value.call]) calls.set(call.callId, call);
    if ([...expected].every(id => calls.get(id)?.actualRoute.status === "known")) return calls;
  }
  throw new Error("Role call stream exceeded its bounded multi-call window");
}

async function waitForSource<T>(source: { getSnapshot(): T; subscribe(listener: () => void): () => void }, predicate: (value: T) => boolean): Promise<T> {
  const current = source.getSnapshot();
  if (predicate(current)) return current;
  return await new Promise(resolve => {
    const stop = source.subscribe(() => {
      const value = source.getSnapshot();
      if (!predicate(value)) return;
      stop(); resolve(value);
    });
  });
}

function streamFactory(id = 1) {
  const generation = { getSnapshot: () => ({ id, host: { home: "C:/fixture" } }), subscribe: () => () => {} };
  return { $stream<Item>(options: RemoteStreamOptions<Item>) { return new RemoteStream<Item>({ generation }, options); } };
}

async function expectStreamEnd(iterator: AsyncIterator<RoleCallObservationFrame>): Promise<void> {
  let next: IteratorResult<RoleCallObservationFrame>;
  try { next = await iterator.next(); }
  catch (error) {
    const code = remoteErrorOf(error)?.code;
    assert.ok(code === "dsmm-children/refused" || code === "gateway/cancelled", `unexpected stream failure: ${String(code)}`);
    return;
  }
  assert.equal(next.done, true);
}

function goCard(meta: unknown) {
  const { "dsh-go/view": card, ...original } = meta as {
    "dsh-go/view": { v: number; type: string; label: string; expanded: boolean; children: { type: string; text: string }[] };
  };
  assert.ok(card);
  assert.equal(card.v, 2);
  assert.equal(card.type, "collapsible");
  assert.equal(card.expanded, false);
  assert.ok(card.label.length > 0 && card.label.length <= 200);
  assert.ok(card.children.length > 0 && card.children.every(child => child.type === "text" && child.text.length <= 2000));
  const json = JSON.stringify(card);
  assert.ok(Buffer.byteLength(json) <= 8192);
  assert.doesNotMatch(json, /Return a local answer|fixture complete|temperature|END|diagnostic|\\ud[89a-f][0-9a-f]{2}|\uFFFD/u);
  return { original, label: card.label, details: card.children.map(child => child.text).join("\n") };
}

async function execute(root: Agent, callId: string, options: { background?: boolean; category?: "dsmm-coding" | "dsmm-quick" } = {}) {
  return executeFixtureTool(root.ctx.tools, { agent: root, name: "dsmm_category", callId: ToolCallId(callId),
    arguments: { category: options.category ?? "dsmm-coding", description: callId, prompt: "Return a local answer",
      ...(options.background ? { run_in_background: true } : {}) }, signal: new AbortController().signal });
}

test("real Gateway publishes this activation route before foreground result and observer disposal does not cancel it", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture(), entered = gate(), held = gate(), observation = new AbortController();
  fixture.adapter.beforeStream = () => { entered.release(); return held.promise; };
  try {
    const root = await fixture.create(), stream = await open(fixture, root, observation.signal), iterator = stream[Symbol.asyncIterator]();
    const opening = await iterator.next();
    assert.ok(!opening.done && opening.value.type === "snapshot");
    let settled = false;
    const result = execute(root, "foreground-observed").then(value => { settled = true; return value; });
    await entered.promise;
    const live = await nextCall(iterator, call => call.callId === "foreground-observed" && call.actualRoute.status === "known" && call.runId !== undefined);
    assert.equal(settled, false);
    assert.equal(live.rootCallId, live.callId);
    assert.equal(live.delivery, "caller");
    assert.equal(live.phase, "active");
    assert.equal(live.actualRoute.status, "known");
    if (live.actualRoute.status === "known") assert.equal(live.actualRoute.route.model, fixture.adapter.calls[0].model);

    observation.abort();
    await iterator.return?.();
    assert.equal(settled, false, "disposing the observer must not dispose the activation");
    held.release();
    const completed = await result;
    assert.equal(completed.isError, false);

    const replayAbort = new AbortController(), replay = await open(fixture, root, replayAbort.signal), replayIterator = replay[Symbol.asyncIterator]();
    const frozen = await nextCall(replayIterator, call => call.callId === "foreground-observed");
    assert.equal(frozen.phase, "settled");
    assert.equal(frozen.stopReason, "completed");
    assert.equal(frozen.runId, live.runId);
    assert.deepEqual(frozen.actualRoute, live.actualRoute);

    await fixture.invoke("prompt", { sessionId: root.id, request: fixture.request(root, frozen.childId, "later activation") });
    const resumed = fixture.agents.get(SessionId(frozen.childId));
    if (resumed !== undefined) await resumed.whenIdle();
    const after = await open(fixture, root, new AbortController().signal), afterIterator = after[Symbol.asyncIterator]();
    const stillFrozen = await nextCall(afterIterator, call => call.callId === "foreground-observed");
    assert.deepEqual(stillFrozen, frozen, "later same-child headers cannot rewrite the old call");
    replayAbort.abort(); await replayIterator.return?.(); await afterIterator.return?.();
  } finally { held.release(); await fixture.dispose(); }
});

test("real stream and success meta whitelist route fields while the observation codec rejects extras", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture({ locale: "zh-Hans", roleRouting: { "dsmm-coding": { primary: {
    provider: "fixture", model: "whitelist-model", reasoningEffort: "high", temperature: 0.3, stop: ["END"],
  } } } }), abort = new AbortController();
  try {
    const root = await fixture.create(), stream = await open(fixture, root, abort.signal), iterator = stream[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).value?.type, "snapshot");
    const resultPromise = execute(root, "whitelist-call");
    const observed = await nextCall(iterator, call => call.callId === "whitelist-call" && call.actualRoute.status === "known");
    const result = await resultPromise;
    assert.equal(result.isError, false);
    assert.deepEqual(result.content, [{ type: "text", text: "fixture complete" }]);
    const { original, label, details } = goCard(result.meta);
    const invocation = parseDsmmInvocationView(original);
    assert.deepEqual(original, (result.value as { invocation: object }).invocation);
    assert.equal(label, "Coding: whitelist-call");
    for (const field of [invocation.level, "主配置", "whitelist-model", "high"]) assert.ok(details.includes(field), details);
    assert.equal(invocation.delivery, "caller");
    assert.equal(invocation.phase, "settled");
    assert.equal(invocation.stopReason, "completed");
    assert.deepEqual(invocation.routeComparison?.liveRoute, observed.actualRoute);
    assert.doesNotMatch(JSON.stringify(result.meta), /Return a local answer|fixture complete|temperature|END|diagnostic/u);
    assert.deepEqual(actualRoleTool("dsmm_category", result.meta, false), invocation);
    assert.throws(() => parseDsmmInvocationView(result.meta), TypeError);
    assert.deepEqual(Object.keys(observed.initialRoute.status === "known" ? observed.initialRoute.route : {}).sort(), ["model", "provider", "reasoningEffort"]);
    assert.ok(Object.keys(observed.actualRoute.status === "known" ? observed.actualRoute.route : {}).every(key => ["model", "provider", "reasoningEffort"].includes(key)));
    const meta = result.meta as { route?: object; routeComparison?: { initialRoute: { status: string; route?: object }; liveRoute: { status: string; route?: object } } };
    assert.deepEqual(Object.keys(meta.route ?? {}).sort(), ["model", "provider", "reasoningEffort"]);
    assert.deepEqual(Object.keys(meta.routeComparison?.initialRoute.route ?? {}).sort(), ["model", "provider", "reasoningEffort"]);
    assert.throws(() => parseRoleCallObservationFrame({ type: "update", sessionId: root.id, admissionEpoch: observed.parentAdmissionEpoch,
      call: { ...observed, initialRoute: { status: "known", source: "invocation-capture", route: {
        provider: "fixture", model: "leak", reasoningEffort: "high", temperature: 0.7,
      } } } }), TypeError);
  } finally { abort.abort(); await fixture.dispose(); }
});

test("a background receipt never waits indefinitely or reports a configured model as observed", { timeout: 10000 }, async () => {
  const fixture = await nativeControlFixture({ locale: "en" }), held = gate();
  try {
    const root = await fixture.create();
    fixture.ctx.on("agent/pre-step", async (frame, next) => {
      if (frame.agent !== root) await held.promise;
      return next();
    }, { global: true, prepend: true });
    const result = await execute(root, "slow-start", { background: true });
    assert.equal(result.isError, false);
    assert.equal(fixture.adapter.calls.length, 0);
    assert.match(goCard(result.meta).details, /→ Not observed/u);
  } finally { held.release(); await fixture.dispose(); }
});

test("native background role receipt logs the original invocation and full description", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture({ locale: "en", subagents: { toolTopology: "parameterized" } }), held = gate();
  fixture.adapter.beforeStream = () => held.promise;
  try {
    const root = await fixture.create(), description = "审查🔎".repeat(2000);
    const args = { role: "dsmm-reviewer", description, prompt: "Return a local answer", run_in_background: true };
    const callId = ToolCallId("go-receipt");
    const batch = await root.ctx.tools.execute({ agent: root, signal: new AbortController().signal, log: { turn: 1, step: 1 },
      calls: [{ type: "tool-call", id: callId, name: "dsmm_role", arguments: JSON.stringify(args) }] });
    const result = batch.results[0].result;
    assert.equal(result.isError, false);
    const logged = root.session.snapshotEvents().find(event => event.type === "tool/result" && event.data.message.toolCallId === callId);
    assert.ok(logged?.type === "tool/result");
    assert.deepEqual(logged.data.meta, result.meta);
    const { invocation } = result.value as { invocation: { label: string; delivery: string; stopReason?: string; routeComparison: object } };
    const { original, label, details } = goCard(logged.data.meta);
    assert.deepEqual(original, invocation);
    assert.match(label, /^Reviewer: 审查🔎/u);
    assert.doesNotMatch(label, /dsmm-/u);
    assert.match(details, /Status: Background accepted/u);
    assert.partialDeepStrictEqual(original, { routeComparison: { liveRoute: { status: "known", route: { model: fixture.adapter.calls[0].model } } } });
    assert.ok(details.includes(`→ ${fixture.adapter.calls[0].model}`), details);
    assert.equal(invocation.label, description);
    assert.equal(invocation.delivery, "parent");
    assert.equal(invocation.stopReason, undefined);
    assert.match(result.content[0].type === "text" ? result.content[0].text : "", /^accepted subagent /u);
    assert.equal(actualRoleTool("dsmm_role", result.meta, false), undefined);
    const present = root.ctx.tools.get("dsmm_role", root)!.output.presentationMeta!;
    const unknown = { ...invocation, routeComparison: { ...invocation.routeComparison, liveRoute: { status: "unknown", reason: "not-observed" } } };
    assert.match(goCard(present(args, { invocation: unknown })).details, /Not observed/u);
    const oversized = { ...unknown, routeComparison: { ...unknown.routeComparison,
      liveRoute: { status: "known", source: "own-native-request-header", route: { provider: "fixture", model: "模".repeat(3000) } } } };
    const large = goCard(present(args, { invocation: oversized }));
    assert.match(large.details, /模+…/u);
    assert.deepEqual(large.original, oversized);
  } finally { held.release(); await fixture.dispose(); }
});

test("logged foreground reuse replaces a settled call before the next result but overlapping reuse removes it", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture(), abort = new AbortController(), held = gate();
  try {
    const root = await fixture.create(), callId = ToolCallId("logged-repeat");
    const logged = async (step: number) => {
      const batch = await root.ctx.tools.execute({ agent: root, signal: new AbortController().signal, log: { turn: 1, step },
        calls: [{ type: "tool-call", id: callId, name: "dsmm_category", arguments: JSON.stringify({
          category: "dsmm-coding", description: `Call ${step}`, prompt: "Return a local answer",
        }) }] });
      const result = batch.results[0].result;
      assert.equal(result.isError, false);
      return result.meta as { childId: string; routeComparison: { childId: string } };
    };
    const first = await logged(1);
    const stream = await open(fixture, root, abort.signal), iterator = stream[Symbol.asyncIterator]();
    const settled = await nextCall(iterator, call => call.callId === callId);
    assert.equal(settled.phase, "settled");
    assert.equal(settled.childId, first.childId);

    fixture.adapter.beforeStream = () => held.promise;
    const second = logged(2);
    const live = await nextCall(iterator, call => call.callId === callId && call.actualRoute.status === "known");
    assert.equal(live.phase, "active");
    assert.notEqual(live.childId, first.childId);
    assert.equal(root.session.snapshotEvents().filter(event => event.type === "tool/result" && event.data.message.toolCallId === callId).length, 1);

    const overlapping = logged(3);
    await nextRemoval(iterator, callId);
    held.release();
    const [secondMeta, thirdMeta] = await Promise.all([second, overlapping]);
    assert.equal(secondMeta.childId, live.childId);
    assert.notEqual(thirdMeta.childId, live.childId);
    for (const meta of [first, secondMeta, thirdMeta]) assert.equal(meta.routeComparison.childId, meta.childId);
  } finally { abort.abort(); held.release(); await fixture.dispose(); }
});

test("same-session repeated callId executes and removes ambiguous live projection while each result keeps exact child evidence", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture(), abort = new AbortController();
  try {
    const root = await fixture.create(), stream = await open(fixture, root, abort.signal), iterator = stream[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).value?.type, "snapshot");
    const first = await execute(root, "repeat-call");
    assert.equal(first.isError, false);
    const firstMeta = first.meta as { childId?: string; routeComparison?: { childId: string } } | undefined;
    assert.ok(firstMeta?.childId);
    const secondResult = execute(root, "repeat-call");
    await nextRemoval(iterator, "repeat-call");
    const second = await secondResult;
    assert.equal(second.isError, false);
    const secondMeta = second.meta as { childId?: string; routeComparison?: { childId: string } } | undefined;
    assert.ok(secondMeta?.childId);
    assert.notEqual(secondMeta.childId, firstMeta.childId);
    assert.equal(firstMeta.routeComparison?.childId, firstMeta.childId);
    assert.equal(secondMeta.routeComparison?.childId, secondMeta.childId);
    const replay = await open(fixture, root, new AbortController().signal), replayIterator = replay[Symbol.asyncIterator]();
    const snapshot = await replayIterator.next();
    assert.ok(!snapshot.done && snapshot.value.type === "snapshot");
    if (snapshot.value.type === "snapshot") assert.equal(snapshot.value.calls.some(call => call.callId === "repeat-call"), false);
    await replayIterator.return?.();
  } finally { abort.abort(); await fixture.dispose(); }
});

test("independent root calls retain call identity and same callId is isolated by parent session", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture(), held = gate();
  fixture.adapter.beforeStream = () => held.promise;
  const abortA = new AbortController(), abortB = new AbortController();
  try {
    const parentA = await fixture.create(), parentB = await fixture.create();
    const streamA = await open(fixture, parentA, abortA.signal), iteratorA = streamA[Symbol.asyncIterator]();
    const streamB = await open(fixture, parentB, abortB.signal), iteratorB = streamB[Symbol.asyncIterator]();
    assert.equal((await iteratorA.next()).value?.type, "snapshot");
    assert.equal((await iteratorB.next()).value?.type, "snapshot");
    const results = await Promise.all([
      execute(parentA, "shared-call", { background: true }), execute(parentB, "shared-call", { background: true }),
      execute(parentA, "ptc-a", { background: true }),
      execute(parentA, "ptc-b", { background: true }),
    ]);
    assert.ok(results.every(result => !result.isError));
    const [callsA, callsB] = await Promise.all([
      collectCalls(iteratorA, new Set(["shared-call", "ptc-a", "ptc-b"])),
      collectCalls(iteratorB, new Set(["shared-call"])),
    ]);
    assert.equal(callsA.size, 3);
    assert.equal(callsB.size, 1);
    assert.equal(callsA.get("shared-call")?.parentSessionId, parentA.id);
    assert.equal(callsB.get("shared-call")?.parentSessionId, parentB.id);
    assert.notEqual(callsA.get("shared-call")?.childId, callsB.get("shared-call")?.childId);
    assert.equal(callsA.get("ptc-a")?.rootCallId, "ptc-a");
    assert.equal(callsA.get("ptc-b")?.rootCallId, "ptc-b");
    assert.notEqual(callsA.get("ptc-a")?.callId, callsA.get("ptc-b")?.callId);
    assert.equal(callsA.get("ptc-a")?.delivery, "parent");
    assert.equal(callsA.get("ptc-b")?.phase, "active");
  } finally {
    abortA.abort(); abortB.abort(); held.release();
    await fixture.dispose();
  }
});

test("real Gateway observes nested child delegation without widening child control authority", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture({ subagents: { maxDepth: 3 } }), held = gate(), abort = new AbortController();
  fixture.adapter.beforeStream = () => held.promise;
  try {
    const root = await fixture.create(), child = await fixture.start(root, "Nested parent");
    const stream = await open(fixture, child, abort.signal), iterator = stream[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).value?.type, "snapshot");
    const result = await execute(child, "nested-call", { background: true, category: "dsmm-quick" });
    assert.equal(result.isError, false, JSON.stringify(result));
    const nested = await nextCall(iterator, call => call.callId === "nested-call" && call.actualRoute.status === "known");
    assert.equal(nested.parentSessionId, child.id);
    assert.notEqual(nested.childId, child.id);
    await assert.rejects(fixture.invoke("describe", { sessionId: child.id }), error => {
      const refusal = remoteErrorOf(error);
      return refusal?.code === "dsmm-children/refused" && refusal.details.code === "not-owned";
    });
    abort.abort(); await iterator.return?.(); held.release();
    await fixture.subagents.drainDescendants([root]);
    await assert.rejects(open(fixture, child, new AbortController().signal), error => {
      const refusal = remoteErrorOf(error);
      const code = refusal?.code === "dsmm-children/refused" ? refusal.details.code : undefined;
      return code === "not-found" || code === "not-owned";
    });
  } finally { abort.abort(); held.release(); await fixture.dispose(); }
});

test("observation stream continuously authenticates connection and admission lifetimes", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture();
  try {
    const root = await fixture.create(), firstAbort = new AbortController();
    const first = await open(fixture, root, firstAbort.signal), firstIterator = first[Symbol.asyncIterator]();
    assert.equal((await firstIterator.next()).value?.type, "snapshot");
    await fixture.replaceConnection();
    await expectStreamEnd(firstIterator);

    const second = await open(fixture, root, new AbortController().signal), secondIterator = second[Symbol.asyncIterator]();
    assert.equal((await secondIterator.next()).value?.type, "snapshot");
    await fixture.dsmmFiber.dispose();
    await expectStreamEnd(secondIterator);
  } finally { await fixture.dispose(); }
});

test("production client source consumes real Gateway frames and fences connection replacement", { timeout: 20000 }, async () => {
  const fixture = await nativeControlFixture(), held = gate(), controller = new RoleCallObservationController();
  fixture.adapter.beforeStream = () => held.promise;
  try {
    const root = await fixture.create(), callId = randomUUID();
    const gatewayOpen = async function* (sessionId: string, signal: AbortSignal): AsyncIterable<RoleCallObservationFrame> {
      const stream = await fixture.ctx.typertGateway.stream({ namespace: "dsmmChildren", method: "observe", args: { sessionId },
        peer: fixture.ctx.connection.browserPeer, signal });
      yield* stream as AsyncIterable<RoleCallObservationFrame>;
    };
    const generation = { getSnapshot: () => ({ id: 1, host: { home: "C:/fixture" } }), subscribe: () => () => {} };
    const firstFactory = { $stream<Item>(options: RemoteStreamOptions<Item>) { return new RemoteStream<Item>({ generation }, options); } };
    const unbindFirst = controller.bindConnection(firstFactory, gatewayOpen);
    const source = controller.source(root.id), stop = source.subscribe(() => {});
    await waitForSource(source, state => state.status === "live");
    const result = await execute(root, callId, { background: true });
    assert.equal(result.isError, false);
    const live = await waitForSource(source, state => state.calls.get(callId)?.actualRoute.status === "known");
    const observed = live.calls.get(callId)!;
    assert.equal(observed.delivery, "parent");
    assert.equal(observed.phase, "active");

    await fixture.replaceConnection();
    const unavailable = await waitForSource(source, state => state.status === "unavailable");
    assert.deepEqual(unavailable.calls.get(callId)?.actualRoute, { status: "unknown", reason: "not-observed" });
    assert.equal(unavailable.calls.get(callId)?.phase, "active");

    const secondGeneration = { ...generation, getSnapshot: () => ({ id: 2, host: { home: "C:/fixture" } }) };
    const secondFactory = { $stream<Item>(options: RemoteStreamOptions<Item>) { return new RemoteStream<Item>({ generation: secondGeneration }, options); } };
    const unbindSecond = controller.bindConnection(secondFactory, gatewayOpen);
    assert.equal(source.getSnapshot().calls.size, 0, "new connection identity clears the old cache before accepting frames");
    unbindFirst();
    const replaced = await waitForSource(source, state => state.status === "live" && state.calls.get(callId)?.runId === observed.runId);
    assert.equal(replaced.calls.get(callId)?.parentAdmissionEpoch, observed.parentAdmissionEpoch);
    controller.dispose();
    assert.equal(fixture.agents.get(SessionId(observed.childId))?.status, "running", "client source disposal must not cancel activation");
    stop(); unbindSecond();
  } finally { controller.dispose(); held.release(); await fixture.dispose(); }
});

test("real Gateway source retries missing and pre-admission ownership only on relevant new hints", { timeout: 20000 }, async t => {
  const fixture = await nativeControlFixture(), admission = gate(), held = gate(), controller = new RoleCallObservationController();
  const runtime = fixture.ctx.get("dsmmProfileRuntime") as unknown as DsmmProfileRuntime;
  const prepare = runtime.prepareRoot.bind(runtime);
  t.mock.method(runtime, "prepareRoot", async (...args: Parameters<DsmmProfileRuntime["prepareRoot"]>) => { await admission.promise; return prepare(...args); });
  fixture.adapter.beforeStream = () => held.promise;
  const id = SessionId("observation-before-admission");
  let opens = 0, creating: ReturnType<typeof fixture.create> | undefined;
  try {
    controller.bindConnection(streamFactory(), async function* (sessionId, signal) {
      opens++;
      yield* await fixture.ctx.typertGateway.stream({ namespace: "dsmmChildren", method: "observe", args: { sessionId }, peer: fixture.ctx.connection.browserPeer, signal }) as AsyncIterable<RoleCallObservationFrame>;
    });
    const source = controller.source(id), stop = source.subscribe(() => {});
    const absent = await waitForSource(source, state => state.issue?.code === "not-found");
    assert.deepEqual(absent.issue, { kind: "domain", code: "not-found", field: "sessionId" });
    controller.observeSessionAvailability("foreign-session", true);
    controller.observeSessionAvailability(id, false);
    await setImmediate(); assert.equal(opens, 1);
    creating = fixture.create({}, undefined, { sessionId: id });
    for (let i = 0; i < 1000 && fixture.agents.get(id) === undefined; i++) await setImmediate();
    controller.observeSessionAvailability(id, true);
    await waitForSource(source, state => state.issue?.code === "not-owned" && state.status === "unavailable");
    assert.equal(opens, 2);
    controller.observeSessionAvailability(id, true);
    await waitForSource(source, state => state.status === "unavailable");
    assert.equal(opens, 3, "each later true can reauthenticate pre-admission ownership once");
    await setImmediate(); assert.equal(opens, 3, "no hint means no automatic domain retry");
    admission.release(); const root = await creating;
    controller.observeSessionAvailability(id, true);
    await waitForSource(source, state => state.status === "live");
    assert.equal(source.getSnapshot().issue, undefined);
    const result = await execute(root, "recovered-observation", { background: true });
    assert.equal(result.isError, false);
    const live = await waitForSource(source, state => state.calls.get("recovered-observation")?.actualRoute.status === "known");
    assert.equal(live.calls.get("recovered-observation")?.childId, (result.meta as { childId: string }).childId);
    controller.observeSessionAvailability(id, true); await setImmediate(); assert.equal(opens, 4, "healthy live streams stay attached");
    stop(); controller.observeSessionAvailability(id, true); await setImmediate(); assert.equal(opens, 4);
  } finally { admission.release(); held.release(); controller.dispose(); await creating?.catch(() => {}); await fixture.dispose(); }
});

test("source recovery retains settled evidence, invalidates active routes and replaces the admission baseline", { timeout: 10000 }, async () => {
  const controller = new RoleCallObservationController(), fail = gate(), recover = gate(), close = gate();
  const route = { provider: "fixture", model: "observed" };
  const active: RoleCallObservation = { parentSessionId: "root", parentAdmissionEpoch: "a".repeat(64), callId: "active", rootCallId: "active", childId: "child-active",
    role: "dsmm-coding", level: "normal", routeSource: "primary", delivery: "parent", phase: "active",
    initialRoute: { status: "known", source: "invocation-capture", route }, actualRoute: { status: "known", source: "own-native-request-header", route } };
  const settled: RoleCallObservation = { ...active, callId: "settled", rootCallId: "settled", childId: "child-settled", phase: "settled", stopReason: "completed" };
  let opens = 0;
  controller.bindConnection(streamFactory(), async function* () {
    if (++opens === 1) {
      yield { type: "snapshot", sessionId: "root", admissionEpoch: active.parentAdmissionEpoch, calls: [active, settled] };
      await fail.promise; throw new RemoteError("dsmm-children/refused", "private", { code: "not-owned" });
    }
    await recover.promise;
    yield { type: "snapshot", sessionId: "root", admissionEpoch: "b".repeat(64), calls: [] };
    await close.promise;
    yield { type: "update", sessionId: "foreign", admissionEpoch: "b".repeat(64), call: active };
  });
  const source = controller.source("root"), stop = source.subscribe(() => {});
  try {
    await waitForSource(source, state => state.status === "live"); fail.release();
    await waitForSource(source, state => state.status === "unavailable");
    assert.deepEqual(source.getSnapshot().calls.get("active")?.actualRoute, { status: "unknown", reason: "not-observed" });
    assert.deepEqual(source.getSnapshot().calls.get("settled"), settled);
    controller.observeSessionAvailability("root", true);
    assert.equal(source.getSnapshot().status, "connecting");
    assert.deepEqual(source.getSnapshot().calls.get("settled"), settled);
    recover.release(); await waitForSource(source, state => state.status === "live");
    assert.equal(source.getSnapshot().calls.size, 0, "new admission snapshots do not merge cached calls");
    assert.equal(source.getSnapshot().issue, undefined);
    close.release(); await waitForSource(source, state => state.status === "unavailable");
    assert.deepEqual(source.getSnapshot().issue, { kind: "protocol", code: "invalid-frame" });
    await setImmediate(); assert.equal(opens, 2);
  } finally { fail.release(); recover.release(); close.release(); stop(); controller.dispose(); }
});

test("binding, last unsubscribe and permanent dispose fence queued hints, late frames and old finalizers", { timeout: 10000 }, async () => {
  const controller = new RoleCallObservationController(), late = gate(), close = gate();
  let opens = 0;
  const unbind = controller.bindConnection(streamFactory(), async function* () {
    opens++; await late.promise;
    yield { type: "snapshot", sessionId: "root", admissionEpoch: "a".repeat(64), calls: [] };
    throw new Error("old stream failure");
  });
  const source = controller.source("root"), stop = source.subscribe(() => {});
  controller.observeSessionAvailability("root", true);
  unbind(); controller.observeSessionAvailability("root", true);
  assert.equal(opens, 1);
  const unbindNew = controller.bindConnection(streamFactory(2), async function* (_sessionId, signal) {
    opens++;
    yield { type: "snapshot", sessionId: "root", admissionEpoch: "b".repeat(64), calls: [] };
    await Promise.race([close.promise, new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))]);
  });
  try {
    await waitForSource(source, state => state.status === "live");
    late.release(); await setImmediate();
    assert.equal(source.getSnapshot().admissionEpoch, "b".repeat(64));
    assert.equal(source.getSnapshot().status, "live"); assert.equal(opens, 2);
    unbind(); assert.equal(source.getSnapshot().status, "live", "old unbind cannot revoke the replacement");
    stop(); controller.observeSessionAvailability("root", true); await setImmediate(); assert.equal(opens, 2);
    const resubscribe = source.subscribe(() => {});
    await waitForSource(source, state => state.status === "live"); assert.equal(opens, 3);
    controller.dispose();
    const state = source.getSnapshot();
    controller.observeSessionAvailability("root", true); unbindNew();
    controller.bindConnection(streamFactory(3), async function* () { opens++; });
    source.subscribe(() => {}); controller.source("new-after-dispose").subscribe(() => {});
    await setImmediate(); assert.equal(opens, 3); assert.equal(source.getSnapshot(), state);
    resubscribe();
  } finally { late.release(); close.release(); stop(); controller.dispose(); }
});

test("source rejects updates without a baseline and admission changes within one physical generation", { timeout: 10000 }, async t => {
  for (const baseline of [false, true]) await t.test(baseline ? "changed-admission" : "missing-snapshot", async () => {
    const controller = new RoleCallObservationController();
    let opens = 0;
    controller.bindConnection(streamFactory(), async function* () {
      opens++;
      if (baseline) yield { type: "snapshot", sessionId: "root", admissionEpoch: "a".repeat(64), calls: [] };
      yield { type: "remove", sessionId: "root", admissionEpoch: "b".repeat(64), callId: "unrelated-call" };
    });
    const source = controller.source("root"), stop = source.subscribe(() => {});
    try {
      await waitForSource(source, state => state.status === "unavailable" && state.issue !== undefined);
      assert.deepEqual(source.getSnapshot().issue, { kind: "protocol", code: "invalid-frame" });
      assert.equal(source.getSnapshot().calls.size, 0);
      await setImmediate(); assert.equal(opens, 1);
    } finally { stop(); controller.dispose(); }
  });
});

test("source diagnostics reject malformed domain details and never retain arbitrary errors", { timeout: 10000 }, async () => {
  const controller = new RoleCallObservationController();
  controller.bindConnection(streamFactory(), async function* () {
    throw new RemoteError("dsmm-children/refused", "private error payload", { code: "not-owned", secret: "do not retain" } as never);
  });
  const source = controller.source("root"), stop = source.subscribe(() => {});
  try {
    await waitForSource(source, state => state.status === "unavailable" && state.issue !== undefined);
    assert.deepEqual(source.getSnapshot().issue, { kind: "protocol", code: "invalid-error" });
  } finally { stop(); controller.dispose(); }
});

test("in-flight hints coalesce into one retry and a successful snapshot consumes every preceding hint", { timeout: 10000 }, async () => {
  const controller = new RoleCallObservationController(), first = gate(), second = gate(), end = gate();
  let opens = 0;
  controller.bindConnection(streamFactory(), async function* () {
    const attempt = ++opens;
    if (attempt < 3) {
      await (attempt === 1 ? first : second).promise;
      throw new RemoteError("dsmm-children/refused", "private message and stack", { code: "not-owned", field: "sessionId" });
    }
    yield { type: "snapshot", sessionId: "root", admissionEpoch: "a".repeat(64), calls: [] };
    await end.promise;
    throw new Error("private transport payload");
  });
  const source = controller.source("root"), stop = source.subscribe(() => {});
  try {
    controller.observeSessionAvailability("root", true); controller.observeSessionAvailability("root", true);
    first.release();
    for (let i = 0; i < 1000 && opens !== 2; i++) await setImmediate();
    assert.equal(opens, 2); assert.equal(source.getSnapshot().status, "connecting");
    second.release();
    const failure = await waitForSource(source, state => state.status === "unavailable");
    assert.deepEqual(failure.issue, { kind: "domain", code: "not-owned", field: "sessionId" });
    await setImmediate(); assert.equal(opens, 2);
    controller.observeSessionAvailability("root", true);
    controller.observeSessionAvailability("root", true);
    await waitForSource(source, state => state.status === "live");
    controller.observeSessionAvailability("root", true);
    end.release();
    await waitForSource(source, state => state.status === "unavailable");
    assert.deepEqual(source.getSnapshot().issue, { kind: "transport", code: "internal" });
    await setImmediate(); assert.equal(opens, 3);
  } finally { first.release(); second.release(); end.release(); stop(); controller.dispose(); }
});
