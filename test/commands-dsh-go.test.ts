import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { symbols } from "@deepseek-ai/cordis";
import { SettingsController } from "@deepseek-ai/dsh-api-settings-controller";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { nativeRoutingFixture } from "./native-routing-fixture.ts";

interface Panel {
  view(scope: { sessionId?: string }, caps: { locale: string; components: string[] }): {
    v: number; type: string; submit: string; children: { type: string; bind: string; options: { value: string; label: string }[] }[];
  };
  actions: Record<string, (scope: { sessionId?: string }, event: { signal: AbortSignal; value: unknown }) =>
    { type: string; name: string; args?: string } | undefined>;
}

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
    await run("/dsmm-status brief");
    const { contributes } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).dshGo;
    const open = contributes["session.actions"][0].effect;
    assert.equal(open.type, "open");
    const target = contributes.panels.find((p: { id: string }) => `panel:${p.id}` === open.page);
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
    const bridge = await mount();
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
        assert.equal(JSON.parse(await run("/dsmm-status json")).mode.active, false);
        assert.equal(JSON.parse(await run("/dsmm-status json", other.id)).mode.active, true);
      }
    }
    assert.equal(JSON.parse(await run("/dsmm-status json")).mode.active, true);
    assert.equal(f.adapter.calls.length, 0);
    await bridge.dispose();
    assert.equal(panels.size, 0);
    await run("/dsmm-status brief");
    await mount();
    assert.notEqual(panels.get(target.id), panel);
  } finally { await f.dispose(); }
});

test("native settings gateway saves a sparse override; the next session records a Go tool card", { timeout: 20000 }, async () => {
  const f = await nativeRoutingFixture({}, { controller: true, nativePermissionSettings: true });
  try {
    mkdirSync(f.home, { recursive: true });
    await f.ctx.plugin(SettingsController).await();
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
    const agent = await f.create({ agentPreset: "dsmm-orchestrator" });
    const callId = ToolCallId("go-category");
    const batch = await agent.ctx.tools.execute({ agent, signal: new AbortController().signal, log: { turn: 1, step: 1 },
      calls: [{ type: "tool-call", id: callId, name: "dsmm_category", arguments: JSON.stringify({
        category: "dsmm-quick", description: "Inspect the session", prompt: "Local fixture answer"
      }) }] });
    assert.equal(batch.results[0].result.isError, false);
    const event = agent.session.snapshotEvents().find(e => e.type === "tool/result");
    assert.ok(event && event.type === "tool/result");
    const { meta } = JSON.parse(JSON.stringify(event.data));
    assert.equal(meta.role, "dsmm-quick");
    assert.equal(meta["dsh-go/view"].type, "stack");
    assert.ok(/\p{Script=Han}/u.test(JSON.stringify(meta["dsh-go/view"])));
    await rpc("mutate", { ns, expectedRevision: updated.revision, ops: [{ op: "unset", path: ["locale"] }] });
    assert.equal((await describe()).user?.locale, undefined);
  } finally { await f.dispose(); }
});
