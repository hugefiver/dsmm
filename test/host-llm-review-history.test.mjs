import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { ProfileStore } from "../src/profile-store.ts";
import { applyRoleProfile, fixture, startDoc } from "./host-llm-review-fixture.mjs";

test("historical v1 identity restores the current selected profile without replaying retired parameters", async t => {
  for (const passthrough of [true, false]) for (const effort of [undefined, "medium"]) await t.test(`${passthrough}/${effort ?? "default"}`, async t => {
    const f = await fixture(t, { production: true, dsmm: { subagents: { enableRunInBackground: true, backgroundMode: "continuable" } } });
    const primary = { provider: "apai", model: "gpt-5.6-terra", ...(effort === undefined ? {} : { reasoningEffort: effort }) };
    await applyRoleProfile(f, "historical", { primary, fallbackRoutes: [] }, { modelParameters: { passthrough } });
    const { run, agent: child } = await startDoc(f, { background: true });
    assert.equal((await run.result).isError, false);
    await child.whenIdle();
    await f.agent.whenIdle();
    const store = ProfileStore.fromCentral(f.home, f.profileDir, [...f.ctx.loader.entries()].find(entry => entry.options.id === "dsmm").id);
    const historical = { version: 1, childSessionId: child.id, parentSessionId: f.agent.id, role: "dsmm-doc-search",
      profilePin: { id: "historical", revision: "a".repeat(64) }, invocation: { level: "normal", initialRoute: { ...primary, reasoningEffort: "retired" } },
      runtimePolicyCapture: { deepseekV4ProCalibration: "auto", deepseekV4ProDefaultReasoningEffort: "low" } };
    const digest = value => createHash("sha256").update(value).digest("hex");
    const directory = join(store.stateDir, ".children", "v1");
    const path = join(directory, `${digest(child.id)}.json`);
    const historicalBytes = JSON.stringify({ version: 1, revision: digest(JSON.stringify(historical)), capture: historical });
    await f.restart(async () => {
      await mkdir(directory, { recursive: true });
      await writeFile(path, historicalBytes, { flag: "wx" });
    });
    assert.equal((await f.ctx.dsmmProfileRuntime.readChildIdentity(child.id, f.agent.id)).profileId, "historical");
    const before = f.bodies.filter(body => body.model === primary.model).length;
    await f.ctx.subagents.sendMessage(f.agent, child.id, [{ type: "text", text: "Resume historical native behavior" }], { signal: new AbortController().signal });
    const cold = f.ctx.agents.get(child.id);
    await cold.whenIdle();
    const bodies = f.bodies.filter(body => body.model === primary.model);
    assert.equal(bodies.length, before + 1);
    assert.equal(bodies.at(-1).reasoning_effort, passthrough ? effort : undefined);
    assert.deepEqual(f.ctx.dsmmNativeAdmission.invocation(cold).requestedRoute, primary);
    assert.equal(await readFile(path, "utf8"), historicalBytes);
  });
});
