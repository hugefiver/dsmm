import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { nativeRootLlmFixture, loadNative } from "./native-root-llm-fixture.mjs";
import { sessionEvents } from "../src/session-scope.ts";

test("plain native Root turns refresh a direct permission file edit before admitting the next model call", { timeout: 40000 }, async t => {
  const f = await nativeRootLlmFixture(t, { defaultActive: false }, {
    globalConfig: { permissionControl: { outsideReads: "inherit" } },
  });
  const root = await f.create(), profiles = f.ctx.get("dsmmProfileRuntime"), permissions = f.ctx.get("dsmmPermissionController");
  const owner = f.ctx.get("dsmmCoreLlmOwner"), admission = profiles.admission(root);
  const frames = [];
  f.ctx.on("agent/request", (frame, next) => { frames.push(frame); return next(); }, { global: true });
  await f.run(root, "First plain native turn");
  assert.deepEqual(f.errors, []); assert.equal(f.bodies.length, 1);
  const previous = permissions.rules.getPolicy(), previousSignal = permissions.rules.signal;
  await writeFile(join(f.home, "plugins", "dsmm", "config.json"), JSON.stringify({ permissionControl: { outsideReads: "deny" } }));
  await f.run(root, "Second plain native turn after a direct file edit");
  await f.run(root, "Third plain native turn");
  assert.deepEqual(f.errors, []); assert.equal(f.bodies.length, 3);
  assert.equal(frames.length, 3); assert.ok(frames.every(frame => !frame.signal.aborted));
  assert.equal(previousSignal.aborted, true);
  assert.notEqual(permissions.rules.signal, previousSignal); assert.equal(permissions.rules.signal.aborted, false);
  assert.notEqual(permissions.rules.getPolicy().revision, previous.revision);
  assert.equal(permissions.rules.getPolicy().policy.outsideReads, "deny");
  assert.equal(permissions.rules.status().state, "synced");
  assert.equal(f.ctx.get("dsmmCoreLlmOwner"), owner);
  assert.equal(profiles.admission(root), admission);
  const events = sessionEvents(root.session);
  assert.equal(events.filter(event => event.type === "tool/result").length, 0);
  assert.equal(events.filter(event => event.type === "turn/end" && event.data.reason.kind === "completed").length, 3);
  const messages = events.filter(event => event.type === "assistant/message");
  assert.equal(messages.length, 3); assert.ok(messages.every(event => event.data.usage?.totalTokens === 7));
});

test("completed model calls release their permission fence before native tool refresh without cancelling the turn", { timeout: 40000 }, async t => {
  for (const enhanced of [false, true]) await t.test(enhanced ? "enhanced provider stream" : "stock prepared stream", async t => {
    let f, toolName, command, refreshFile = false, sends = 0;
    const fConfig = { permissionControl: { nativeCommands: { enabled: false, entries: [] } } };
    f = await nativeRootLlmFixture(t, { defaultActive: false }, {
      migrateShell: true, approvalPolicy: "never", globalConfig: fConfig,
      respond(body, res) {
        const tool = ++sends % 2 === 1;
        res.writeHead(200, { "content-type": "text/event-stream" });
        const base = { id: "permission-refresh", object: "chat.completion.chunk", created: 1, model: body.model };
        const delta = tool ? { role: "assistant", tool_calls: [{ index: 0, id: `output-${sends}`, type: "function", function: {
          name: toolName, arguments: JSON.stringify({ command, workdir: f.workspace, description: "Return the native output" }) } }] }
          : { role: "assistant", content: "native tool completed" };
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      },
    });
    const { symbols } = await loadNative("@deepseek-ai/cordis");
    const original = value => Reflect.get(value, symbols.original) ?? value;
    const permissions = f.ctx.get("dsmmPermissionController"), owner = f.ctx.get("dsmmCoreLlmOwner"), profiles = f.ctx.get("dsmmProfileRuntime");
    const kind = process.platform === "win32" ? "pwsh" : "bash";
    toolName = permissions.coverage().find(row => row.kind === kind)?.name;
    assert.ok(toolName);
    command = kind === "pwsh" ? "Write-Output 42" : "printf 42";
    const streams = [], executions = [], frames = [];
    f.ctx.on("agent/request", async (frame, next) => { frames.push(frame); return next(); }, { global: true });
    f.ctx.on("llm/stream", (request, next) => {
      const stream = next(), observed = { request, finished: false }; streams.push(observed);
      return (async function* () { try { yield* stream; } finally { observed.finished = true; } })();
    }, { global: true });
    f.ctx.on("tools/pre-execute", async (exec, next) => {
      if (exec.name !== toolName) return next();
      const observed = { streamFinished: streams.at(-1)?.finished, beforeAborted: exec.signal.aborted };
      if (refreshFile) {
        refreshFile = false;
        await writeFile(join(f.home, "plugins", "dsmm", "config.json"), JSON.stringify({ permissionControl: { nativeCommands: {
          enabled: false, entries: [{ id: "inactive-output", mode: "allow", sandboxMode: "danger-full-access",
            match: { tool: kind, commandPattern: command, workingDirectory: f.workspace } }],
        } } }));
      }
      const decision = await next();
      executions.push({ ...observed, decision, afterAborted: exec.signal.aborted, policy: permissions.rules.getPolicy(), signal: permissions.rules.signal });
      return decision;
    }, { prepend: true, global: true });
    const route = enhanced ? { provider: "local", model: "root-model", lifecycle_probe: false } : undefined;
    const control = await f.create(undefined, route); await f.run(control);
    assert.equal(f.bodies.length, 2); assert.deepEqual(f.errors, []);
    const root = await f.create(undefined, route), admission = profiles.admission(root), previous = permissions.rules.getPolicy(), oldSignal = permissions.rules.signal;
    refreshFile = true; await f.run(root);
    assert.ok(streams.every(stream => stream.finished));
    assert.ok(executions.every(exec => exec.streamFinished));
    assert.equal(frames.at(-1).signal.aborted, false);
    assert.deepEqual(f.errors, []);
    assert.equal(f.bodies.length, 4);
    assert.equal(executions.length, 2);
    assert.ok(executions.every(exec => !exec.beforeAborted && !exec.afterAborted && exec.decision.kind === "allow"));
    assert.equal(oldSignal.aborted, true);
    assert.notEqual(executions[1].signal, oldSignal); assert.equal(executions[1].signal.aborted, false);
    assert.notEqual(executions[1].policy.revision, previous.revision);
    assert.equal(executions[1].policy.policy.nativeCommands.enabled, false);
    assert.equal(executions[1].policy.policy.nativeCommands.entries.length, 1);
    const status = permissions.rules.status();
    assert.equal(status.state, "synced"); assert.equal(status.savedRevision, status.runtimeRevision); assert.equal(status.mounted, true);
    assert.equal(original(f.ctx.get("dsmmCoreLlmOwner")), original(owner));
    assert.equal(original(f.ctx.get("dsmmPermissionController")), original(permissions));
    assert.equal(profiles.admission(root), admission);
    for (const index of [1, 3]) assert.ok(f.bodies[index].body.messages.some(message => message.role === "tool" && JSON.stringify(message.content).includes("42")));
    assert.ok(sessionEvents(root.session).some(event => event.type === "turn/end" && event.data.reason.kind === "completed"));
    assert.ok(sessionEvents(root.session).some(event => event.type === "assistant/message" && event.data.usage?.totalTokens === 7));
  });
});

test("direct permission source refresh still revokes an unfinished credential-bound model call and requires a fresh call", { timeout: 40000 }, async t => {
  for (const enhanced of [false, true]) await t.test(enhanced ? "enhanced preparation" : "stock preparation", async t => {
    const f = await nativeRootLlmFixture(t, { defaultActive: false }, { deferredCredentials: true,
      globalConfig: { permissionControl: { nativeCommands: { enabled: false, entries: [] } } } });
    const permissions = f.ctx.get("dsmmPermissionController"), profiles = f.ctx.get("dsmmProfileRuntime"), frames = [];
    f.ctx.on("agent/request", (frame, next) => { frames.push(frame); return next(); }, { global: true });
    const agent = await f.create(undefined, enhanced ? { provider: "local", model: "root-model", lifecycle_probe: false } : undefined);
    const admission = profiles.admission(agent), oldSignal = permissions.rules.signal, previous = permissions.rules.getPolicy();
    const pause = f.ctx.get("fixtureCredentialControl").pauseNext(); t.after(pause.release);
    const run = f.run(agent); await pause.entered;
    assert.equal(frames[0].signal.aborted, false);
    await writeFile(join(f.home, "plugins", "dsmm", "config.json"), JSON.stringify({ permissionControl: { outsideReads: "ask", nativeCommands: { enabled: false, entries: [] } } }));
    await permissions.rules.refresh();
    assert.equal(oldSignal.aborted, true); assert.equal(frames[0].signal.aborted, true);
    assert.notEqual(permissions.rules.signal, oldSignal); assert.equal(permissions.rules.signal.aborted, false);
    assert.notEqual(permissions.rules.getPolicy().revision, previous.revision);
    assert.equal(permissions.rules.status().state, "synced"); assert.equal(profiles.admission(agent), admission);
    pause.release(); await run;
    assert.equal(f.bodies.length, 0);
    await f.run(agent);
    assert.equal(f.bodies.length, 1); assert.equal(frames.at(-1).signal.aborted, false);
    assert.ok(sessionEvents(agent.session).some(event => event.type === "turn/end" && event.data.reason.kind === "completed"));
  });
});

test("direct permission source refresh cancels a model stream that has not ended before tools can execute", { timeout: 40000 }, async t => {
  for (const enhanced of [false, true]) await t.test(enhanced ? "enhanced active stream" : "stock active stream", async t => {
    const response = Promise.withResolvers(); let heldResponse, executed = 0;
    const f = await nativeRootLlmFixture(t, { defaultActive: false }, {
      globalConfig: { permissionControl: { nativeCommands: { enabled: false, entries: [] } } },
      respond(body, res) {
        heldResponse = res;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ id: "unfinished-model", object: "chat.completion.chunk", created: 1, model: body.model,
          choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "unfinished-tool", type: "function",
            function: { name: "local_lifecycle_probe", arguments: "{}" } }] }, finish_reason: null }] })}\n\n`);
        response.resolve();
      },
      cleanup() { heldResponse?.end(); },
    });
    f.ctx.tools.register({ name: "local_lifecycle_probe", description: "Return local input", parameters: { type: "object", properties: {} },
      output: { schema: { type: "string" }, render: value => [{ type: "text", text: value }] }, execute() { executed++; return "local result"; } });
    const frames = []; f.ctx.on("agent/request", (frame, next) => { frames.push(frame); return next(); }, { global: true });
    const agent = await f.create(undefined, enhanced ? { provider: "local", model: "root-model", lifecycle_probe: false } : undefined);
    const permissions = f.ctx.get("dsmmPermissionController"), oldSignal = permissions.rules.signal;
    const run = f.run(agent); await response.promise;
    assert.equal(frames[0].signal.aborted, false); assert.equal(executed, 0);
    await writeFile(join(f.home, "plugins", "dsmm", "config.json"), JSON.stringify({ permissionControl: { outsideReads: "ask", nativeCommands: { enabled: false, entries: [] } } }));
    await permissions.rules.refresh(); await run;
    assert.equal(oldSignal.aborted, true); assert.equal(frames[0].signal.aborted, true);
    assert.equal(permissions.rules.status().state, "synced"); assert.equal(permissions.rules.signal.aborted, false);
    assert.equal(f.bodies.length, 1); assert.equal(executed, 0);
    assert.ok(sessionEvents(agent.session).some(event => event.type === "turn/end" && event.data.reason.kind === "aborted"));
  });
});
