export const smokeFiles = Object.freeze([
  "client-deployment-validation.test.ts",
  "deployment-config.test.ts",
  "model-family.test.ts",
  "package.test.ts",
  "permission-rules.test.ts",
  "profiles.test.ts",
  "route-json.test.ts",
  "skills.test.ts",
]);

export const moduleSuites = Object.freeze({
  permissions: Object.freeze([
    /^(?:command-approval|deployment-permission|git-command-approval|guards|permission-|shell-command|web-fetch-)/u,
    /^client-permission/u,
    /^native-(?:approval-authority|policy-capture|readonly-shell)/u,
  ]),
  "config-profiles": Object.freeze([
    /^(?:config|configuration|deployment-config|modules-rpc|profile|profiles|preset|session-profile|settings|status|subagent-routing-|surface-rpc)/u,
    /^client-(?:deployment|profile|subagent-routing)/u,
    /^native-(?:deployment-config|modules|profile|preset|subagent-routing)/u,
  ]),
  "native-runtime": Object.freeze([
    /^(?:host-|legacy-session|lsp|managed-activation|native-|recovery-policy|runtime-|session-(?!profile)|state)/u,
  ]),
  "routing-model": Object.freeze([
    /^(?:agent-presets|child-|commands|configured-root-|mode|model-|role-|roles|root-|route-|subagent-routing-)/u,
    /^client-(?:children|native-model-intent|role-tool|subagent-routing)/u,
    /^native-(?:context-identification|delegation|model|request|root|route|role|subagent-routing)/u,
  ]),
  "frontend-package": Object.freeze([
    /^(?:assets|client-|frontend-|generate-role-assets|ordinary-module-delivery|package)/u,
  ]),
  "workflow-resources": Object.freeze([
    /^(?:plan-validation|prompt-|prompts|skills)/u,
  ]),
});

export const integrationSuites = Object.freeze({
  "adaptation-remaining": Object.freeze([
    "native-apply-patch.test.ts",
    "native-role-observation-integration.test.ts",
    "pi-ai-request-headers.test.ts",
  ]),
  "host-boundaries": Object.freeze([
    "native-host-route-boundaries.test.ts",
    "web-fetch-fakeip-rc1.test.ts",
  ]),
  "native-runtime": Object.freeze([
    "host-core-integration.test.ts",
    "host-llm-startup.test.ts",
    "native-approval-authority.test.ts",
    "native-auto-resume.test.ts",
    "native-modules.test.ts",
    "native-readonly-shell.test.ts",
    "native-root-llm.test.ts",
    "native-runtime-bundle.test.ts",
    "native-session-resume-refresh.test.ts",
    "native-subagent-routing.test.ts",
  ]),
  "native-goal": Object.freeze([
    "native-goal.test.ts",
  ]),
  "native-teams": Object.freeze([
    "native-agent-teams.test.ts",
    "native-tree-collaboration.test.ts",
    "native-tree-generic.test.ts",
  ]),
  "profile-switching": Object.freeze([
    "session-profile-tree-host.test.ts",
  ]),
  frontend: Object.freeze([
    "client-deployment-core-browser.test.ts",
    "client-editable-choice-browser.test.ts",
    "client-named-profiles-browser.test.ts",
    "client-role-tool-view.test.ts",
  ]),
  delivery: Object.freeze([
    "frontend-materialization.test.ts",
    "native-root-llm.test.ts",
    "native-runtime-bundle.test.ts",
    "ordinary-module-delivery.test.ts",
  ]),
});
