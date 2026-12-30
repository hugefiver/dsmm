import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { DshAgent } from "../src/dsh-types.js";
import type { DsmmProfileRuntime } from "../src/profile-runtime.js";
import "./prompt-source-loader.mjs";

const marker = (path: string) => `[fixture:${path}]`;
const contentModule = new URL("../src/prompt-content.ts", import.meta.url).href;
const promptsModule = new URL("../src/prompts.ts", import.meta.url).href;
const categoryFixture = ["gpt", "gemini", "glm", "claude", "unknown"]
  .map(family => `<model-calibration model="${family}">\n[fixture:category:${family}]\n</model-calibration>`).join("\n");
const fixtureModule = `data:text/javascript,${encodeURIComponent(`
export { SOURCE_ROLE_CATALOG, buildRolePersona, splitCategory, readSharedPromptAsset } from ${JSON.stringify(contentModule)};
export function readPromptAsset(path) {
  if (path.startsWith("category/")) return ${JSON.stringify(categoryFixture)};
  return '[fixture:' + path + ']';
}
`)}`;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === promptsModule && specifier === "./prompt-content.js") return { url: fixtureModule, shortCircuit: true };
    return next(specifier, context);
  }
});
const { BASE_DEEPWORK_PROMPT, SOURCE_ROLE_CATALOG, buildDeepworkPrompt, promptModelVariants } = await import("../src/prompts.ts");
hook.deregister();
const { DEFAULT_DSMM_SETTINGS } = await import("../src/settings.ts");

const LAYERED_ROLES = ["dsmm-builder", "dsmm-orchestrator", "dsmm-planner", "dsmm-research"] as const;
const P = (...additives: string[]) => ["planner", ...additives];
const compact = ["gpt-compact"], opus56 = ["claude", "claude-opus-5-6"];
const neon = ["gemini-4", "gemini-4-neon"], flash = ["deepseek-v4-1-flash"];
const kimi = ["kimi"], kimi31 = ["kimi-k3-1"], gpt = ["gpt"], gpt63 = ["gpt-6-3-astra"], claude = ["claude"], gemini = ["gemini"],
  gemini4 = ["gemini", "gemini-4"], codexGpt = ["codex", "gpt"], codexGpt63 = ["codex", "gpt-6-3-astra"], grok = ["grok"], deepseek = ["deepseek"],
  swe2 = ["swe-2"], glm = ["glm"], none: readonly string[] = [];

test("model identifiers select builder and planner variants from the leftmost family identifier", () => {
  const rows: readonly (readonly [string, readonly string[], readonly string[]])[] = [
    ["kimi", kimi, P("kimi")], ["kimi-k2", kimi, P("kimi")], ["kimi-k2.7", kimi, P("kimi")], ["kimi-k27.1", kimi, P("kimi")],
    ["kimi-k3", kimi, P("kimi")], ["kimi-k3.0.9", kimi, P("kimi")], ["k3", kimi, P("kimi")], ["k3.0", kimi, P("kimi")],
    ["k3p0", kimi, P("kimi")], ["k3-k3.1", kimi, P("kimi")], ["k3.0/k3p1", kimi, P("kimi")], ["kimi-for-coding", kimi, P("kimi")],
    ["k2-p5", kimi, P("kimi")], ["k2.p7", kimi, P("kimi")], ["kimi.future", kimi, P("kimi")], ["kimi_future", kimi, P("kimi")],
    ["moonshotai/KIMI-K3", kimi, P("kimi")], ["kimi-provider/unrelated-model", kimi, P("kimi")],
    ["kimi-k3.1foo", kimi, P("kimi")], ["kimi-k3p1foo", kimi, P("kimi")], ["kimi-k3.1.2.3", kimi, P("kimi")],
    ["kimi-k3.9007199254740992", kimi, P("kimi")], ["kimi-k3-kimi-k3.1", kimi, P("kimi")],
    ["kimi-k3-20261101", kimi, P("kimi")], ["kimi-k3-128k", kimi, P("kimi")],
    ["kimi-k3.1", kimi31, P("kimi-k3-1")], ["kimi-k3-1-preview", kimi31, P("kimi-k3-1")], ["kimi-k3p1", kimi31, P("kimi-k3-1")],
    ["kimi-k3.2", kimi31, P("kimi-k3-1")], ["kimi-k4", kimi31, P("kimi-k3-1")], ["kimi-k10", kimi31, P("kimi-k3-1")],
    ["kimi-k270", kimi31, P("kimi-k3-1")], ["moonshotai/KIMI-K3.1", kimi31, P("kimi-k3-1")],
    ["group/kimi-k4/preview", kimi31, P("kimi-k3-1")], ["kimi/k3p1/preview", kimi31, P("kimi-k3-1")],
    ["k3.1-gpt-6", kimi31, P("kimi-k3-1")], ["auto-k2p8-gpt-6", kimi, P("kimi")], ["gpt-6-kimi-k3.1", gpt, P("gpt")],
    ["moonshotai/unrelated", none, ["planner"]], ["xkimi-k3", none, ["planner"]], ["kimiko-latest", none, ["planner"]],
    ["k2-p70", none, ["planner"]], ["k3p1foo", none, ["planner"]], ["k3.1.2.3", none, ["planner"]], ["xk3.1", none, ["planner"]],
    ["xkimi-k3.1", none, ["planner"]], ["not-k3p1", none, ["planner"]],
    ["gemini-4", gemini4, P("gemini-4")], ["gemini-4-argon", gemini4, P("gemini-4")], ["gemini-4.0-pro", gemini4, P("gemini-4")],
    ["google/gemini-4-neon:batch", [...gemini, ...neon], P(...neon)], ["chat:gemini4-neon-fast", [...gemini, ...neon], P(...neon)],
    ["~google/gemini-neon-latest", [...gemini, ...neon], P(...neon)], ["Google: Gemini 4 Neon (batch)", [...gemini, ...neon], P(...neon)],
    ["gemini-5-neon", gemini4, P("gemini-4")], ["gemini-4-neonx", gemini4, P("gemini-4")], ["gemini-3-gemini-4-neon", gemini, ["planner"]],
    ["gemini-4.12-preview", gemini4, P("gemini-4")], ["gemini-5.0-pro", gemini4, P("gemini-4")], ["gemini-40-pro", gemini4, P("gemini-4")],
    ["gemini5", gemini4, P("gemini-4")], ["gemini-4.x", gemini4, P("gemini-4")], ["gemini-4.x-pro:latest", gemini4, P("gemini-4")],
    ["gemini-4.x@default", gemini4, P("gemini-4")], ["gemini-4.x-pro@default", gemini4, P("gemini-4")], ["gemini4", gemini4, P("gemini-4")],
    ["gemini-4.1-20261101", gemini4, P("gemini-4")], ["gemini-4.1-1m", gemini4, P("gemini-4")], ["gemini-4.1-128k", gemini4, P("gemini-4")],
    ["gemini-4.1-2m", gemini4, P("gemini-4")], ["auto/gemini_4_1.pro", gemini4, P("gemini-4")],
    ["google/GEMINI-4", gemini4, P("gemini-4")], ["vertex/google.gemini-4.x", gemini4, P("gemini-4")],
    ["global.google.gemini-5.0-pro", gemini4, P("gemini-4")], ["gemini-4-provider/unrelated", gemini4, P("gemini-4")],
    ["auto_gemini 4/pro", gemini4, P("gemini-4")], ["gemini-4-pro-gpt-6-codex", gemini4, P("gemini-4")],
    ["gemini-3.1-pro", gemini, ["planner"]], ["gemini-3.x", gemini, ["planner"]], ["gemini-4argon", gemini, ["planner"]],
    ["gemini-4.xfoo", gemini, ["planner"]], ["gemini-4.x.1", gemini, ["planner"]], ["gemini-4.1foo", gemini, ["planner"]],
    ["gemini4.1foo", gemini, ["planner"]], ["gemini4.1.2.3", gemini, ["planner"]], ["gemini3", gemini, ["planner"]],
    ["gemini5.xfoo", gemini, ["planner"]], ["gemini5.x.1", gemini, ["planner"]], ["gemini5foo", gemini, ["planner"]],
    ["gemini40.1foo", gemini, ["planner"]], ["gemini-3-gemini-4-pro", gemini, ["planner"]], ["gemini-gpt-6", gemini, ["planner"]],
    ["gpt-6.1-sol", gpt, P("gpt")], ["gpt-5.5-codex", codexGpt, P("gpt")], ["gpt6.1sol", gpt, P("gpt")], ["sol6.1", gpt, P("gpt")],
    ["gpt-6.3-astra", gpt63, P("gpt-6-3-astra")], ["gpt-6.3-astra-fast", gpt63, P("gpt-6-3-astra")],
    ["openai/gpt-6.3-astra", gpt63, P("gpt-6-3-astra")], ["GPT-6.3 Astra", gpt63, P("gpt-6-3-astra")],
    ["gpt-6.4-astra", gpt63, P("gpt-6-3-astra")], ["gpt-7-astra", gpt63, P("gpt-6-3-astra")],
    ["astra-6.3", gpt63, P("gpt-6-3-astra")], ["6.3-astra", gpt63, P("gpt-6-3-astra")],
    ["gpt-6.3-astra-codex", codexGpt63, P("gpt-6-3-astra")],
    ["gpt-6-astra", compact, P(...compact)], ["gpt-6.2-astra", compact, P(...compact)], ["gpt-6.2-astra-high", compact, P(...compact)],
    ["gpt-6.2-sol", compact, P(...compact)], ["gpt-6.1-astra", gpt, P("gpt")], ["gpt-6.2-luna", gpt, P("gpt")],
    ["gpt-6.3-sol", gpt, P("gpt")], ["gpt-6.3-luna", gpt, P("gpt")], ["gpt-6.3-terra", gpt, P("gpt")],
    ["gpt-6.3", gpt, P("gpt")], ["codex", codexGpt, P("gpt")],
    ["6.1sol", gpt, P("gpt")], ["terra6.2", gpt, P("gpt")], ["6astra", compact, P(...compact)], ["luna-6", gpt, P("gpt")],
    ["gpt6.1sol-codex", codexGpt, P("gpt")], ["sol6.1-codex", codexGpt, P("gpt")], ["auto-gpt-6.1-sol", gpt, P("gpt")],
    ["auto-gpt/6.1/sol", gpt, P("gpt")], ["PREFIX_CHATGPT_6_1_SOL", gpt, P("gpt")], ["prefix-gpt-5.6-codex-fast", codexGpt, P("gpt")],
    ["gpt-5.5-claude-opus-5-codex", gpt, P("gpt")], ["gpt-5.5-gpt-6-codex", gpt, P("gpt")], ["gpt-6/kimi/k4", gpt, P("gpt")],
    ["gpt-6-sol/gemini-4-pro", gpt, P("gpt")], ["gpt-6/swe-20", gpt, P("gpt")], ["6.1foo.5opus-gpt6.1sol", gpt, P("gpt")],
    ["gpt-5.5-sol6.1-codex", gpt, P("gpt")], ["gpt4o-6.1sol-codex", gpt, P("gpt")], ["6.1sol/gemini-4-pro", gpt, P("gpt")],
    ["gpt-4o-6.1sol-codex", gpt, P("gpt")], ["gpt4o-6.1opus-codex", gpt, P("gpt")],
    ["claude", claude, P("claude")], ["claude-opus-5", claude, P("claude")], ["opus4.7", claude, P("claude")], ["opus-4-7", claude, P("claude")],
    ["claude-opus-5.6", opus56, P(...opus56)], ["us.anthropic.claude-opus-5-6-20261221", opus56, P(...opus56)],
    ["claude-opus-5.5", claude, P("claude")], ["claude-sonnet-5.6", claude, P("claude")],
    ["sonnet4.6", claude, P("claude")], ["sonnet5", claude, P("claude")], ["haiku-4-5", claude, P("claude")], ["haiku5.5", claude, P("claude")],
    ["claude-haiku-4-5", claude, P("claude")], ["claude-sonnet-4-6", claude, P("claude")], ["fable5.1", claude, P("claude")],
    ["claude-mythos-5.1", claude, P("claude")], ["claude-mythos-5.2", claude, P("claude")], ["auto-fable-5", claude, P("claude")],
    ["us.anthropic.claude-opus-5-20260901", claude, P("claude")], ["claude-opus-50", claude, P("claude")],
    ["claude-opus-5-gpt-6-codex", claude, P("claude")], ["mythos-5.2@default", claude, P("claude")], ["claude-fable-5-20", claude, P("claude")],
    ["claude-mythos-5-1", claude, P("claude")], ["claude-fable-5.2.3.4", claude, P("claude")], ["mythos-6", claude, P("claude")],
    ["mythos-6foo", claude, P("claude")], ["claude-fable-5-2.3foo", claude, P("claude")], ["fable-5.1/mythos-6", claude, P("claude")],
    ["claude-opus-5-claude-fable-5-2", claude, P("claude")],
    ["grok-4", grok, P("grok")], ["grok-4-gpt-6", grok, P("grok")], ["deepseek-flash", flash, P(...flash)],
    ["deepseek/deepseek-v4.1-flash:1214", flash, P(...flash)], ["auto/deepseek-v4p1-flash-fast", flash, P(...flash)], ["deepseek-v4-1-flash@default", flash, P(...flash)],
    ["deepseek-v4-flash-0731", deepseek, P(...deepseek)], ["deepseek-v4.10-flash", deepseek, P(...deepseek)], ["deepseek-v4-pro-deepseek-v4.1-flash", deepseek, P(...deepseek)],
    ["deepseek-v4-pro", deepseek, P("deepseek")], ["swe-2", swe2, P("swe-2")], ["swe-2-fast", swe2, P("swe-2")], ["swe-20", swe2, P("swe-2")],
    ["SWE-3.1-preview", swe2, P("swe-2")], ["auto-swe/2/high-gpt-6", swe2, P("swe-2")],
    ["swe-1/swe-3", none, ["planner"]], ["swe-latest/swe-3", none, ["planner"]], ["swe-3.2foo/swe-20", none, ["planner"]],
    ["swe-3.2.1.4", none, ["planner"]], ["notgpt-6", none, ["planner"]], ["codexish", none, ["planner"]], ["6.1foo.5opus", none, ["planner"]]
  ];
  for (const [model, builder, planner] of rows) {
    assert.deepEqual(promptModelVariants("builder", model), builder, model);
    assert.deepEqual(promptModelVariants("planner", model), planner, model);
  }
});

test("roles compose the category family, base, planner and additive layers once in order", () => {
  const layerMarker = (layer: string) => layer.startsWith("category:") ? `[fixture:${layer}]` : marker(`deepwork/${layer}.md`);
  const layersOf = (prompt: string) => [...prompt.matchAll(/\[fixture:(?:deepwork\/[^\]]+|category:[^\]]+)\]/gu)].map(match => match[0]);
  for (const [model, family, base, additives] of [
    ["gpt-6.1-sol", "gpt", gpt, gpt], ["gpt-6.3-astra", "gpt", gpt63, gpt63],
    ["gpt-6.2-astra-codex", "gpt", ["codex", ...compact], compact], ["gpt-6.2-sol", "gpt", compact, compact],
    ["claude-opus-5-6", "claude", opus56, opus56],
    ["gpt-6.3-astra-codex", "gpt", codexGpt63, gpt63], ["gpt-6.3-sol", "gpt", gpt, gpt],
    ["gpt-5.5-codex", "gpt", codexGpt, gpt], ["gpt6.1sol", "gpt", gpt, gpt],
    ["gpt6.1sol-codex", "gpt", codexGpt, gpt], ["auto-gpt/6.1/sol", "gpt", gpt, gpt], ["prefix-gpt-5.6-codex-fast", "gpt", codexGpt, gpt],
    ["6.1foo.5opus-gpt6.1sol", "gpt", gpt, gpt],
    ["claude", "claude", claude, claude], ["claude-opus-5", "claude", claude, claude], ["opus4.7", "claude", claude, claude],
    ["sonnet5", "claude", claude, claude], ["claude-haiku-4-5", "claude", claude, claude], ["fable5.1", "claude", claude, claude],
    ["us.anthropic.claude-opus-5-20260901", "claude", claude, claude], ["mythos-5.2@default", "claude", claude, claude],
    ["claude-fable-5-20", "claude", claude, claude], ["claude-mythos-5-1", "claude", claude, claude], ["mythos-6", "claude", claude, claude],
    ["claude-fable-5-2.3foo", "claude", claude, claude], ["fable-5.1/mythos-6", "claude", claude, claude],
    ["claude-opus-5-claude-fable-5-2", "claude", claude, claude], ["auto-fable-5", "claude", claude, claude],
    ["gemini-3.1-pro", "gemini", gemini, none], ["gemini-4.1foo", "gemini", gemini, none], ["gemini-4-argon", "gemini", gemini4, ["gemini-4"]],
    ["gemini-4.x-pro@default", "gemini", gemini4, ["gemini-4"]], ["gemini4", "gemini", gemini4, ["gemini-4"]],
    ["gemini-4-pro-gpt-6-codex", "gemini", gemini4, ["gemini-4"]],
    ["gemini-4-neon", "gemini", [...gemini, ...neon], neon], ["deepseek-v4.1-flash", "unknown", flash, flash],
    ["kimi-k3", "unknown", kimi, kimi], ["kimi-k3.1", "unknown", kimi31, kimi31], ["kimi-k4", "unknown", kimi31, kimi31],
    ["kimi/k3p1/preview", "unknown", kimi31, kimi31], ["k3.1-gpt-6", "unknown", kimi31, kimi31], ["auto-k2p8-gpt-6", "unknown", kimi, kimi],
    ["grok-4-gpt-6", "unknown", grok, grok], ["deepseek-v4-pro", "unknown", deepseek, deepseek],
    ["swe-2-fast", "unknown", swe2, swe2], ["auto-swe/2/high-gpt-6", "unknown", swe2, swe2],
    ["glm-5.2", "glm", glm, none], ["group/glm-5.3-1m", "glm", glm, none]
  ] as const) {
    const expected: Record<(typeof LAYERED_ROLES)[number], readonly string[]> = {
      "dsmm-builder": base, "dsmm-orchestrator": base, "dsmm-planner": ["planner", ...additives],
      "dsmm-research": [`category:${family}`, ...additives]
    };
    for (const roleId of LAYERED_ROLES) {
      const prompt = buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, { roleId, route: { provider: "fixture", model } });
      assert.deepEqual(layersOf(prompt), ["default", ...expected[roleId]].map(layerMarker), `${roleId}/${model}`);
    }
  }
});

test("structured prompt routes isolate provider metadata and preserve complete native identity", () => {
  for (const [provider, model, variants] of [
    ["provider-kimi-for-coding", "unrelated", []], ["kimi-k3.1-provider", "unrelated", []],
    ["kimi-k4-provider", "kimi-k3", ["kimi"]], ["gateway", "kimi-k3.1/preview", ["kimi-k3-1"]],
    ["gateway", "kimi-k3/kimi-k3.1", ["kimi"]], ["gateway", "gpt-6/kimi-k3.1", ["gpt"]],
    ["gemini-4-provider", "unrelated", []], ["claude-mythos-6", "unrelated", []],
    ["gateway", "claude-mythos-5.10.1", ["claude"]],
    ["gateway", "grok-4-gpt-6", ["grok"]], ["gateway", "deepseek-v4-pro", ["deepseek"]],
    ["swe-2-provider", "unrelated", []], ["gpt-6-sol", "gemini-4-pro", ["gemini", "gemini-4"]],
    ["gateway", "gpt-6-sol/gemini-4-pro", ["gpt"]], ["google", "google/gpt/6.1/sol", ["gpt"]],
    ["codex", "gpt-5.6", ["gpt"]], ["gateway", "gpt-6.3-astra", ["gpt-6-3-astra"]],
    ["gateway", "gpt-6.3-astra-codex", ["codex", "gpt-6-3-astra"]], ["gateway", "gpt-6.3-sol", ["gpt"]],
    ["gateway", "auto-swe/2/high-gpt-6", ["swe-2"]],
    ["google", "sol6.1", ["gpt"]], ["anthropic", "6.1sol", ["gpt"]],
    ["6.1sol", "gemini-4-pro", ["gemini", "gemini-4"]], ["gateway", "6.1sol/gemini-4-pro", ["gpt"]],
    ["codex", "opus4.7", ["claude"]], ["google", "sol6.1-codex", ["codex", "gpt"]]
  ] as const) {
    const route = Object.freeze({ provider, model, reasoningEffort: "low" });
    const prompt = buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, { selectedPreset: "dsmm-builder", route });
    for (const variant of ["codex", "gpt", "gpt-compact", "gpt-6-3-astra", "claude", "claude-opus-5-6", "grok", "deepseek", ...flash, "gemini", ...neon, "glm", "kimi", "kimi-k3-1", "swe-2"]) {
      assert.equal(prompt.includes(marker(`deepwork/${variant}.md`)), (variants as readonly string[]).includes(variant), `${provider}/${model}: ${variant}`);
    }
    assert.deepEqual(route, { provider, model, reasoningEffort: "low" });
  }
});

test("common activation composes once ahead of selected layers and respects explicit section overrides", () => {
  const activation = BASE_DEEPWORK_PROMPT.split("\n\n---\n\n")[0].replaceAll("{{modeName}}", DEFAULT_DSMM_SETTINGS.modeName);
  const principles = marker("shared/working-principles.md");
  assert.ok(activation.length > 0);
  assert.equal(BASE_DEEPWORK_PROMPT.split(principles).length - 1, 1);
  for (const selectedPreset of ["dsmm-orchestrator", "dsmm-planner", "dsmm-builder", "dsmm-research"]) {
    for (const model of ["kimi-k3.1", "gemini-4-argon", "gpt-6.1-sol"]) {
      const route = Object.freeze({ provider: "fixture", model, reasoningEffort: "low" });
      const prompt = buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, { selectedPreset, route });
      assert.ok(prompt.startsWith(activation));
      assert.equal(prompt.split(activation).length, 2);
      assert.ok(prompt.indexOf(marker("deepwork/default.md")) < prompt.indexOf(marker(`deepwork/${model.startsWith("kimi") ? "kimi-k3-1" : model.startsWith("gemini") ? "gemini-4" : "gpt"}.md`)));
      assert.deepEqual(route, { provider: "fixture", model, reasoningEffort: "low" });
    }
  }
  for (const roleId of [null, "dsmm-orchestrator"]) {
    const override = buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, { roleId, overrideSection: "[fixture:custom]", route: { provider: "fixture", model: "gemini-4-argon" } });
    assert.ok(override.startsWith("[fixture:custom]"));
    assert.equal(override.includes(activation) || override.includes(principles), false);
    assert.ok(override.includes(roleId === null ? "<model-behavior-calibration>" : marker("deepwork/gemini-4.md")));
  }
});

test("native ordinary and DW requests apply shared principles before their selected family calibration", async () => {
  const { nativeRoutingFixture, runFixtureTurn } = await import("./native-routing-fixture.ts");
  const f = await nativeRoutingFixture({ defaultActive: true }, { nativePresets: true });
  try {
    const principles = marker("shared/working-principles.md");
    for (const model of ["gpt-6.2", "gpt-7-codex", "gpt-6.2-sol", "gpt-6.3-astra", "claude-opus-5-6", "gemini-neon-latest", "deepseek-v4.1-flash", "unknown-local"]) {
      for (const agentPreset of ["standard", "dsmm-orchestrator"]) {
        const route = { provider: "fixture", model };
        const agent = await f.create({ agentPreset }, { current: route, assembled: undefined }, { agentOptions: route });
        await runFixtureTurn(agent);
        const call = f.adapter.calls.at(-1)!;
        assert.equal(call.model, model);
        const prompt = JSON.stringify(call.messages.filter(message => message.role === "system"));
        const ordinary = agentPreset === "standard";
        const known = model !== "unknown-local";
        assert.equal(prompt.split(principles).length - 1, 1, `${agentPreset}/${model}`);
        assert.equal(prompt.includes(marker("deepwork/default.md")), !ordinary);
        assert.equal(prompt.includes(marker("deepwork/general.md")), ordinary);
        const family = ordinary ? "<model-behavior-calibration>" : "<workflow-model-calibration>";
        assert.equal(prompt.includes(family), known);
        if (known) assert.ok(prompt.indexOf(principles) < prompt.indexOf(family));
        assert.equal(prompt.split(marker("deepwork/gpt.md")).length - 1, model === "gpt-6.2" || model === "gpt-7-codex" ? 1 : 0, `${agentPreset}/${model}: shared family source`);
        assert.equal(prompt.split(marker("deepwork/gpt-compact.md")).length - 1, model === "gpt-6.2-sol" ? 1 : 0, `${agentPreset}/${model}: compact source`);
        assert.equal(prompt.split(marker("deepwork/claude-opus-5-6.md")).length - 1, model === "claude-opus-5-6" ? 1 : 0, `${agentPreset}/${model}: Opus source`);
        assert.equal(prompt.split(marker("deepwork/gemini-4-neon.md")).length - 1, model === "gemini-neon-latest" ? 1 : 0, `${agentPreset}/${model}: Neon source`);
        assert.equal(prompt.split(marker("deepwork/deepseek-v4-1-flash.md")).length - 1, model === "deepseek-v4.1-flash" ? 1 : 0, `${agentPreset}/${model}: Flash source`);
        assert.equal(prompt.split(marker("deepwork/gpt-6-3-astra.md")).length - 1, model === "gpt-6.3-astra" ? 1 : 0, `${agentPreset}/${model}: Astra 6.3+ source`);
        assert.equal(prompt.includes(marker("deepwork/codex.md")), !ordinary && model.endsWith("-codex"), `${agentPreset}/${model}`);
      }
    }
  } finally { await f.dispose(); }
});

test("native Kimi root and child prompts preserve persona order and independent generation layers", async () => {
  const { renderPrompt } = await import("@deepseek-ai/dsh-system-prompt");
  const { nativeRoutingFixture } = await import("./native-routing-fixture.ts");
  const f = await nativeRoutingFixture({ defaultActive: true, roleRouting: {
    "dsmm-coding": { primary: { provider: "fixture", model: "kimi/k3p1/preview" } }
  } }, { nativePresets: true });
  try {
    const root = await f.create({ agentPreset: "dsmm-orchestrator" }, undefined,
      { agentOptions: { provider: "kimi-k4-provider", model: "kimi-k3" } });
    const child = await f.createAuxiliary("dsmm-coding", undefined, "continuable", root);
    for (const [agent, roleId, additive] of [[root, "dsmm-orchestrator", "kimi"], [child, "dsmm-coding", "kimi-k3-1"]] as const) {
      const prompt = renderPrompt(await f.ctx.systemPrompt.assemble({ scope: agent }));
      const selected = marker(`deepwork/${additive}.md`);
      assert.equal(prompt.split(selected).length - 1, 1, roleId);
      assert.equal(prompt.includes(marker(`deepwork/${additive === "kimi" ? "kimi-k3-1" : "kimi"}.md`)), false, roleId);
      const identity = `You are ${SOURCE_ROLE_CATALOG.find(row => row.id === roleId)!.name}.`;
      assert.ok(prompt.indexOf(identity) >= 0, roleId);
      assert.ok(prompt.indexOf(identity) < prompt.indexOf(selected), roleId);
    }
  } finally { await f.dispose(); }
});

test("native root and child prompts load Gemini 4 once and retain exact-Agent off behavior", async () => {
  const { renderPrompt } = await import("@deepseek-ai/dsh-system-prompt");
  const { nativeRoutingFixture } = await import("./native-routing-fixture.ts");
  const { appendModeRecord } = await import("../src/session-metadata.ts");
  const f = await nativeRoutingFixture({ defaultActive: true, roleRouting: {
    "dsmm-coding": { primary: { provider: "fixture", model: "gemini-4.x-pro:latest" } }
  } }, { nativePresets: true });
  try {
    const root = await f.create({ agentPreset: "dsmm-orchestrator" }, undefined,
      { agentOptions: { provider: "fixture", model: "gemini4.1@default" } });
    const child = await f.createAuxiliary("dsmm-coding", undefined, "continuable", root);
    const runtime = f.ctx.get("dsmmProfileRuntime") as DsmmProfileRuntime;
    const count = async (agent: typeof root) => {
      const prompt = renderPrompt(await f.ctx.systemPrompt.assemble({ scope: agent }));
      const familyCount = prompt.split(marker("deepwork/gemini-4.md")).length - 1;
      assert.equal(prompt.split(marker("shared/working-principles.md")).length - 1, familyCount);
      return familyCount;
    };
    const mode = async (agent: typeof root, active: boolean) => {
      const target: Omit<DshAgent, "ctx"> = agent;
      const before = await runtime.getSession(target);
      await runtime.selectMode({ sessionId: agent.id, active, expectedModeRevision: before.deepwork!.revision,
        expectedAdmissionEpoch: before.admissionEpoch }, target);
    };
    assert.equal(await count(root), 1);
    assert.equal(await count(child), 1);
    await mode(root, false);
    assert.equal(await count(root), 0);
    assert.equal(await count(child), 1);
    appendModeRecord(child.session, false);
    assert.equal(await count(child), 0);
    await mode(root, true);
    assert.equal(await count(root), 1);
    assert.equal(await count(child), 0);
  } finally { await f.dispose(); }
});
