import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { BASE_DEEPWORK_PROMPT, SOURCE_ROLE_CATALOG, buildDeepworkPrompt, buildRolePersona, roleModelCalibration } from "../lib/prompts.js";
import { DSMM_ROLES } from "../lib/roles.js";
import { DEFAULT_DSMM_SETTINGS } from "../lib/settings.js";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test("prompt asset exists and matches the exported base prompt", () => {
  const deepwork = readFileSync(join(packageRoot, "prompts", "deepwork.md"), "utf8");

  assert.match(deepwork, /\{\{modeName\}\}/);
  assert.equal(deepwork.trimEnd(), BASE_DEEPWORK_PROMPT);
});

test("buildDeepworkPrompt accepts composition section override", () => {
  const prompt = buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, {
    route: { provider: "deepseek-official", model: "deepseek-v4-pro" },
    overrideSection: "Custom dsmm section for {{modeName}}"
  });

  assert.match(prompt, /Custom dsmm section for deepwork/);
  assert.doesNotMatch(prompt, /DEEPWORK MODE ENABLED/);
  assert.match(prompt, /policy: risk-based/);
});

test("selected calibration keeps route metadata out of the model-facing prompt", () => {
  const route = Object.freeze({ provider: "private-provider-sentinel", model: "gpt-6.1-sol-private-model-sentinel" });
  const prompt = buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, { selectedPreset: "dsmm-builder", route });
  assert.equal(prompt.includes(route.provider), false);
  assert.equal(prompt.includes(route.model), false);
  assert.equal(prompt.split("<workflow-model-calibration>").length - 1, 1);
  assert.deepEqual(route, { provider: "private-provider-sentinel", model: "gpt-6.1-sol-private-model-sentinel" });
});

test("ordinary presets select only neutral behavior for the actual model", () => {
  const render = (model: string) => buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, {
    selectedPreset: "dsmm-builder", roleId: null, route: { provider: "gemini-4-provider", model }
  });
  const baseline = render("");
  for (const model of ["unrelated", "swe-1", "swe-latest", "swe-3.x", "swe-2.1foo"]) {
    assert.equal(render(model), baseline, model);
  }
  const calibrations = new Set<string>();
  for (const models of [
    ["gpt-6-astra", "gpt-6.2-astra", "gpt-6.2-astra-high", "gpt-6.2-sol"],
    ["gpt-6.1-sol", "gpt-6.2", "gpt-7-codex", "codex",
      "gpt-6.3-sol", "gpt-6.3-luna", "gpt-6.3-terra", "gpt-6.3"],
    ["gpt-6.3-astra", "gpt-6.3-astra-fast", "openai/gpt-6.3-astra", "GPT-6.3 Astra", "gpt-6.4-astra", "gpt-7-astra",
      "astra-6.3", "6.3-astra", "gpt-6.3-astra-codex"],
    ["gemini-3.1-pro"], ["gemini4", "gemini-4.x", "gemini5.1", "gemini-10.x"],
    ["gemini-4-neon", "gemini-neon-latest", "google/gemini-4-neon:batch"],
    ["glm-5.2"], ["kimi-k2.7", "k3.0"], ["kimi-k3.1", "k3p1"], ["swe-2-fast", "swe-3", "swe-20"],
    ["grok-4", "grok4", "grok-4-gpt-6"], ["deepseek-v4-pro", "deepseek-v4-flash"],
    ["deepseek-flash", "deepseek-v4.1-flash", "deepseek-v4p1-flash-fast", "deepseek-v4.1-flash/gpt-6-astra"],
    ["claude-opus-5.6", "opus5.6", "claude-opus-5-6"],
    ["claude", "opus4.7", "opus5", "claude-opus-5.5", "opus6.1.2", "claude-sonnet-4-6", "haiku5",
      "claude-fable-5-2", "mythos-5.2", "claude-fable-5-20", "claude-mythos-6", "claude-fable-5.1.9",
      "claude-fable-5.2foo", "mythos-7.x", "opus6.x"]]) {
    const prompt = render(models[0]);
    const body = /<model-behavior-calibration>\n([\s\S]+?)\n<\/model-behavior-calibration>/u.exec(prompt)?.[1];
    assert.ok(body, models[0]);
    assert.doesNotMatch(body, /\b(?:planner|orchestrator|permission|tool|workflow|gpt|codex|claude|grok|deepseek|gemini|glm|kimi|swe|fable|opus)\b/iu);
    assert.equal(prompt.includes("<workflow-model-calibration>"), false);
    assert.ok(!calibrations.has(body), models[0]);
    calibrations.add(body);
    for (const alias of models.slice(1)) assert.equal(render(alias), prompt, alias);
  }
  assert.equal(baseline.includes("<model-behavior-calibration>"), false);
});

test("real selected calibration layers expose no model or family identity", () => {
  const forbiddenIdentity = /(?:^|[^a-z0-9])(?:gpt|codex|claude|grok|deepseek|opus|gemini|argon|glm|kimi|fable|swe|senpi)(?=$|[^a-z0-9])/iu;
  const forbiddenNotice = /<!--|MIT License|Copyright \(c\)/iu;
  for (const [roleId, model] of [
    ["dsmm-builder", "gpt-6.1-sol"],
    ["dsmm-builder", "gpt-6.2-astra"],
    ["dsmm-builder", "claude-opus-5-6"],
    ["dsmm-builder", "gpt-6.3-astra"],
    ["dsmm-builder", "gpt-6.3-astra-codex"],
    ["dsmm-builder", "gpt-5.5-codex"],
    ["dsmm-builder", "gemini-3.1-pro"],
    ["dsmm-builder", "gemini-4.1-pro"],
    ["dsmm-builder", "gemini-4-neon"],
    ["dsmm-research", "deepseek-v4.1-flash"],
    ["dsmm-builder", "glm-5.3"],
    ["dsmm-builder", "kimi-k3"],
    ["dsmm-builder", "k3"],
    ["dsmm-builder", "kimi-k3.1"],
    ["dsmm-planner", "kimi-k4"],
    ["dsmm-research", "k3p1"],
    ["dsmm-builder", "swe-2-fast"],
    ["dsmm-orchestrator", "claude-opus-5"],
    ["dsmm-orchestrator", "gpt-6.3-astra"],
    ["dsmm-builder", "claude-sonnet-4-6"],
    ["dsmm-planner", "claude-fable-5-2"],
    ["dsmm-builder", "grok-4-gpt-6"],
    ["dsmm-research", "deepseek-v4-pro"],
    ["dsmm-planner", "custom-unmatched"]
  ] as const) {
    const role = SOURCE_ROLE_CATALOG.find(row => row.id === roleId)!;
    const calibration = roleModelCalibration(role, model);
    assert.ok(calibration.length > 0, `${roleId}/${model} must select a calibration layer`);
    assert.doesNotMatch(calibration, forbiddenIdentity, `${roleId}/${model} leaked model identity`);
    assert.doesNotMatch(calibration, forbiddenNotice, `${roleId}/${model} leaked source license comment`);
    assert.doesNotMatch(calibration, /[\u4e00-\u9fff]/u, `${roleId}/${model} leaked inline CJK prose`);
    const assembled = buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, { selectedPreset: roleId, route: { provider: "provider", model } });
    assert.doesNotMatch(assembled, forbiddenNotice, `${roleId}/${model} assembled prompt leaked source license comment`);
  }
});

test("default prompt delivery includes one slop guide while runtime disablement removes it", () => {
  const count = (prompt: string) => prompt.split("<avoid-ai-slop-guidance>").length - 1;
  assert.equal(count(BASE_DEEPWORK_PROMPT), 1);
  assert.equal(count(buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS)), 1);
  const disabled = { ...DEFAULT_DSMM_SETTINGS, skills: { ...DEFAULT_DSMM_SETTINGS.skills, "avoid-ai-slop": false } };
  assert.equal(count(buildDeepworkPrompt(disabled)), 0);
});

test("buildDeepworkPrompt renders the configured mode name", () => {
  const prompt = buildDeepworkPrompt({ ...DEFAULT_DSMM_SETTINGS, modeName: "dw" });

  assert.equal(prompt.includes("{{modeName}}"), false);
});

test("buildDeepworkPrompt renders effective workflow policy values", () => {
  const prompt = buildDeepworkPrompt({
    ...DEFAULT_DSMM_SETTINGS,
    workflow: {
      policy: "legacy",
      strictGates: false,
      reviewCap: 2,
      finalReviewPolicy: "reviewer-only"
    }
  });

  assert.match(prompt, /strictGates: false/);
  assert.match(prompt, /reviewCap: 2/);
  assert.match(prompt, /finalReviewPolicy: reviewer-only/);
});

test("buildDeepworkPrompt has no skill-body injection seam", () => {
  const prompt = buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS);
  assert.match(prompt, /<\/dsmm-workflow-policy>$/u);
  assert.doesNotMatch(prompt, /<dsmm-skill|# Brainstorming/u);
});

test("buildDeepworkPrompt preserves legacy workflow policy when explicit", () => {
  const legacy = buildDeepworkPrompt({ ...DEFAULT_DSMM_SETTINGS, workflow: { ...DEFAULT_DSMM_SETTINGS.workflow, policy: "legacy" } });
  assert.match(legacy, /strictGates: true/);
  assert.match(legacy, /reviewCap: 5/);
});

test("all source role/category bodies assemble once and category family blocks stay out of persistent personas", () => {
  for (const row of SOURCE_ROLE_CATALOG) {
    const role = DSMM_ROLES.find((role) => role.id === row.id)!;
    assert.equal(role.persona, buildRolePersona(row));
    const assembled = `${role.persona}\n${buildDeepworkPrompt(DEFAULT_DSMM_SETTINGS, { selectedPreset: role.id, route: { provider: "fixture", model: "gpt-6.1-sol" } })}`;
    assert.equal(assembled.split("<workflow-model-calibration>").length - 1, 1, role.id);
    assert.equal(assembled.split("</workflow-model-calibration>").length - 1, 1, role.id);
    assert.equal((assembled.match(/# Deepwork Workflow Prompt - default/gu) ?? []).length, 1, role.id);
    assert.equal((assembled.match(/# Shell Command Safety/gu) ?? []).length, 1, role.id);
    assert.doesNotMatch(role.persona, /<model-calibration model=/u);
    assert.ok(role.persona.includes("<dsmm-locale-guidance>"), role.id);
    if (row.promptArtifact !== null) {
      const source = readFileSync(join(packageRoot, row.promptArtifact), "utf8").trim();
      const base = source.replace(/\r?\n?<model-calibration model="([^"]+)">\r?\n([\s\S]*?)\r?\n<\/model-calibration>\r?\n?/gu, "\n").trim();
      assert.ok(role.persona.includes(base), role.id);
    } else assert.ok(role.persona.includes(row.description), role.id);
  }
});

test("source delegation matrices preserve root Builder, bounded child Builder, strict research leaf and local specialists", () => {
  const byId = (id: string) => DSMM_ROLES.find((role) => role.id === id)!;
  assert.ok(byId("dsmm-builder").allowedChildren.includes("dsmm-planner"));
  assert.equal(byId("dsmm-builder").childBuilderAllowedChildren?.includes("dsmm-planner"), false);
  assert.deepEqual(byId("dsmm-research").allowedChildren, []);
  for (const id of ["dsmm-deep", "dsmm-complex", "dsmm-cross-cutting"]) {
    assert.ok(byId(id).allowedChildren.includes("dsmm-coding"));
    assert.equal(byId(id).allowedChildren.includes("dsmm-planner"), false);
    assert.equal(byId(id).allowedChildren.includes("dsmm-complex"), false);
  }
  for (const id of ["dsmm-planner", "dsmm-plan-critic", "dsmm-clarifier"]) {
    assert.ok(byId(id).allowedChildren.includes("dsmm-code-search"));
    assert.equal(byId(id).allowedChildren.includes("dsmm-quick"), false);
  }
  for (const id of ["dsmm-reviewer", "dsmm-oracle", "dsmm-oracle-2nd", "dsmm-cleanup-auditor"]) {
    assert.equal(byId(id).access, "read-only");
    assert.deepEqual(byId(id).allowedChildren, []);
  }
  assert.deepEqual(DSMM_ROLES.filter(role => role.allowedChildren.includes("dsmm-cleanup-auditor")).map(role => role.id), ["dsmm-orchestrator"]);
});
