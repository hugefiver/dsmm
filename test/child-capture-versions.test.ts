import assert from "node:assert/strict";
import { test } from "node:test";
import { admissionFromChildCapture, parseChildAdmissionCapture } from "../src/child-capture.ts";
import { resolveConfig } from "../src/settings.ts";

const historical = { deepseekV4ProCalibration: "strict", deepseekV4ProDefaultReasoningEffort: "high", deepseekFlashCalibration: "auto", deepseekFlashDefaultReasoningEffort: "low" };
function payload(version: 1 | 2 | 3, revision = "a".repeat(64)) {
  const settings = resolveConfig({ defaultActive: true, roleRouting: { "dsmm-reviewer": { primary: { provider: "native", model: "model", reasoningEffort: "off" } } } });
  const { modules, roleRouting, runtimePolicy, workflow, guards, runtimeRecovery, defaultActive, skills } = settings;
  return { version, ...version === 3 ? { delegationMode: "one-shot" } : {}, childSessionId: "child", parentSessionId: "parent", role: "dsmm-reviewer", profilePin: { id: "focus", revision },
    originalAdmissionEpoch: "b".repeat(64), invocation: { level: "high", initialRoute: roleRouting["dsmm-reviewer"]!.primary, routeSource: "primary",
      ...version === 1 ? {} : { requestedRoute: roleRouting["dsmm-reviewer"]!.primary, effortSource: "dsmm-config" } },
    runtimePolicyCapture: { modules, roleRouting, runtimePolicy, workflow, guards, runtimeRecovery, defaultActive, skills,
      subagents: { enableRunInBackground: false, backgroundMode: "one-shot" }, ...version === 3 ? {} : historical },
    authorityCeiling: { roles: ["dsmm-reviewer"], readOnly: true, allowRouteOverride: false, maxDepth: 2 }, toolTopology: "per-role",
    ...version === 1 ? {} : { modelParameterPolicy: { mode: "native-defaults" } } };
}

for (const version of [1, 2, 3] as const) for (const skill of ["report-fidelity", "avoid-ai-slop"] as const) test(`v${version} ${skill} admission uses captured policy and denies an uncaptured skill`, () => {
  const currentParent = resolveConfig({ skills: { [skill]: true } });
  for (const enabled of [true, false]) {
    const raw = payload(version);
    raw.runtimePolicyCapture.skills[skill] = enabled;
    const captured = parseChildAdmissionCapture(raw);
    assert.equal(admissionFromChildCapture(captured, currentParent).settings.skills[skill], enabled);
  }
  const historical = payload(version);
  Reflect.deleteProperty(historical.runtimePolicyCapture.skills, skill);
  const captured = parseChildAdmissionCapture(historical);
  assert.equal(Object.hasOwn(captured.runtimePolicyCapture.skills, skill), false);
  const restored = admissionFromChildCapture(captured, currentParent);
  assert.equal(restored.settings.skills[skill], false);
  assert.deepEqual(restored.childCapture, captured);
  assert.deepEqual(restored.childCapture?.authorityCeiling, historical.authorityCeiling);
  assert.equal(restored.epoch, historical.originalAdmissionEpoch);
  for (const invalid of [null, "true", 1]) {
    assert.throws(() => parseChildAdmissionCapture({ ...historical, runtimePolicyCapture: { ...historical.runtimePolicyCapture,
       skills: { ...historical.runtimePolicyCapture.skills, [skill]: invalid } } }));
  }
  assert.throws(() => parseChildAdmissionCapture({ ...historical, runtimePolicyCapture: { ...historical.runtimePolicyCapture,
    skills: { ...historical.runtimePolicyCapture.skills, unknown: true } } }));
});

for (const version of [1, 2, 3] as const) test(`v${version} background policy restores captured force without inheriting the current parent's switch`, () => {
  const current = resolveConfig({ subagents: { forceBackground: true, enableRunInBackground: true } });
  const raw = payload(version);
  assert.equal(admissionFromChildCapture(parseChildAdmissionCapture(raw), current).settings.subagents.forceBackground, false);
  assert.equal(Object.hasOwn(raw.runtimePolicyCapture.subagents, "forceBackground"), false);
  for (const forceBackground of [true, false]) {
    const captured = parseChildAdmissionCapture({ ...raw, runtimePolicyCapture: { ...raw.runtimePolicyCapture,
      subagents: { ...raw.runtimePolicyCapture.subagents, forceBackground } } });
    assert.equal(admissionFromChildCapture(captured, current).settings.subagents.forceBackground, forceBackground);
    assert.equal(Object.isFrozen(captured.runtimePolicyCapture.subagents), true);
  }
  for (const forceBackground of [null, "true", 1, undefined]) assert.throws(() => parseChildAdmissionCapture({ ...raw,
    runtimePolicyCapture: { ...raw.runtimePolicyCapture, subagents: { ...raw.runtimePolicyCapture.subagents, forceBackground } } }));
});

test("capture grammar rejects private configuration and incomplete policy while deployment settings never relax captured authority", () => {
  const raw = { ...payload(3), locale: "ja" as const };
  raw.runtimePolicyCapture.guards.gitWriteGuard = "deny";
  raw.runtimePolicyCapture.guards.gitWriteScope = "high-risk";
  for (const changed of [{ ...raw, credentials: "private" }, { ...raw, runtimePolicyCapture: { ...raw.runtimePolicyCapture, lsp: { env: { TOKEN: "private" } } } },
    { ...raw, authorityCeiling: { ...raw.authorityCeiling, readOnly: "true" } }, { ...raw, invocation: { ...raw.invocation, level: "auto" } }]) assert.throws(() => parseChildAdmissionCapture(changed));
  const incomplete = structuredClone(raw);
  Reflect.deleteProperty(incomplete.runtimePolicyCapture.guards, "gitWriteGuard");
  assert.throws(() => parseChildAdmissionCapture(incomplete));
  const admitted = admissionFromChildCapture(parseChildAdmissionCapture(raw), resolveConfig({ locale: "ru", guards: { gitWriteGuard: "off", gitWriteScope: "all-writes" }, subagents: { allowRouteOverride: true },
    roleRouting: { "dsmm-reviewer": { primary: { provider: "new", model: "new" } } } }));
  assert.equal(admitted.settings.guards.gitWriteGuard, "deny"); assert.equal(admitted.settings.guards.gitWriteScope, "high-risk");
  assert.equal(admitted.settings.subagents.allowRouteOverride, false);
  assert.equal(admitted.settings.locale, "ja");
  assert.deepEqual(admitted.settings.roleRouting["dsmm-reviewer"]?.primary, raw.invocation.initialRoute);
  assert.equal(admitted.epoch, raw.originalAdmissionEpoch);
});

for (const version of [1, 2, 3] as const) test(`v${version} child capture accepts retired guards.planFormatValidation booleans and rejects invalid types`, () => {
  for (const planFormatValidation of [true, false]) {
    const raw = payload(version);
    const withRetired = { ...raw, runtimePolicyCapture: { ...raw.runtimePolicyCapture, guards: { ...raw.runtimePolicyCapture.guards, planFormatValidation } } };
    const captured = parseChildAdmissionCapture(withRetired);
    const restored = admissionFromChildCapture(captured, resolveConfig());
    assert.equal(Object.hasOwn(restored.settings.guards, "planFormatValidation"), false);
  }
  for (const invalid of [null, "true", 1]) {
    const raw = payload(version);
    assert.throws(() => parseChildAdmissionCapture({ ...raw, runtimePolicyCapture: { ...raw.runtimePolicyCapture, guards: { ...raw.runtimePolicyCapture.guards, planFormatValidation: invalid } } }));
  }
});
