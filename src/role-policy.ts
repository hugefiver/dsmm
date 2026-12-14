import { nativeIsOwnedBy, nativeSameTree, nativeTreeRoot } from "./native-ownership.js";
import type { DsmmDelegationCeiling } from "./session-metadata.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { SubagentError, delegationDepthOf } from "@deepseek-ai/dsh-subagent";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { Context, symbols } from "@deepseek-ai/cordis";
import type { AgentToolRegistry, ToolRestriction, ToolRuntime, ToolDefinition, ToolExecution } from "@deepseek-ai/dsh-tools";
import type { DshAgent, DshContext, DshAgentsRegistry } from "./dsh-types.js";
import { DSMM_ROLES, allowedRoleChildren, isDsmmRoleId } from "./roles.js";
export { allowedRoleChildren } from "./roles.js";
import type { DsmmRoleId } from "./roles.js";
import type { DsmmProfileAdmission, DsmmSettings, DsmmSettingsGetter } from "./settings.js";
import { isRootRoleEnabled } from "./settings.js";
import { bindRoleInvocation } from "./role-invocation.js";
import type { ResolvedRoleInvocation } from "./role-invocation.js";
import { captureRoleRuntimePolicy } from "./routing-policy.js";
import type { DeepworkModeController } from "./state.js";
import { resolveEffectiveDsmmRole, resolveSelectedAgentPreset } from "./session-scope.js";
import { scopeParentOf } from "./native-scope.js";
import { ptcExecutionChecks, ptcRoot, stockWrappers } from "./ptc-roots.js";
import { isNativeModelSelectableDelegationTool, readSessionAllowedSubagentModels } from "./subagent-routing-guidance.js";

// A delegation retains the first live PTC ceiling. Durable filters carry names only.
const ptcCeilings = new WeakMap<ToolRestriction, {
  entry: ToolDefinition;
  definitions: Map<string, { definition: ToolDefinition; execute: ToolDefinition["execute"] }>;
}>();

export interface DsmmRoleIdentity {
  readonly role?: DsmmRoleId;
  readonly child: boolean;
  readonly epoch: string;
  readonly parent?: DshAgent;
  readonly owner?: DshAgent;
  readonly creatorId?: string;
  readonly maxDepth?: number;
  readonly targetCeiling?: readonly DsmmRoleId[];
  readonly readOnly?: boolean;
  readonly toolFilter?: ToolRestriction;
  readonly preset?: string;
  readonly independentComposition?: boolean;
}
const liveIdentities = new WeakMap<DshAgent, DsmmRoleIdentity>();
export const READONLY_ROLE_DENIED_TOOLS = ["write", "edit", "apply_patch", "bash", "pwsh"] as const;
const readTools = new Set(["read", "glob", "grep", "read_image", "web_search", "web_fetch", "skill", "load_skill", "structured_output", "send_message", "interrupt_agent", "list_agents", "wait_agent", "list_subagent_models", "team_task_list", "team_task_get", "exit_plan_mode", "ask_user_question", "todo_write", "job_output", "job_list", "job_kill"]);
const readLsp = new Set(["status", "diagnostics", "goto_definition", "find_references", "find_symbol_related", "symbols", "prepare_rename"]);
export function roleToolName(role: DsmmRoleId): string { return role.replace(/-/gu, "_"); }
export function roleFromToolName(name: string): DsmmRoleId | undefined { return name === "explore" ? "dsmm-code-search" : DSMM_ROLES.find(row => roleToolName(row.id) === name)?.id; }
export function readonlyRoleTool(name: string, settings: DsmmSettings): boolean { return readTools.has(name) || name === `mcp__${settings.lsp.serverName}__${name.split("__").at(-1)}` && readLsp.has(name.split("__").at(-1)!); }
export function inheritToolFilter(parent?: ToolRestriction, requested?: ToolRestriction): ToolRestriction | undefined {
  if (parent === undefined && requested === undefined) return undefined;
  const allow = parent?.allow === undefined ? requested?.allow : requested?.allow === undefined ? parent.allow : parent.allow.filter(name => requested.allow!.includes(name));
  const filter = Object.freeze({ ...(allow === undefined ? {} : { allow: Object.freeze([...allow]) }), deny: Object.freeze([...new Set([...parent?.deny ?? [], ...requested?.deny ?? []])]) });
  const ceiling = (parent && ptcCeilings.get(parent)) ?? (requested && ptcCeilings.get(requested));
  if (ceiling) ptcCeilings.set(filter, ceiling);
  return filter;
}
export function resolveAdmittedDsmmRole(agent: DshAgent, settings: DsmmSettings, active: boolean): DsmmRoleId | undefined {
  const identity = liveIdentities.get(agent);
  if (identity !== undefined) return identity.role;
  if (Context.is(agent.ctx)) {
    if (!settings.modules.deepwork.enabled || !agent.ctx.get("dsmmNativeAdmission")?.owns(agent as Agent) || agent.session.header?.origin === "subagent") return undefined;
    const preset = agent.ctx.get("agentPresets")?.composedPreset(agent.ctx);
    const role = isDsmmRoleId(preset) ? preset : undefined;
    return role !== undefined && settings.roles[role] ? role : undefined;
  }
  return resolveEffectiveDsmmRole(agent, settings, active);
}
interface ToolCall {
  readonly agent: Agent; readonly context: Context; readonly registry: object; readonly realm?: object;
  readonly scopeParent?: object; readonly owner?: DshAgent; readonly parentSession?: string;
  readonly name: string; readonly args: unknown; readonly callId: ToolExecution["callId"]; readonly signal: AbortSignal;
  readonly definition?: ToolDefinition; readonly body?: ToolDefinition["execute"]; readonly argumentsJson?: string;
  readonly toolFilter: ToolRestriction;
}

/** Role and exact-call restrictions; no child creation or execution owner. */
export class DsmmRolePolicy {
  private readonly executions = new AsyncLocalStorage<Readonly<ToolExecution>>();
  private readonly toolCalls = new WeakMap<object, ToolCall>();
  private readonly toolIdentities = new WeakMap<DshAgent, { realm: object; definitions: Map<string, ToolDefinition> }>();
  private readonly controlledDefinitions = new WeakSet<ToolDefinition>();
  private readonly bindings = new WeakMap<DshAgent, Set<AgentToolRegistry>>();
  trackBindings(agent: DshAgent, registry: AgentToolRegistry): () => void {
    const sources = this.bindings.get(agent) ?? new Set<AgentToolRegistry>();
    sources.add(registry);
    this.bindings.set(agent, sources);
    return () => { sources.delete(registry); };
  }
  visibleDefinitions(agent: DshAgent, tools: ToolRuntime): readonly ToolDefinition[] {
    const entries = tools.getAll(agent as Agent);
    const entry = entries.find(tool => tool.name === "run_code");
    if (!entry) return entries;
    const registry = ptcRoot(entry);
    if (registry) return [...entries, ...registry.bindings(agent as Agent)];
    // Stock PTC has no public registry lookup; only project DSMM-owned bindings.
    return [...entries, ...[...this.bindings.get(agent) ?? []].flatMap(source => source.getAll(agent as Agent))];
  }
  private visibleDefinition(agent: DshAgent, tools: ToolRuntime, name: string): ToolDefinition | undefined {
    const direct = tools.get(name, agent as Agent);
    if (direct) return direct;
    const entry = tools.get("run_code", agent as Agent);
    if (!entry) return undefined;
    const registry = ptcRoot(entry);
    if (registry) return registry.bindings(agent as Agent).find(tool => tool.name === name);
    for (const source of this.bindings.get(agent) ?? []) {
      const definition = source.get(name, agent as Agent);
      if (definition) return definition;
    }
    return undefined;
  }
  constructor(private readonly ctx: DshContext, private readonly getSettings: DsmmSettingsGetter, _mode: DeepworkModeController) {}
  private agents(): DshAgentsRegistry { const agents = this.ctx.get?.<DshAgentsRegistry>("agents"); if (!agents) throw new SubagentError("Native registry unavailable", "UNAUTHORIZED"); return agents; }
  assertLive(agent: DshAgent): void { if (!agent.id || this.agents().get(agent.id) !== agent) throw new SubagentError("Exact live Agent required", "UNAUTHORIZED"); }
  private selected(agent: DshAgent): string | undefined {
    return Context.is(agent.ctx) ? agent.ctx.get("agentPresets")?.composedPreset(agent.ctx) : resolveSelectedAgentPreset(agent.session);
  }
  validateRootRole(agent: DshAgent, admission: DsmmProfileAdmission): void {
    this.assertLive(agent);
    const selected = this.selected(agent);
    if (selected?.startsWith("dsmm-") && (!isDsmmRoleId(selected) || !isRootRoleEnabled(admission.settings, selected))) throw new SubagentError("Preset is not eligible as a root", "UNAUTHORIZED");
  }
  bindChild(agent: DshAgent, parent: DshAgent, admission: DsmmProfileAdmission, invocation: ResolvedRoleInvocation, maximum: number | undefined, toolFilter: ToolRestriction, independentComposition = false): void {
    this.assertLive(agent); this.assertLive(parent); this.assertDelegation(parent, invocation.target);
    if (!nativeIsOwnedBy(this.agents(), agent.id!, parent) || agent.session.header?.parentSession !== parent.id || !independentComposition && this.selected(agent) !== this.selected(parent)) throw new SubagentError("Child lineage or composition mismatch", "UNAUTHORIZED");
    if (maximum !== undefined && delegationDepthOf(agent as Agent) > maximum) throw new SubagentError("Delegation depth exceeded", "UNAUTHORIZED");
    const upstream = this.identity(parent);
    liveIdentities.set(agent, Object.freeze({ role: invocation.target, child: true, parent,
      owner: nativeTreeRoot(this.agents(), agent) ?? parent, creatorId: parent.id, maxDepth: this.maximumDepth(parent, maximum),
      preset: this.selected(agent), epoch: admission.epoch, independentComposition, targetCeiling: upstream.targetCeiling,
      readOnly: this.readOnly(upstream) || DSMM_ROLES.find(row => row.id === invocation.target)!.access === "read-only",
      toolFilter: inheritToolFilter(inheritToolFilter(upstream.toolFilter, toolFilter), this.visibleToolCeiling(parent)) }));
    bindRoleInvocation(agent, invocation);
    captureRoleRuntimePolicy(admission.settings, invocation.target, invocation.policy);
  }
  /** Cold identity is proven by native catalog/descriptor evidence before this binding. */
  bindContinuedChild(agent: DshAgent, owner: DshAgent, admission: DsmmProfileAdmission, invocation: ResolvedRoleInvocation | undefined,
    ceiling: DsmmDelegationCeiling, maximum: number | undefined, independentComposition: boolean): void {
    this.assertLive(agent); this.assertModuleAdmission(owner);
    if (!nativeSameTree(this.agents(), agent, owner) || nativeTreeRoot(this.agents(), agent) !== owner
      || agent.id !== ceiling.childId || agent.session.header?.parentSession !== ceiling.creatorId
      || owner.id !== ceiling.rootId || (invocation?.target ?? null) !== ceiling.role) throw new SubagentError("Cold child identity mismatch", "UNAUTHORIZED");
    const maxDepth = this.maximumDepth(owner, maximum, ceiling.maxDepth ?? undefined);
    if (maxDepth !== undefined && delegationDepthOf(agent as Agent) > maxDepth) throw new SubagentError("Delegation depth exceeded", "UNAUTHORIZED");
    const upstream = this.identity(owner);
    liveIdentities.set(agent, Object.freeze({ role: ceiling.role ?? undefined, child: true, owner, creatorId: ceiling.creatorId,
      preset: this.selected(agent), epoch: admission.epoch, independentComposition, maxDepth,
      readOnly: ceiling.readOnly || this.readOnly(upstream) || DSMM_ROLES.find(row => row.id === ceiling.role)?.access === "read-only",
      targetCeiling: Object.freeze(ceiling.targets.filter(target => upstream.targetCeiling === undefined || upstream.targetCeiling.includes(target))),
      toolFilter: inheritToolFilter(inheritToolFilter(upstream.toolFilter, this.visibleToolCeiling(owner)),
        { ...(ceiling.allow === null ? {} : { allow: ceiling.allow }), deny: ceiling.deny }) }));
    if (invocation !== undefined) {
      bindRoleInvocation(agent, invocation);
      captureRoleRuntimePolicy(admission.settings, invocation.target, invocation.policy);
    }
  }
  maximumDepth(agent: DshAgent, ...limits: Array<number | undefined>): number | undefined {
    const values = [this.identity(agent).maxDepth, ...limits].filter((value): value is number => value !== undefined);
    return values.length === 0 ? undefined : Math.min(...values);
  }
  delegationCeiling(agent: DshAgent): Pick<DsmmDelegationCeiling, "readOnly" | "allow" | "deny" | "targets" | "maxDepth"> {
    const identity = this.identity(agent);
    return { readOnly: this.readOnly(identity), allow: identity.toolFilter?.allow ?? null, deny: identity.toolFilter?.deny ?? [],
      targets: this.targets(agent), maxDepth: identity.maxDepth ?? null };
  }
  /** Ordinary native inheritance captures ceilings without inventing a role invocation. */
  bindInheritedChild(agent: DshAgent, parent: DshAgent, admission: DsmmProfileAdmission, continuation = false, maximum?: number): void {
    this.assertLive(agent); this.assertModuleAdmission(parent);
    const upstream = this.identity(parent), preset = this.selected(agent);
    const allowOrchestratorNativeChild = upstream.role === "dsmm-orchestrator"
      && admission.settings.subagents.nativeModelRouting.enabled
      && admission.settings.subagents.nativeModelRouting.orchestratorEnabled
      && (!preset?.startsWith("dsmm-") || preset === "dsmm-orchestrator");
    if (!continuation && (!allowOrchestratorNativeChild && (upstream.role !== undefined || preset?.startsWith("dsmm-"))) || !nativeIsOwnedBy(this.agents(), agent.id!, parent)
      || agent.session.header?.origin !== "subagent" || agent.session.header.parentSession !== parent.id) throw new SubagentError("Ordinary inheritance requires its exact non-controlled parent", "UNAUTHORIZED");
    const maxDepth = this.maximumDepth(parent, maximum);
    if (maxDepth !== undefined && delegationDepthOf(agent as Agent) > maxDepth) throw new SubagentError("Delegation depth exceeded", "UNAUTHORIZED");
    liveIdentities.set(agent, Object.freeze({ child: true, parent, owner: nativeTreeRoot(this.agents(), agent) ?? parent,
      creatorId: parent.id, maxDepth, preset, epoch: admission.epoch, targetCeiling: upstream.targetCeiling,
      readOnly: this.readOnly(upstream), toolFilter: inheritToolFilter(upstream.toolFilter, this.visibleToolCeiling(parent)) }));
  }
  release(agent: DshAgent): void { liveIdentities.delete(agent); this.toolIdentities.delete(agent); }
  assertModuleAdmission(agent: DshAgent): void {
    this.assertLive(agent);
    const settings = this.getSettings(agent), identity = liveIdentities.get(agent), selected = this.selected(agent);
    if (identity?.child) {
      const owner = identity.owner ?? identity.parent!;
      this.assertLive(owner);
      const tree = nativeTreeRoot(this.agents(), agent);
      if ((tree === undefined ? !nativeIsOwnedBy(this.agents(), agent.id!, owner) : tree !== owner)
        || agent.session.header?.parentSession !== identity.creatorId || selected !== identity.preset) {
        throw new SubagentError("Child admission no longer matches composition", "UNAUTHORIZED");
      }
    } else if (agent.session.header?.origin !== "subagent") this.validateRootRole(agent, this.getSettings.admission!(agent));
    const role = identity?.child ? identity.role : (identity?.role ?? (isDsmmRoleId(selected) ? selected : undefined));
    if (role && (!settings.modules.deepwork.enabled || !settings.roles[role])) throw new SubagentError("Role is disabled in the immutable admission", "UNAUTHORIZED");
  }
  identity(agent: DshAgent): DsmmRoleIdentity {
    this.assertLive(agent);
    const existing = liveIdentities.get(agent); if (existing) return existing;
    const settings = this.getSettings(agent), selected = this.selected(agent);
    const parent = this.agents().list().find(row => row !== agent && nativeIsOwnedBy(this.agents(), agent.id!, row));
    if (!parent) this.validateRootRole(agent, this.getSettings.admission!(agent));
    const role = parent ? undefined : isDsmmRoleId(selected) && settings.modules.deepwork.enabled && settings.roles[selected] ? selected : undefined;
    return Object.freeze({ role, child: parent !== undefined, parent, epoch: this.getSettings.admission!(agent).epoch });
  }
  admit(agent: DshAgent): DsmmRoleIdentity { return this.identity(agent); }
  private readOnly(identity: DsmmRoleIdentity): boolean { return identity.readOnly === true || DSMM_ROLES.find(row => row.id === identity.role)?.access === "read-only"; }
  targets(agent: DshAgent): readonly DsmmRoleId[] {
    const identity = this.identity(agent), settings = this.getSettings(agent);
    if (!settings.modules.deepwork.enabled || !identity.role || !settings.roles[identity.role]) return [];
    return allowedRoleChildren(identity.role, identity.child).filter(role => settings.roles[role]
      && (identity.targetCeiling === undefined || identity.targetCeiling.includes(role)) && (!this.readOnly(identity) || DSMM_ROLES.find(row => row.id === role)!.access === "read-only")
      && (identity.toolFilter?.allow === undefined || [roleToolName(role), DSMM_ROLES.find(row => row.id === role)?.kind === "category" ? "dsmm_category" : "dsmm_role"].some(name => identity.toolFilter!.allow!.includes(name)))
      && !identity.toolFilter?.deny?.includes(roleToolName(role)));
  }
  assertDelegation(parent: DshAgent, role: DsmmRoleId) {
    this.assertModuleAdmission(parent);
    if (!this.targets(parent).includes(role)) throw new SubagentError("Role delegation is not admitted", "UNAUTHORIZED");
    return { parent, role, epoch: this.identity(parent).epoch };
  }
  captureTools(agent: DshAgent, tools: ToolRuntime, names: readonly string[] = [], reset = false): void {
    const realm: object = Reflect.get(tools, symbols.original) ?? tools, previous = this.toolIdentities.get(agent);
    const definitions = previous === undefined || reset || previous.realm !== realm ? new Map<string, ToolDefinition>() : previous.definitions;
    for (const definition of this.visibleDefinitions(agent, tools)) {
      const controlled = names.includes(definition.name);
      if (!previous || reset || previous.realm !== realm || controlled) definitions.set(definition.name, definition);
      if (controlled) this.controlledDefinitions.add(definition);
    }
    this.toolIdentities.set(agent, { realm, definitions });
  }
  toolBlacklistDenial(agent: DshAgent, name: string, execution?: Readonly<ToolExecution>): string | undefined { return this.preToolDenial(agent, name, undefined, execution); }
  captureToolExecution(execution: Readonly<ToolExecution>, _full: boolean): void {
    const agent = execution.agent; if (!agent) return;
    if (this.toolCalls.has(execution)) return;
    this.assertLive(agent as DshAgent);
    const agents = agent.ctx.get("agents")!, tools = agent.ctx.get("agentPresets")?.serviceFor(agent, "tools") ?? agent.ctx.get("tools"), definition = execution.definition;
    this.toolCalls.set(execution, { agent, context: agent.ctx, registry: Reflect.get(agents, symbols.original) ?? agents,
      realm: tools === undefined ? undefined : Reflect.get(tools, symbols.original) ?? tools, scopeParent: scopeParentOf(agent),
      owner: this.identity(agent as DshAgent).owner, parentSession: agent.session.header.parentSession,
      name: execution.name, args: execution.arguments, callId: execution.callId, signal: execution.signal,
      toolFilter: this.visibleToolCeiling(agent as DshAgent, execution.toolStep),
      ...(definition === undefined || !this.controlledDefinitions.has(definition) ? {} : { definition, body: definition.execute, argumentsJson: JSON.stringify(execution.arguments) }) });
  }
  /** Visible native names are a narrowing ceiling, never permission to execute a definition. */
  visibleToolCeiling(agent: DshAgent, step?: ToolExecution["toolStep"]): ToolRestriction {
    const native = agent.ctx as Context, tools = native.get("agentPresets")?.serviceFor(agent as Agent, "tools") ?? native.get("tools");
    if (!tools) throw new SubagentError("Native tools unavailable", "UNAUTHORIZED");
    let visible = this.visibleDefinitions(agent, tools);
    const entry = visible.find(tool => tool.name === "run_code");
    const registry = entry && ptcRoot(entry);
    if (registry && step) {
      const declared = new Set(registry.bindings(agent as Agent, step));
      visible = visible.filter(tool => tool === entry || declared.has(tool));
    }
    const filter = Object.freeze({ allow: Object.freeze(visible.map(tool => tool.name)) });
    if (entry && registry) ptcCeilings.set(filter, { entry, definitions: new Map(visible.map(definition => [definition.name, { definition, execute: definition.execute }])) });
    return filter;
  }
  delegationToolFilter(execution: Readonly<ToolExecution>): ToolRestriction {
    this.assertToolExecution(execution);
    const call = this.toolCalls.get(execution);
    if (!call) throw new SubagentError("Native tool execution capture required", "UNAUTHORIZED");
    return call.toolFilter;
  }
  assertToolExecution(execution: Readonly<ToolExecution>): void {
    execution.signal.throwIfAborted(); const agent = execution.agent; if (!agent) return;
    this.assertModuleAdmission(agent as DshAgent);
    const call = this.toolCalls.get(execution); if (!call) return;
    call.signal.throwIfAborted();
    const agents = agent.ctx.get("agents")!, tools = agent.ctx.get("agentPresets")?.serviceFor(agent, "tools") ?? agent.ctx.get("tools");
    const owner = this.identity(agent as DshAgent).owner;
    if (agent !== call.agent || agent.ctx !== call.context || (Reflect.get(agents, symbols.original) ?? agents) !== call.registry
      || (tools === undefined ? undefined : Reflect.get(tools, symbols.original) ?? tools) !== call.realm || scopeParentOf(agent) !== call.scopeParent
      || agent.session.header.parentSession !== call.parentSession || owner !== call.owner) throw new SubagentError("Tool caller ownership changed", "UNAUTHORIZED");
    if (call.definition && (execution.name !== call.name || execution.arguments !== call.args || execution.callId !== call.callId || JSON.stringify(execution.arguments) !== call.argumentsJson
      || call.definition.execute !== call.body || execution.definition !== call.definition || !tools || this.visibleDefinition(agent, tools, call.name) !== call.definition)) throw new SubagentError("Tool invocation changed", "UNAUTHORIZED");
  }
  beforeToolDecision<T>(operation: () => T): T { return this.executions.exit(operation); }
  duringToolExecution<T>(execution: Readonly<ToolExecution>, operation: () => Promise<T>): Promise<T> { this.assertToolExecution(execution); return this.executions.run(execution, operation); }
  toolDenial(agent: DshAgent, name: string, tools?: ToolRuntime, execution?: Readonly<ToolExecution>): string | undefined { return this.preToolDenial(agent, name, tools, execution); }
  preToolDenial(agent: DshAgent, name: string, tools?: ToolRuntime, execution?: Readonly<ToolExecution>): string | undefined {
    const identity = this.identity(agent), settings = this.getSettings(agent);
    const native = agent.ctx as Context, realm = tools ?? native.get("agentPresets")?.serviceFor(agent as Agent, "tools") ?? native.get("tools");
    const definition = execution?.agent === agent ? execution.definition : realm && this.visibleDefinition(agent, realm, name);
    const owned = definition !== undefined && this.controlledDefinitions.has(definition);
    const target = owned ? roleFromToolName(name) : undefined, merged = owned && ["dsmm_role", "dsmm_category"].includes(name);
    if (tools && (this.readOnly(identity) || target || merged)) {
      const admitted = this.toolIdentities.get(agent);
      if (!admitted || admitted.realm !== (Reflect.get(tools, symbols.original) ?? tools) || admitted.definitions.get(name) !== definition) return "Tool definition was not admitted in this Agent realm";
    }
    const nativeOutput = name === "structured_output" && definition !== undefined && this.toolIdentities.get(agent)?.definitions.get(name) === definition;
    if (identity.toolFilter?.allow !== undefined && !identity.toolFilter.allow.includes(name) && !nativeOutput || identity.toolFilter?.deny?.includes(name)) return "Tool exceeds inherited filter";
    const lifetimeOwner = identity.owner ?? identity.parent;
    if (identity.toolFilter && lifetimeOwner && name !== "structured_output") {
      const parent = lifetimeOwner as Agent, parentTools = parent.ctx.get("agentPresets")?.serviceFor(parent, "tools") ?? parent.ctx.get("tools");
      const current = parentTools && this.visibleDefinition(parent, parentTools, name);
      if (!parentTools || !current) return "Admission owner no longer exposes this capability";
      const ptc = ptcCeilings.get(identity.toolFilter);
      if (ptc) {
        const captured = ptc.definitions.get(name);
        const root = ptcRoot(ptc.entry);
        if (!root || parentTools.get("run_code", parent) !== ptc.entry || captured?.definition !== current) return "Parent PTC binding changed";
        if (captured.execute !== current.execute) {
          const controller = native.get("dsmmPermissionController");
          if (!controller || !stockWrappers.get(current.execute)?.(controller, current, captured.execute)) return "Parent PTC binding changed";
        }
        // Host projections may differ by Agent; dispatchers have exact Agent-local registrations.
        const sameRoot = name === "run_code" && definition && ptcRoot(definition) === root;
        const localRole = (target || merged) && this.controlledDefinitions.has(current) && this.toolIdentities.get(agent)?.definitions.get(name) === definition;
        if (definition !== current && !sameRoot && !localRole) return "Execution does not match inherited PTC binding";
        if (execution?.agent === agent && !ptcExecutionChecks.has(execution)) {
          // A managed approval may outlive the last native dispatch guard.
          ptcExecutionChecks.set(execution, () => {
            const live = parent.ctx.get("agentPresets")?.serviceFor(parent, "tools") ?? parent.ctx.get("tools");
            return live?.get("run_code", parent) === ptc.entry && ptcRoot(ptc.entry) === root
              && this.visibleDefinition(parent, live, name) === current
              && realm !== undefined && this.visibleDefinition(agent, realm, name) === definition;
          });
        }
      }
      const denied = this.preToolDenial(lifetimeOwner, name, undefined, execution);
      if (denied) return denied;
    }
    if (target) return this.targets(agent).includes(target) ? undefined : "Role delegation is not permitted";
    if (merged) {
      const kind = name === "dsmm_role" ? "role" : "category", args = execution?.arguments as Record<string, unknown> | undefined;
      if (!this.targets(agent).some(id => DSMM_ROLES.find(row => row.id === id)?.kind === kind)) return "Delegation entry is not admitted";
      const requested = args?.[kind]; return isDsmmRoleId(requested) && !this.targets(agent).includes(requested) ? "Requested role is not admitted" : undefined;
    }
    if (this.readOnly(identity) && !readonlyRoleTool(name, settings)) return "Read-only role does not permit this tool";
    let allowOrchestratorNativeSubagent = false;
    if (identity.role === "dsmm-orchestrator"
      && settings.subagents.nativeModelRouting.enabled
      && settings.subagents.nativeModelRouting.orchestratorEnabled
      && name === "subagent"
      && definition !== undefined
      && isNativeModelSelectableDelegationTool(definition)
      && !definition.description.includes("This backend does not accept follow-up messages.")
      && readSessionAllowedSubagentModels(native, agent.session) !== undefined) {
      const subagents = native.get("subagents");
      allowOrchestratorNativeSubagent = subagents?.getProvider("spawn")?.continuable === true;
    }
    if (identity.role && ["subagent", "spawn", "fork"].includes(name) && !allowOrchestratorNativeSubagent) return "Use admitted DSMM role tools";
    return undefined;
  }
}
