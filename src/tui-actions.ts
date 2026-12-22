import type { DshAgent, DshCommandInvocation, DshCommandResult, DshLlmRuntime, DshModelSelection } from "./dsh-types.js";
import { symbols } from "@deepseek-ai/cordis";
import { hostModelSelection, latestModelSelectionSeq } from "./role-routing.js";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { createDsmmStatusSnapshot, formatDsmmStatus } from "./status.js";
import { handleDsmmStatusCommand, parseDeepworkCommandInput } from "./commands.js";
import type { DsmmCommandDefinition } from "./commands.js";
import type { DsmmSettingsGetter, DsmmPluginConfig } from "./settings.js";
import type { DeepworkModeController } from "./state.js";
import type { DsmmProfileRuntime } from "./profile-runtime.js";
import type { DsmmSubagentRoutingRuntime } from "./subagent-routing-runtime.js";
import { isSubagentEncouragementPolicy, resolveEncouragementPolicy, SUBAGENT_ENCOURAGEMENT_POLICIES } from "./subagent-routing-types.js";
import type { DsmmDeploymentConfig, DeploymentPathEdit } from "./deployment-config.js";
import type { ProfileSnapshot, ProfileSummary } from "./profile-types.js";
import type { SubagentRoutingProfileSnapshot, SubagentRoutingProfileSummary, SubagentRoutingSessionSnapshot } from "./subagent-routing-types.js";
import type { BeginDsmmTuiAction, DsmmTuiActionAuthority, TuiDialogOption } from "./tui-types.js";

export const DSMM_TUI_COMPONENT_ID = "com.hugefiver.dsmm";
export const DSMM_TUI_CONTRIBUTIONS = Object.freeze({
  manage: `${DSMM_TUI_COMPONENT_ID}.manage`
});

const DIALOG_TIMEOUT_MS = 30_000;
const INHERIT = "inherit";

export interface DsmmTuiActionDependencies {
  controller: DeepworkModeController;
  getSettings: DsmmSettingsGetter;
  profiles: DsmmProfileRuntime;
  subagentRouting?: DsmmSubagentRoutingRuntime;
  deployment: DsmmDeploymentConfig;
  begin: BeginDsmmTuiAction;
}

interface GlobalField {
  id: string;
  label: string;
  path: readonly string[];
  values: readonly { id: string; label: string; value?: unknown }[];
  restart?: boolean;
}

const BOOLEAN_VALUES = Object.freeze([
  { id: INHERIT, label: "Inherit" },
  { id: "true", label: "Enabled", value: true },
  { id: "false", label: "Disabled", value: false }
]);

const GLOBAL_FIELDS: readonly GlobalField[] = Object.freeze([
  { id: "encouragement-policy", label: "Proactive delegation policy", path: ["subagents", "nativeModelRouting", "encouragementPolicy"], values: [
    { id: INHERIT, label: "Inherit" }, ...SUBAGENT_ENCOURAGEMENT_POLICIES.map(value => ({ id: value, label: value, value }))
  ] },
  { id: "root-model-policy", label: "Root model policy", path: ["rootModelPolicy"], values: [
    { id: INHERIT, label: "Inherit" }, { id: "native", label: "Native", value: "native" }, { id: "configured", label: "Configured", value: "configured" }
  ] },
  { id: "default-active", label: "Deepwork default", path: ["defaultActive"], values: BOOLEAN_VALUES },
  { id: "locale", label: "Locale", path: ["locale"], values: [
    { id: INHERIT, label: "Inherit" }, ...["en", "zh-Hans", "zh-Hant", "ja", "ko", "de", "fr", "es", "pt-BR", "ru"].map(value => ({ id: value, label: value, value }))
  ] },
  { id: "workflow-policy", label: "Workflow policy", path: ["workflow", "policy"], values: [
    { id: INHERIT, label: "Inherit" }, { id: "risk-based", label: "Risk based", value: "risk-based" }, { id: "legacy", label: "Legacy", value: "legacy" }
  ] },
  { id: "tool-topology", label: "Subagent tool topology", path: ["subagents", "toolTopology"], values: [
    { id: INHERIT, label: "Inherit" }, { id: "per-role", label: "Per role", value: "per-role" }, { id: "parameterized", label: "Parameterized", value: "parameterized" }
  ] },
  { id: "native-subagent-routing", label: "Native subagent routing", path: ["subagents", "nativeModelRouting", "enabled"], values: BOOLEAN_VALUES },
  { id: "orchestrator-native-routing", label: "Orchestrator native routing", path: ["subagents", "nativeModelRouting", "orchestratorEnabled"], values: BOOLEAN_VALUES },
  { id: "encourage-subagent-routing", label: "Encourage subagent delegation", path: ["subagents", "nativeModelRouting", "encourageSubagent"], values: BOOLEAN_VALUES },
  { id: "deepwork-module", label: "Deepwork module", path: ["modules", "deepwork", "enabled"], values: BOOLEAN_VALUES, restart: true }
]);

async function handleManagedDeepwork(deps: DsmmTuiActionDependencies, invocation: DshCommandInvocation, authority: DsmmTuiActionAuthority): Promise<DshCommandResult> {
  let committed = false;
  try {
    const parsed = parseDeepworkCommandInput(invocation.rawInput);
    const settings = deps.getSettings(invocation.agent);
    if (parsed.action === "on" && deps.getSettings.subagentRuntime !== undefined && !deps.getSettings.subagentRuntime().deliveryFenceReady) {
      return error("Deepwork runtime is unavailable; check native runtime settings and restart status.");
    }
    if (parsed.action === "on" && !settings.modules.deepwork.enabled) {
      return error("Deepwork module is not admitted in this session; mode cannot enable it.");
    }
    const expectedModeRevision = deps.controller.describe(invocation.agent, settings.defaultActive).revision;
    const target = sessionIdentity(invocation);
    const action = parsed.action === "on" ? "enable" : "disable";
    const detail = parsed.message === "" ? "" : ` and steer one message (${bounded(parsed.message, 120)})`;
    const confirmed = await authority.confirm("Confirm Deepwork action", `${action} Deepwork for session ${target}${detail}; mode revision ${expectedModeRevision}.`, action === "enable" ? "Enable" : "Disable");
    if (confirmed !== true) return error("Deepwork action cancelled; no change was started.");
    authority.assertCurrent();
    if (deps.controller.describe(invocation.agent, settings.defaultActive).revision !== expectedModeRevision) {
      return error("Deepwork mode changed; run the command again to confirm the current revision.");
    }
    let committedRevision: string | undefined;
    const outcome = await deps.controller.select(invocation.agent, parsed.action === "on", settings.defaultActive,
      () => authority.assertCurrent(), revision => { committed = true; committedRevision = revision; });
    committed ||= outcome === "committed";
    if (parsed.action === "on" && parsed.message !== "") {
      try {
        authority.assertCurrent();
        const steerRevision = committed ? committedRevision : expectedModeRevision;
        if (steerRevision === undefined || deps.controller.describe(invocation.agent, settings.defaultActive).revision !== steerRevision) {
          return committed
            ? success("Deepwork mode was committed, but the mode changed before the requested steer; no automatic retry was attempted.")
            : error("Deepwork mode changed before the requested steer; run the command again.");
        }
        await invocation.agent.steer?.(createUserMessage({ content: [{ type: "text", text: parsed.message }], source: { kind: "user" } }));
      } catch {
        return committed
          ? success("Deepwork mode was committed, but the requested steer was not confirmed; no automatic retry was attempted.")
          : error("The steer was refused before any confirmed mode change.");
      }
    }
    return parsed.action === "on" ? success("Entering deepwork mode.") : success("Leaving deepwork mode.");
  } catch (cause) {
    return committed
      ? success("Deepwork mode was committed, but the remaining action did not complete; no automatic retry was attempted.")
      : actionError(cause);
  }
}

export function createDsmmManagementCommandDefinition(deps: DsmmTuiActionDependencies): DsmmCommandDefinition {
  return {
    name: "dsmm",
    description: "Manage DSMM status, Deepwork and simple configuration",
    input: { hint: "[status [json]|deepwork [off|message]|config|profiles|routing]" },
    handler: invocation => handleManagement(deps, invocation)
  };
}

async function handleManagement(deps: DsmmTuiActionDependencies, invocation: DshCommandInvocation): Promise<DshCommandResult> {
  const input = invocation.rawInput.trim();
  const match = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(input);
  const subcommand = match?.[1] ?? "";
  const argument = match?.[2] ?? "";
  if (!["", "status", "deepwork", "config", "profiles", "routing"].includes(subcommand)
    || (subcommand === "status" && argument !== "" && argument !== "json")
    || (["config", "profiles", "routing"].includes(subcommand) && argument !== "")) {
    return error("Usage: /dsmm [status [json]|deepwork [off|message]|config|profiles|routing]");
  }
  let authority: DsmmTuiActionAuthority | undefined;
  try {
    authority = deps.begin(invocation, DSMM_TUI_CONTRIBUTIONS.manage, subcommand !== "status");
    let action = subcommand;
    if (action === "") {
      const selected = await authority.select("DSMM", [
        { id: "status", label: "Status", description: "Show desired and admitted state" },
        { id: "deepwork", label: "Deepwork", description: "Enable Deepwork for this session" },
        { id: "config", label: "Global configuration", description: "Edit a limited shared scalar" },
        { id: "profiles", label: "Named profiles", description: "Browse or select an existing profile" },
        { id: "routing", label: "Subagent routing profiles", description: "Browse or select a non-role subagent routing profile" }
      ]);
      if (selected === undefined) return error("DSMM menu cancelled.");
      action = selected;
    }
    authority.assertCurrent();
    if (action === "status") {
      if (argument === "json") return handleDsmmStatusCommand(deps.controller, deps.getSettings, { ...invocation, rawInput: "json" });
      return await managementStatus(deps, invocation, authority);
    }
    if (action === "deepwork") return await handleManagedDeepwork(deps, { ...invocation, rawInput: argument }, authority);
    if (action === "config") return await manageGlobal(deps, authority);
    if (action === "profiles") return await manageProfiles(deps, invocation, authority);
    if (action === "routing") return await manageSubagentRouting(deps, invocation, authority);
    return error("The selected DSMM action is not available.");
  } catch (cause) {
    return actionError(cause);
  } finally {
    authority?.close();
  }
}

async function managementStatus(deps: DsmmTuiActionDependencies, invocation: DshCommandInvocation, authority: DsmmTuiActionAuthority): Promise<DshCommandResult> {
  const settings = deps.getSettings(invocation.agent);
  const admission = deps.getSettings.admission?.(invocation.agent);
  const snapshot = createDsmmStatusSnapshot({ agent: invocation.agent, settings, admission,
    modules: deps.getSettings.moduleStates?.(invocation.agent), modeActive: deps.controller.active(invocation.agent, settings.defaultActive) });
  const desired = await deps.deployment.readDesired();
  authority.assertCurrent();
  const sessionRouting = deps.subagentRouting?.sessionState(invocation.agent);
  const policy = resolveEncouragementPolicy(settings.subagents.nativeModelRouting, sessionRouting?.admission.document, sessionRouting?.encouragementPolicyOverride);
  const desiredPolicy = resolveEncouragementPolicy(desired.settings.subagents.nativeModelRouting, null);
  let futureRoutingLine: string | undefined;
  if (deps.subagentRouting !== undefined) {
    try {
      const routingSnapshot = await deps.subagentRouting.describe();
      authority.assertCurrent();
      futureRoutingLine = `Future subagent routing default: ${routingSnapshot.selectedId ?? "none"}`;
    } catch {
      futureRoutingLine = "Future subagent routing default: unavailable";
    }
  }
  return success([
    formatDsmmStatus(snapshot),
    `Native subagent routing (admitted): enabled=${sessionRouting?.enabledOverride ?? settings.subagents.nativeModelRouting.enabled}; default=${settings.subagents.nativeModelRouting.enabled}; orchestrator=${settings.subagents.nativeModelRouting.orchestratorEnabled}; encourage=${policy === "all"}${sessionRouting === undefined ? "" : `; profile=${sessionRouting.profileId ?? "none"}; scope=${sessionRouting.profileScope}`}; policy=${policy}; policyOverride=${sessionRouting?.encouragementPolicyOverride ?? INHERIT}`,
    "",
    "Desired deployment (future admission)",
    `Root model policy: ${desired.settings.rootModelPolicy}`,
    `Default active: ${desired.settings.defaultActive}`,
    `Locale: ${desired.settings.locale ?? "inherit"}`,
    `Workflow policy: ${desired.settings.workflow.policy}`,
    `Tool topology: ${desired.settings.subagents.toolTopology}`,
    `Native subagent routing: enabled=${desired.settings.subagents.nativeModelRouting.enabled}; orchestrator=${desired.settings.subagents.nativeModelRouting.orchestratorEnabled}; encourage=${desiredPolicy === "all"}; policy=${desiredPolicy}`,
    ...(futureRoutingLine === undefined ? [] : [futureRoutingLine]),
    `Deepwork module desired: ${desired.settings.modules.deepwork.enabled}`,
    `Revisions: global=${desired.globalRevision}; native=${desired.nativeRevision}`
  ].join("\n"));
}

async function manageGlobal(deps: DsmmTuiActionDependencies, authority: DsmmTuiActionAuthority): Promise<DshCommandResult> {
  const snapshot = await deps.deployment.readGlobal();
  authority.assertCurrent();
  const fieldId = await authority.select("Global DSMM field", GLOBAL_FIELDS.map(field => ({ id: field.id, label: field.label,
    description: `${displayValue(getPath(snapshot.config, field.path))}${field.restart ? "; restart may be required" : ""}` })));
  if (fieldId === undefined) return error("Global configuration action cancelled.");
  const field = GLOBAL_FIELDS.find(candidate => candidate.id === fieldId);
  if (field === undefined) return error("The selected Global field is no longer available.");
  authority.assertCurrent();
  const valueId = await authority.select(`Set ${field.label}`, field.values.map(value => ({ id: value.id, label: value.label })));
  if (valueId === undefined) return error("Global configuration action cancelled.");
  const selected = field.values.find(value => value.id === valueId);
  if (selected === undefined) return error("The selected Global value is no longer available.");
  authority.assertCurrent();
  const before = displayValue(getPath(snapshot.config, field.path));
  const after = selected.id === INHERIT ? "inherit" : displayValue(selected.value);
  const message = `Change shared Global ${field.path.join(".")} from ${before} to ${after}, requested by session ${authorityIdentity(authority)} at revision ${snapshot.revision}. Existing admissions are unchanged.${field.restart ? " A Host restart may be required." : ""}`;
  if (await authority.confirm("Confirm Global DSMM change", message, "Save") !== true) return error("Global configuration action cancelled; no write was started.");
  authority.assertCurrent();
  const edit: DeploymentPathEdit = selected.id === INHERIT
    ? { op: "unset", path: [...field.path] }
    : { op: "set", path: [...field.path], value: selected.value };
  const saved = await deps.deployment.saveGlobal({ expectedRevision: snapshot.revision, edits: [edit] }, () => authority.assertCurrent());
  return success(`Saved Global ${field.path.join(".")}=${after}; desired revision is ${saved.revision}.${saved.refreshRequired ? " Refresh is required before another edit." : ""}`);
}

async function manageProfiles(deps: DsmmTuiActionDependencies, invocation: DshCommandInvocation, authority: DsmmTuiActionAuthority): Promise<DshCommandResult> {
  const choiceCursor = latestModelSelectionSeq(invocation.agent);
  const operation = await authority.select("Named profiles", [
    { id: "browse", label: "Browse", description: "Show saved profile IDs, diagnostics and revisions" },
    { id: "future", label: "Select future default", description: "Set or clear the default for new sessions" },
    { id: "session", label: "Apply to current session", description: "Pin a profile or the deployment baseline" }
  ]);
  if (operation === undefined) return error("Named profile action cancelled.");
  authority.assertCurrent();
  const inventory = await deps.profiles.describe();
  authority.assertCurrent();
  if (operation === "browse") return success(formatProfileInventory(inventory));
  const target = await chooseProfile(authority, inventory);
  if (target === undefined) return error("Named profile action cancelled.");
  authority.assertCurrent();
  const id = target === null ? null : target.id;
  const revision = target === null ? undefined : target.revision ?? undefined;
  if (target !== null && revision === undefined) return error("The selected profile has no valid revision and cannot be applied.");
  if (operation === "future") {
    const message = `Change the future Global named-profile default to ${id ?? "deployment baseline"}, requested by session ${authorityIdentity(authority)}; selection revision ${inventory.selectionRevision}${revision === undefined ? "" : `; profile revision ${revision}`}. Current sessions are unchanged.`;
    if (await authority.confirm("Confirm future profile default", message, "Select") !== true) return error("Named profile action cancelled; no selection was started.");
    authority.assertCurrent();
    const selected = await deps.profiles.select({ id, expectedSelectionRevision: inventory.selectionRevision,
      ...(revision === undefined ? {} : { expectedRevision: revision }) }, () => authority.assertCurrent());
    return success(`Future named-profile default is ${selected.selectedId ?? "deployment baseline"}; current sessions were not changed.${selected.refreshRequired ? " The commit succeeded, but refresh is required before another profile action." : ""}`);
  }
  const chooseModel = id === null ? undefined : captureProfileModelChoice(invocation.agent, choiceCursor);
  const session = await deps.profiles.getSession(invocation.agent);
  authority.assertCurrent();
  let useModel = false;
  if (chooseModel !== undefined) {
    const action = await authority.select(`Apply ${id} to this session`, [
      { id: "apply-only", label: "Apply profile only", description: "Keep the current session model" },
      { id: "apply-model", label: "Apply and use profile model", description: "Select the admitted profile’s model for this session" }
    ]);
    if (action === undefined) return error("Session profile action cancelled; no maintenance was started.");
    useModel = action === "apply-model";
  }
  const modelNotice = useModel ? " Also select the admitted profile’s model for this session."
    : chooseModel === undefined && id !== null ? " Keep the current model. Use /model to select a model on this Host." : " Keep the current model.";
  const message = `Apply ${id ?? "deployment baseline"} to live root session ${session.sessionId}; admission ${session.admissionEpoch}; selection revision ${session.selection.selectionRevision}${revision === undefined ? "" : `; profile revision ${revision}`}.${modelNotice}`;
  if (await authority.confirm("Confirm session profile", message, "Apply") !== true) return error("Session profile action cancelled; no maintenance was started.");
  authority.assertCurrent();
  const selected = await deps.profiles.selectSession({ sessionId: session.sessionId, id,
    expectedSelectionRevision: session.selection.selectionRevision, expectedAdmissionEpoch: session.admissionEpoch,
    ...(revision === undefined ? {} : { expectedRevision: revision }) }, invocation.agent, authority.signal, () => authority.assertCurrent());
  const refreshRequired = selected.refreshRequired === true || selected.selection.refreshRequired === true;
  const applied = `Applied ${id ?? "deployment baseline"} to session ${session.sessionId}; admission epoch ${selected.admissionEpoch}.`;
  if (refreshRequired) return success(`${applied} Refresh is required before another profile action.${useModel ? " The profile model was not selected." : ""}`);
  if (!useModel || chooseModel === undefined) return success(`${applied}${id !== null && chooseModel === undefined ? " Use /model to change the session model." : ""}`);
  if (selected.sessionId !== session.sessionId || selected.canSelectModel !== true || selected.profileModel === undefined) {
    return success(`${applied} The profile model is unavailable; use /model to choose a session model.`);
  }
  try {
    const outcome = await chooseModel(selected.profileModel, authority, selected.admissionEpoch);
    return success(`${applied} ${outcome}`);
  } catch {
    return success(`${applied} Model selection was not confirmed; check /model.`);
  }
}

function captureProfileModelChoice(agent: DshAgent, cursor: number) {
  const selector = hostModelSelection(agent);
  const llm = agent.ctx?.get?.<DshLlmRuntime>("llm");
  if (selector === undefined || typeof llm?.resolveCallConfig !== "function" || (!agent.session.snapshotEvents && !agent.session.events)) return undefined;
  const resolve = llm.resolveCallConfig.bind(llm);
  const current = selector.current();
  const before = current === undefined ? undefined : { ...current };
  const llmOwner = Reflect.get(llm, symbols.original) ?? llm;
  return async ({ provider, model, reasoningEffort }: DshModelSelection, authority: DsmmTuiActionAuthority, epoch: string): Promise<string> => {
    const choiceUnchanged = () => {
      authority.assertApplied(epoch);
      const liveLlm = agent.ctx?.get?.<DshLlmRuntime>("llm");
      if (hostModelSelection(agent) !== selector || !liveLlm || (Reflect.get(liveLlm, symbols.original) ?? liveLlm) !== llmOwner) {
        throw new Error("The session model service changed.");
      }
      const now = selector.current();
      return latestModelSelectionSeq(agent) === cursor && before?.provider === now?.provider && before?.model === now?.model && before?.reasoningEffort === now?.reasoningEffort;
    };
    const newerChoice = "Kept the newer session model choice.";
    if (!choiceUnchanged()) return newerChoice;
    const route = { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
    const resolved = await resolve({ ...route }, authority.signal);
    if (!choiceUnchanged()) return newerChoice;
    if (resolved.provider !== provider || resolved.model !== model || (reasoningEffort !== undefined && resolved.reasoningEffort !== reasoningEffort)) {
      return "The Host could not resolve the exact profile model and effort; use /model to choose a session model.";
    }
    selector.select(route);
    return `Selected ${provider}/${model} for this session.`;
  };
}

async function chooseProfile(authority: DsmmTuiActionAuthority, inventory: ProfileSnapshot): Promise<ProfileSummary | null | undefined> {
  const available = inventory.profiles.filter(profile => profile.error === undefined && typeof profile.revision === "string");
  const pageSize = 96;
  let page = 0;
  while (true) {
    const start = page * pageSize;
    const rows = available.slice(start, start + pageSize);
    const options: TuiDialogOption[] = [
      { id: "baseline", label: "Deployment baseline", description: "Clear the named-profile selection" },
      ...rows.map((profile, index) => ({ id: `profile:${start + index}`, label: bounded(profile.label?.trim() || profile.id, 120), description: `${profile.id}; revision ${profile.revision}` })),
      ...(page > 0 ? [{ id: "previous", label: "Previous page" }] : []),
      ...(start + pageSize < available.length ? [{ id: "next", label: "Next page" }] : [])
    ];
    const answer = await authority.select("Choose a saved profile", options);
    if (answer === undefined) return undefined;
    authority.assertCurrent();
    if (answer === "baseline") return null;
    if (answer === "previous") { page--; continue; }
    if (answer === "next") { page++; continue; }
    const match = /^profile:(\d+)$/u.exec(answer);
    if (match === null) return undefined;
    const selected = available[Number(match[1])];
    if (selected !== undefined) return selected;
  }
}

function formatProfileInventory(snapshot: ProfileSnapshot): string {
  const rows = snapshot.profiles.map(profile => `${profile.id} | ${bounded(profile.label?.trim() || "unlabelled", 80)} | ${profile.error?.code ?? profile.revision ?? "unavailable"}`);
  return [
    `Future default: ${snapshot.selectedId ?? "deployment baseline"}`,
    `Selection revision: ${snapshot.selectionRevision}`,
    `Store: ${snapshot.origin ?? "unknown"}; ${snapshot.readOnly ? "read-only" : "writable"}`,
    ...(rows.length === 0 ? ["No saved named profiles."] : rows)
  ].join("\n");
}

async function manageSubagentRouting(deps: DsmmTuiActionDependencies, invocation: DshCommandInvocation, authority: DsmmTuiActionAuthority): Promise<DshCommandResult> {
  if (deps.subagentRouting === undefined) return error("Subagent routing profile store is unavailable.");
  const operation = await authority.select("Subagent routing profiles", [
    { id: "browse", label: "Browse", description: "Show saved subagent routing profiles, diagnostics and revisions" },
    { id: "future", label: "Select future default", description: "Set or clear the non-role subagent routing default for new sessions" },
    { id: "session-toggle", label: "Session routing switch", description: "Enable, disable, or inherit the global default for this session" },
    { id: "session-policy", label: "Session delegation policy", description: "Choose which categories to delegate proactively" },
    { id: "session-profile", label: "Session routing profile", description: "Inherit the default, use no profile, or select a saved profile" }
  ]);
  if (operation === undefined) return error("Subagent routing profile action cancelled.");
  authority.assertCurrent();
  if (operation === "session-policy") {
    const session = await deps.subagentRouting.describeSession(invocation.agent, deps.getSettings(invocation.agent));
    authority.assertCurrent();
    const choice = await authority.select("Session delegation policy", [
      { id: INHERIT, label: `Inherit (${session.inheritedEncouragementPolicy})` },
      ...SUBAGENT_ENCOURAGEMENT_POLICIES.map(id => ({ id, label: id })),
    ]);
    if (choice !== INHERIT && !isSubagentEncouragementPolicy(choice)) return error("Session policy action cancelled.");
    authority.assertCurrent();
    if (await authority.confirm("Confirm delegation policy", `Set session ${session.sessionId} policy to ${choice}; revision ${session.revision}.`, "Apply") !== true) {
      return error("Session policy action cancelled.");
    }
    const updated = await deps.subagentRouting.updateSession(invocation.agent, {
      sessionId: session.sessionId, encouragementPolicy: choice === INHERIT ? null : choice, expectedRevision: session.revision,
    }, deps.getSettings(invocation.agent), () => authority.assertCurrent());
    return success(`Session delegation policy: ${updated.encouragementPolicy}; override=${updated.encouragementPolicyOverride ?? INHERIT}.`);
  }
  const inventory = await deps.subagentRouting.describe();
  authority.assertCurrent();
  if (operation === "browse") {
    const session = await deps.subagentRouting.describeSession(invocation.agent, deps.getSettings(invocation.agent));
    authority.assertCurrent();
    return success(formatSubagentRoutingInventory(inventory, session));
  }
  if (operation === "session-toggle") {
    const session = await deps.subagentRouting.describeSession(invocation.agent, deps.getSettings(invocation.agent));
    authority.assertCurrent();
    const enabled = await authority.select("Session native subagent routing", [
      { id: "true", label: "Enabled", description: "Enable routing guidance even when the global default is off" },
      { id: "false", label: "Disabled", description: "Disable routing guidance even when the global default is on" },
      { id: INHERIT, label: "Inherit", description: `Use the global default (${session.defaultEnabled ? "enabled" : "disabled"})` }
    ]);
    if (enabled === undefined) return error("Session routing action cancelled.");
    authority.assertCurrent();
    const enabledOverride = enabled === INHERIT ? null : enabled === "true";
    if (await authority.confirm("Confirm session routing switch", `Set session ${session.sessionId} routing override to ${enabledOverride ?? "inherit"}; revision ${session.revision}.`, "Apply") !== true) {
      return error("Session routing action cancelled; no write was started.");
    }
    const updated = await deps.subagentRouting.updateSession(invocation.agent, {
      sessionId: session.sessionId, enabled: enabledOverride, expectedRevision: session.revision,
    }, deps.getSettings(invocation.agent), () => authority.assertCurrent());
    return success(`Session routing is ${updated.enabled ? "enabled" : "disabled"}; override=${updated.enabledOverride ?? "inherit"}.`);
  }
  if (operation === "session-profile") {
    const target = await chooseSubagentRoutingProfile(authority, inventory, true);
    if (target === undefined) return error("Session routing profile action cancelled.");
    authority.assertCurrent();
    const session = await deps.subagentRouting.describeSession(invocation.agent, deps.getSettings(invocation.agent));
    const profileScope = target === "inherit" ? "inherit" : target === null ? "none" : "selected";
    const profileId = profileScope === "selected" ? target === null || target === "inherit" ? null : target.id : null;
    if (await authority.confirm("Confirm session routing profile", `Set session ${session.sessionId} routing profile scope to ${profileScope}${profileId === null ? "" : ` (${profileId})`}; revision ${session.revision}.`, "Apply") !== true) {
      return error("Session routing profile action cancelled; no write was started.");
    }
    const updated = await deps.subagentRouting.updateSession(invocation.agent, {
      sessionId: session.sessionId, profileScope, profileId, expectedRevision: session.revision,
    }, deps.getSettings(invocation.agent), () => authority.assertCurrent());
    return success(`Session routing profile is ${updated.profileId ?? (updated.profileScope === "inherit" ? "inherited default (none)" : "none")}; scope=${updated.profileScope}.`);
  }
  if (operation !== "future") return error("The selected subagent routing action is not available.");
  const target = await chooseSubagentRoutingProfile(authority, inventory);
  if (target === undefined || target === "inherit") return error("Subagent routing profile action cancelled.");
  authority.assertCurrent();
  const id = target === null ? null : target.id;
  const revision = target === null ? undefined : target.revision ?? undefined;
  if (target !== null && revision === undefined) return error("The selected subagent routing profile has no valid revision and cannot be selected.");
  const message = `Change the future non-role subagent routing default to ${id ?? "none"}, requested by session ${authorityIdentity(authority)}; selection revision ${inventory.selectionRevision}${revision === undefined ? "" : `; profile revision ${revision}`}. Running sessions keep their captured routing profile.`;
  if (await authority.confirm("Confirm future subagent routing default", message, "Select") !== true) {
    return error("Subagent routing profile action cancelled; no selection was started.");
  }
  authority.assertCurrent();
  const selected = await deps.subagentRouting.select({
    id,
    expectedSelectionRevision: inventory.selectionRevision,
    ...(revision === undefined ? {} : { expectedRevision: revision })
  }, () => authority.assertCurrent());
  return success(`Future subagent routing default is ${selected.selectedId ?? "none"}; running sessions keep their captured routing profile.`);
}

async function chooseSubagentRoutingProfile(authority: DsmmTuiActionAuthority, inventory: SubagentRoutingProfileSnapshot, session = false): Promise<SubagentRoutingProfileSummary | "inherit" | null | undefined> {
  const available = inventory.profiles.filter(profile => profile.error === undefined && typeof profile.revision === "string");
  const pageSize = 96;
  let page = 0;
  while (true) {
    const start = page * pageSize;
    const rows = available.slice(start, start + pageSize);
    const options: TuiDialogOption[] = [
      ...(session ? [{ id: INHERIT, label: "Inherit default", description: "Use the current global default routing profile" }] : []),
      { id: "none", label: session ? "Do not use a profile" : "None (disable default)", description: session ? "Disable profile-specific routing for this session" : "Clear the non-role subagent routing default" },
      ...rows.map((profile, index) => ({ id: `routing:${start + index}`, label: bounded(profile.label?.trim() || profile.id, 120), description: `${profile.id}; revision ${profile.revision}` })),
      ...(page > 0 ? [{ id: "previous", label: "Previous page" }] : []),
      ...(start + pageSize < available.length ? [{ id: "next", label: "Next page" }] : [])
    ];
    const answer = await authority.select("Choose a subagent routing profile", options);
    if (answer === undefined) return undefined;
    authority.assertCurrent();
    if (answer === INHERIT && session) return "inherit";
    if (answer === "none") return null;
    if (answer === "previous") { page--; continue; }
    if (answer === "next") { page++; continue; }
    const match = /^routing:(\d+)$/u.exec(answer);
    if (match === null) return undefined;
    const selected = available[Number(match[1])];
    if (selected !== undefined) return selected;
  }
}

function formatSubagentRoutingInventory(snapshot: SubagentRoutingProfileSnapshot, session: SubagentRoutingSessionSnapshot): string {
  const rows = snapshot.profiles.map(profile => `${profile.id} | ${bounded(profile.label?.trim() || "unlabelled", 80)} | ${profile.error?.code ?? profile.revision ?? "unavailable"}`);
  return [
    `This session: enabled=${session.enabled}; override=${session.enabledOverride ?? "inherit"}; profile=${session.profileId ?? "none"}; scope=${session.profileScope}; encourage=${session.encourageSubagent}`,
    `Session profile revision: ${session.appliedRevision ?? "none"}`,
    `Session delegation policy: ${session.encouragementPolicy}; override=${session.encouragementPolicyOverride ?? INHERIT}; inherited=${session.inheritedEncouragementPolicy}`,
    `Future default: ${snapshot.selectedId ?? "none"}`,
    `Selection revision: ${snapshot.selectionRevision}`,
    `Native routing switches: enabled=${snapshot.routingEnabled ?? false}; orchestrator=${snapshot.orchestratorEnabled ?? false}; policy=${resolveEncouragementPolicy(snapshot, null)}`,
    `Store: ${snapshot.origin ?? "unknown"}; ${snapshot.readOnly ? "read-only" : "writable"}`,
    ...(rows.length === 0 ? ["No saved subagent routing profiles."] : rows)
  ].join("\n");
}

function getPath(value: DsmmPluginConfig, path: readonly string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

function displayValue(value: unknown): string {
  return value === undefined ? "inherit" : typeof value === "string" || typeof value === "boolean" ? String(value) : "configured";
}

function sessionIdentity(invocation: DshCommandInvocation): string {
  return bounded(invocation.agent.id ?? invocation.agent.session.id ?? "unknown", 80);
}

function authorityIdentity(authority: DsmmTuiActionAuthority): string {
  return bounded(authority.agent.id ?? authority.agent.session.id ?? "unknown", 80);
}

function bounded(value: string, limit: number): string {
  const clean = value.replace(/[\u0000-\u001F\u007F]/gu, " ").replace(/\s+/gu, " ").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, Math.max(0, limit - 1))}…`;
}

function success(text: string): DshCommandResult { return { kind: "success", text }; }
function error(text: string): DshCommandResult { return { kind: "error", text }; }
function actionError(cause: unknown): DshCommandResult {
  if (cause instanceof Error && cause.name === "AbortError") return error("DSMM action cancelled; no new write was started.");
  return error(cause instanceof Error ? bounded(cause.message, 400) : "The Host refused the DSMM action.");
}

export { DIALOG_TIMEOUT_MS };
