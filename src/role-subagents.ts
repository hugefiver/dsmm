import { symbols } from "@deepseek-ai/cordis";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { defineTool, ToolRegistryUnavailableError } from "@deepseek-ai/dsh-tools";
import { AgentToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";
import type { ToolRuntime, ToolDefinition, ToolExecutionResult } from "@deepseek-ai/dsh-tools";
import { SubagentError } from "@deepseek-ai/dsh-subagent";
import { HarnessError, type ContentBlock } from "@deepseek-ai/dsh-llm";
import type { SubagentProvider, SubagentStartRequest } from "@deepseek-ai/dsh-subagent";
import type { DshAgent, DshContext } from "./dsh-types.js";
import { DSMM_ROLES } from "./roles.js";
import type { DsmmRoleId } from "./roles.js";
import { isDsmmRoleId } from "./roles.js";
import { DsmmRolePolicy, roleToolName } from "./role-policy.js";
import { roleProviderName } from "./role-providers.js";
import { capturedRoleInvocation, invocationAgentOptions, invocationView, resolveRoleInvocation } from "./role-invocation.js";
import { childOwnedSessionEvents } from "./session-scope.js";
import { agentScopeService, nativeAgentContext, scopeParentOf } from "./native-scope.js";
import type { DsmmSettings, DsmmSettingsGetter, DsmmInvocationOptions, DsmmModelRoute } from "./settings.js";
import type { DeepworkModeController } from "./state.js";
import { roleRouteRuntimeState } from "./role-routing.js";
import type { DsmmInvocationView } from "./profile-types.js";
import type { ResolvedRoleInvocation } from "./role-invocation.js";
import { modelRouteFromCall } from "./role-llm.js";
import type { NativeAdmission } from "./native-admission.js";
import { buildDsmmDelegationGuidance, buildDsmmTeamGuidance } from "./prompts.js";
import { startNativeActivation, supportsNativeNames } from "./native-subagents.js";
import { roleResultCard } from "./role-result-card.js";

// Team tools stay in their native Agent registry so membership changes take effect.
const hostControls = ["send_message", "interrupt_agent", "list_agents", "wait_agent", "exit_plan_mode", "ask_user_question", "todo_write", "job_output", "job_list", "job_kill"];
const admittedRealms = new WeakMap<Context, () => void>();
const callableDefinitions = new WeakMap<ToolDefinition, { entry: DsmmCallableEntry; providers: ReadonlyMap<DsmmRoleId, SubagentProvider> }>();

/** Keep native controls on the frozen startup substrate, not desired-save reconciliation. */
export async function registerNativeSubagentControls(ctx: Context): Promise<void> {
  const tools = ctx.get("tools");
  if (tools === undefined || ctx.get("subagents") === undefined) return;
  if (tools.get("send_message") !== undefined && tools.get("interrupt_agent") !== undefined) return;
  const anchor = (ctx.get("profileContext") as { installAnchor?: string } | undefined)?.installAnchor;
  if (anchor === undefined) return;
  try {
    const plugin = await import(pathToFileURL(createRequire(anchor).resolve("@deepseek-ai/dsh-tool-subagent-control")).href);
    await ctx.plugin(plugin).await();
  } catch { ctx.logger.warn("DSMM native subagent controls unavailable; continuable control requires the installed host substrate"); }
}

/** Project the captured invocation without reapplying deployment defaults. */
export function roleInvocationView(invocation: ResolvedRoleInvocation, label: string, mode: DsmmInvocationView["mode"], getSettings: DsmmSettingsGetter,
  child?: DshAgent, ids: Pick<DsmmInvocationView, "runId" | "childId" | "jobId"> = {}) {
  return roleInvocationObservation(invocation, label, mode, getSettings, child, ids).view;
}

/** Distinguish the captured route from an observed native request. */
export function roleInvocationObservation(invocation: ResolvedRoleInvocation, label: string, mode: DsmmInvocationView["mode"], getSettings: DsmmSettingsGetter,
  child?: DshAgent, ids: Pick<DsmmInvocationView, "runId" | "childId" | "jobId"> = {}): { view: DsmmInvocationView; routeKind: "initial" | "actual" } {
  const view = invocationView(invocation, label, mode, ids);
  if (child === undefined) return { view, routeKind: "initial" };
  const actual = latestOwnRoleRoute(child);
  if (actual.status === "known") return { view: { ...view, route: actual.route }, routeKind: "actual" };
  const route = roleRouteRuntimeState(child, getSettings(child), invocation.target, getSettings.admission?.(child)).route;
  return { view: route === undefined ? view : { ...view, route: { ...route } }, routeKind: "initial" };
}

export type DsmmInitialRoleRoute =
  | { readonly status: "known"; readonly source: "invocation-capture"; readonly route: Readonly<DsmmModelRoute> }
  | { readonly status: "unknown"; readonly reason: "missing-invocation-capture" };
export type DsmmLiveRoleRoute =
  | { readonly status: "known"; readonly source: "own-native-request-header"; readonly route: Readonly<DsmmModelRoute> }
  | { readonly status: "unknown"; readonly reason: "no-own-request-header" | "invalid-own-request-header" };
export interface DsmmRoleRouteComparison {
  readonly childId: string;
  readonly initialRoute: DsmmInitialRoleRoute;
  readonly liveRoute: DsmmLiveRoleRoute;
}

function latestOwnRoleRoute(child: DshAgent): DsmmLiveRoleRoute {
  const own = childOwnedSessionEvents(child.session);
  for (let index = own.length - 1; index >= 0; index--) {
    const event = own[index];
    if (event.type !== "request/header") continue;
    const config = (event.data as { header?: { config?: Partial<DsmmModelRoute> } } | undefined)?.header?.config;
    if (typeof config?.provider !== "string" || typeof config.model !== "string"
      || config.reasoningEffort !== undefined && typeof config.reasoningEffort !== "string") {
      return { status: "unknown", reason: "invalid-own-request-header" };
    }
    try { return { status: "known", source: "own-native-request-header", route: Object.freeze(modelRouteFromCall({ ...config, provider: config.provider, model: config.model })) }; }
    catch { return { status: "unknown", reason: "invalid-own-request-header" }; }
  }
  return { status: "unknown", reason: "no-own-request-header" };
}

/** Both observations belong to this exact native Agent; no parent/settings/route-lock fallback. */
export function roleRouteComparison(child: Agent): DsmmRoleRouteComparison {
  const agent = child as unknown as DshAgent;
  const invocation = capturedRoleInvocation(agent);
  return { childId: child.id, initialRoute: invocation === undefined ? { status: "unknown", reason: "missing-invocation-capture" }
    : { status: "known", source: "invocation-capture", route: Object.freeze({ ...invocation.initialRoute }) }, liveRoute: latestOwnRoleRoute(agent) };
}

export interface DsmmCallableEntry { name: string; kind: "role" | "category"; targets: readonly DsmmRoleId[]; targetParameter?: "role" | "category" }

function presentationFields(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function roleTitle(role: typeof DSMM_ROLES[number]): string {
  return `${role.kind === "category" ? "Category" : "Role"}: ${role.name} (${role.id})`;
}

/** Presenters accept streaming/replayed input independently of strict execution validation. */
function installRolePresenters(definition: ToolDefinition, entry: DsmmCallableEntry): void {
  const presentCall: NonNullable<ToolDefinition["presentCall"]> = args => {
    const fields = presentationFields(args);
    const target = entry.targetParameter === undefined ? entry.targets[0] : fields?.[entry.targetParameter];
    const role = isDsmmRoleId(target) && entry.targets.includes(target) ? DSMM_ROLES.find(row => row.id === target && row.kind === entry.kind) : undefined;
    return { card: "generic", title: role === undefined ? `Requested ${entry.kind}` : `Requested ${roleTitle(role)}`,
      ...(typeof fields?.description === "string" ? { rawInput: fields.description } : {}) };
  };
  // defineTool soft-validates complete args before its own presenter wrappers;
  // the native definition's presenters also serve partial streams and old logs.
  definition.presentCall = presentCall;
  definition.presentResult = (args, result) => {
    const meta = result.isError ? undefined : presentationFields(result.meta);
    const role = meta === undefined ? undefined : DSMM_ROLES.find(row => row.id === meta.role && row.kind === entry.kind);
    if (role !== undefined && typeof meta?.label === "string" && ["normal", "low", "high", "max"].includes(meta.level as string)
      && (meta.mode === "one-shot" || meta.mode === "continuable") && ["inherited", "primary", "level", "invocation-route"].includes(meta.routeSource as string)) {
      return { card: "generic", title: `${roleTitle(role)} · ${meta.level}` };
    }
    return { card: "generic", title: presentCall(args)!.title };
  };
}
/** Shared by runtime registration and the prompt assembler; empty groups have no callable entry. */
export function callableRoleInventory(settings: DsmmSettings, targets: readonly DsmmRoleId[]): readonly DsmmCallableEntry[] {
  const admitted = targets.filter(id => id !== "dsmm-orchestrator" && settings.roles[id]);
  const roleTargets = admitted.filter(id => DSMM_ROLES.find(row => row.id === id)?.kind === "role");
  const categories = admitted.filter(id => DSMM_ROLES.find(row => row.id === id)?.kind === "category");
  return [
    ...settings.subagents.toolTopology === "per-role" ? roleTargets.map(id => ({ name: roleToolName(id), kind: "role" as const, targets: [id] }))
      : roleTargets.length === 0 ? [] : [{ name: "dsmm_role", kind: "role" as const, targets: roleTargets, targetParameter: "role" as const }],
    ...categories.length === 0 ? [] : [{ name: "dsmm_category", kind: "category" as const, targets: categories, targetParameter: "category" as const }]
  ];
}

function roleToolSource(tool: ToolDefinition): ToolDefinition {
  while (tool.origin && tool.origin.execute === tool.execute) tool = tool.origin;
  return tool;
}

/** Exact currently exposed definitions for runtime guidance and capability views. */
export function admittedCallableRoleInventory(agent: DshAgent, settings: DsmmSettings, policy: DsmmRolePolicy, tools: ToolRuntime): readonly DsmmCallableEntry[] {
  const allowed = new Set(policy.targets(agent)), providers = nativeAgentContext(agent).get("subagents");
  return policy.visibleDefinitions(agent, tools).flatMap(definition => {
    const registered = callableDefinitions.get(roleToolSource(definition));
    if (registered === undefined || policy.toolDenial(agent, definition.name, tools) !== undefined) return [];
    const targets = registered.entry.targets.filter(target => allowed.has(target) && settings.roles[target]
      && providers?.getProvider(roleProviderName(target)) === registered.providers.get(target)
      && providers?.getProvider(roleProviderName(target))?.capabilities.depthLimit === true);
    return targets.length === 0 ? [] : [{ ...registered.entry, targets }];
  });
}

function registerRoleTool(agent: DshAgent, ctx: Context, tools: ToolRuntime, registry: AgentToolRegistry, entry: DsmmCallableEntry, getSettings: DsmmSettingsGetter, policy: DsmmRolePolicy, admission: NativeAdmission, admittedProviders: ReadonlyMap<DsmmRoleId, SubagentProvider>): () => void {
  const settings = getSettings(agent);
  const subagents = ctx.get("subagents");
  if (subagents === undefined) throw new Error("DSMM role tools require native subagents");
  const named = supportsNativeNames(subagents);
  const forcedBackground = settings.subagents.forceBackground;
  const background = settings.subagents.enableRunInBackground || forcedBackground;
  const incomplete = new Map<import("@deepseek-ai/dsh-tools").ToolExecutionToken, { output: readonly ContentBlock[]; stopReason: string; diagnostic?: string }>();
  const definition = defineTool({
    name: entry.name, description: `Delegate a bounded ${entry.kind} task through native activation.${forcedBackground ? " Deployment forces background parent delivery even when run_in_background is omitted or false. Returns an accepted child/message receipt; native completion notifies the parent." : ` Waits for the useful result by default.${background ? " Set run_in_background to receive an accepted child/message receipt; native completion notifies the parent." : " Background execution is disabled."}`}`,
    isConcurrencySafe: () => true,
    parameters: { description: { type: "string", required: true }, prompt: { type: "string", required: true },
      ...(named ? { name: { type: "string" as const, description: "Optional sibling name, e.g. review-api. Use 1–32 lowercase letters, digits or hyphens starting with a letter (except lead). Defaults to role-number." } } : {}),
      ...(entry.targetParameter === undefined ? {} : { [entry.targetParameter]: { type: "string" as const, enum: entry.targets, required: true as const } }),
      level: { type: "string", enum: ["normal", "low", "high", "max"] },
      ...(settings.subagents.allowRouteOverride ? { route: { oneOf: [
        { type: "object" as const, additionalProperties: false, properties: { reasoningEffort: { type: "string" as const, required: true as const } } },
        { type: "object" as const, additionalProperties: true, properties: { provider: { type: "string" as const, required: true as const }, model: { type: "string" as const, required: true as const }, reasoningEffort: { type: "string" as const } } }
      ] as const } } : {}),
      ...(background ? { run_in_background: { type: "boolean" as const } } : {}) },
    output: { schema: { type: "json" }, render(_args, value) {
      const result = value as unknown as { kind: string; name?: string; subagentId?: string; output?: ContentBlock[] };
      return result.kind === "foreground" ? result.output ?? []
        : [{ type: "text", text: `accepted subagent ${result.name ?? result.subagentId}` }];
    }, presentationMeta(_args, value) {
      const invocation = typeof value === "object" && value !== null && !Array.isArray(value) ? value.invocation ?? null : null;
      if (typeof invocation !== "object" || invocation === null || Array.isArray(invocation)) return invocation;
      const card = roleResultCard(invocation as unknown as DsmmInvocationView, settings.locale);
      return card ? { ...invocation, "dsh-go/view": card } : invocation;
    } },
    finalizeContent(exec, result) {
      const partial = incomplete.get(exec.token); incomplete.delete(exec.token);
      if (!partial || !result.isError || !["DSMM_INCOMPLETE", "ABORTED"].includes(result.error.info?.code ?? "")) return;
      return [...result.content, { type: "text", text: `Child outcome: ${partial.stopReason}. The following assistant output is partial, not a completed result.` }, ...partial.output,
        ...partial.diagnostic === undefined ? [] : [{ type: "text" as const, text: `Provider diagnostic: ${partial.diagnostic}` }]];
    },
    async execute(args, exec): Promise<Extract<ToolExecutionResult, { isError: false }>["value"]> {
      const fields = ["description", "prompt", "level", ...named ? ["name"] : [], ...entry.targetParameter === undefined ? [] : [entry.targetParameter],
        ...settings.subagents.allowRouteOverride ? ["route"] : [], ...background ? ["run_in_background"] : []];
      if (Object.keys(exec.arguments as Record<string, unknown>).some((key) => !fields.includes(key))) throw new SubagentError("DSMM delegation parameter is unsupported by this admitted tool", "UNSUPPORTED_CAPABILITY");
      const parent = exec.agent;
      if (parent === undefined) throw new SubagentError("DSMM delegation requires a calling Agent", "UNAUTHORIZED");
       if (parent !== (agent as unknown as Agent) || !exec.definition || roleToolSource(exec.definition) !== definition || registry.get(entry.name, parent) !== definition || policy.toolDenial(agent, entry.name, tools, exec) !== undefined) throw new SubagentError("DSMM tool is not the exact admitted caller definition", "UNAUTHORIZED");
      const target = entry.targetParameter === undefined ? entry.targets[0] : (exec.arguments as Record<string, unknown>)[entry.targetParameter];
      if (!isDsmmRoleId(target) || !entry.targets.includes(target) || DSMM_ROLES.find(row => row.id === target)!.kind !== entry.kind) throw new SubagentError("DSMM target is unknown, cross-kind or not admitted", "UNAUTHORIZED");
      const role = DSMM_ROLES.find(row => row.id === target)!;
      const label = `${role.id.slice("dsmm-".length).split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ")}: ${args.description}`;
      const admitted = policy.assertDelegation(parent as unknown as DshAgent, role.id);
      const current = getSettings(parent as unknown as DshAgent);
       const provider = subagents.getProvider(roleProviderName(role.id));
       if (provider === undefined || provider !== admittedProviders.get(role.id)) throw new SubagentError("DSMM exact admitted role provider is unavailable", "NO_PROVIDER");
       const source = subagents.getProvider("spawn");
       if (!source?.continuable || source.inheritsParentContext !== false || !provider.capabilities.depthLimit) throw new SubagentError("Role delegation requires a local, fresh-context provider with depth support", "UNSUPPORTED_CAPABILITY");
       return admission.duringCall(parent, exec.signal, async (signal): Promise<Extract<ToolExecutionResult, { isError: false }>["value"]> => {
       const invocation = await resolveRoleInvocation(parent, role.id, current, signal, { ...(args.level === undefined ? {} : { level: args.level }), ...(args.route === undefined ? {} : { route: args.route }) } as DsmmInvocationOptions);
       const capturedProvider = provider;
       const parentComposition = (parent.ctx as DshContext).get?.<{ composedPreset(ctx: unknown): string | undefined }>("agentPresets")?.composedPreset(parent.ctx);
        const request: Omit<SubagentStartRequest, "signal"> = { parent, ...(parentComposition === undefined ? {} : { agentPreset: parentComposition }), prompt: [{ type: "text", text: args.prompt }],
        agentOptions: invocationAgentOptions(invocation, undefined, parent.ctx.get("dsmmLlmRoutes") !== undefined), maxDepth: policy.maximumDepth(parent as DshAgent, subagents.resolveMaxDepth(current.subagents.maxDepth)) };
      const assertCurrent = (): void => {
        if (policy.assertDelegation(parent as unknown as DshAgent, role.id).epoch !== admitted.epoch) throw new SubagentError("DSMM parent admission changed before delegation", "UNAUTHORIZED");
        if (subagents.getProvider(roleProviderName(role.id)) !== capturedProvider || !capturedProvider.capabilities.depthLimit || subagents.getProvider("spawn") !== source) throw new SubagentError("DSMM exact provider changed before delegation", "NO_PROVIDER");
      };
       signal.throwIfAborted();
       const requestedBackground = forcedBackground || settings.subagents.enableRunInBackground && args.run_in_background === true;
       assertCurrent();
        const pending = await admission.reserve(exec, invocation, provider, args.description, requestedBackground ? "parent" : "caller", request.maxDepth);
       let activation: Awaited<ReturnType<typeof startNativeActivation>> | undefined;
       let cancellation: Promise<void> | undefined;
       const cancel = () => { if (activation) { cancellation ??= activation.dispose(); void cancellation.catch(() => {}); } };
       try {
         activation = await startNativeActivation(subagents, { childId: pending.childId, provider: provider.name, label, ...request, signal: pending.signal, delivery: requestedBackground ? "parent" : "caller" }, named ? { role: role.sourceId, name: args.name } : undefined);
         admission.track(activation);
         pending.signal.addEventListener("abort", cancel, { once: true });
         if (pending.signal.aborted) { cancel(); await cancellation; pending.signal.throwIfAborted(); }

         try {
            const child = ctx.get("agents")!.get(activation.childId);
            if (child === undefined) throw new SubagentError("Native role activation has no live child", "UNAUTHORIZED");
            await admission.ensure(child);
          } catch (error) {
            cancel();
            await cancellation;
            throw error;
          }
          pending.signal.throwIfAborted();
          const address: Record<string, string> = activation.name === undefined ? {} : { name: activation.name };
          if (requestedBackground) {
            await pending.waitForRoute();
            return { kind: "continuable", subagentId: activation.childId, ...address, messageId: activation.messageId ?? null, invocation: { ...pending.view() } };
          }
         const result = await activation.result;
         if (result.stopReason !== "completed") incomplete.set(exec.token, result);
         if (cancellation) await cancellation;
         pending.signal.throwIfAborted();
         if (result.stopReason !== "completed") throw new HarnessError(`Role activation ended: ${result.stopReason}`, "DSMM_INCOMPLETE");
         return { kind: "foreground", ...address, output: result.output as unknown as Extract<ToolExecutionResult, { isError: false }>["value"],
           ...("structured" in result && result.structured !== undefined ? { structured: result.structured as Extract<ToolExecutionResult, { isError: false }>["value"] } : {}), invocation: { ...pending.view() } };
       } finally {
         pending.signal.removeEventListener("abort", cancel);
         await pending.release();
       }
       });
    }
  });
  installRolePresenters(definition, entry);
  callableDefinitions.set(definition, { entry: Object.freeze({ ...entry, targets: Object.freeze([...entry.targets]) }), providers: admittedProviders });
  const dispose = registry.register(definition);
  return () => { callableDefinitions.delete(definition); dispose(); };
}

/** Published name retained; all native/headless Agents consume one admitted policy. */
export function registerHeadlessRoleTools(ctx: Context, controller: DeepworkModeController, getSettings: DsmmSettingsGetter, policy: DsmmRolePolicy, admission: NativeAdmission, agent: DshAgent): void {
  const refresh = admittedRealms.get(ctx);
  if (refresh) { refresh(); return; }
  if (!getSettings(agent).modules.deepwork.enabled) return;
  policy.admit(agent);
  type State = { tools?: ToolRuntime; parentScope?: object; stopLsp?: () => void; owned: Array<() => void>; restriction?: () => void; guard?: () => void; signature?: string; providers: Array<object | undefined>; hostDefinitions: Array<ToolDefinition | undefined>; promptRealm?: object; guidance?: () => void };
  const state: State = { owned: [], hostDefinitions: [], providers: [] };
  const reconcile = (): void => {
    const tools = agentScopeService(ctx, "tools");
    if (tools === undefined) throw new Error("DSMM role tools require native guard/restrict services");
    const settings = getSettings(agent), identity = policy.identity(agent), targets = policy.targets(agent);
    const prompt = agentScopeService(ctx, "systemPrompt")!;
    const promptRealm: object = Reflect.get(prompt, symbols.original) ?? prompt;
    if (state.promptRealm !== promptRealm) {
      state.guidance?.();
      state.guidance = prompt.section({ name: "dsmm:delegation", order: 49, text(context) {
        if (context.scope !== agent) return "";
        const identity = policy.identity(agent), tools = state.tools, settings = getSettings(agent);
        const teams = (ctx as DshContext).get?.<{ isEnabled(caller: Agent): boolean }>("agentTeams");
        const visible = tools ? policy.visibleDefinitions(agent, tools) : [];
        const teamGuidance = teams?.isEnabled(agent as Agent) ? buildDsmmTeamGuidance(visible.map(tool => tool.name)) : "";
        if (identity.role === undefined) return teamGuidance;
        const captured = capturedRoleInvocation(agent);
        const runtime = ctx.get("subagents");
        const endpoint = ctx.get("typert")?.local.get("subagents/prompt");
        const browserPrompt = typeof ctx.get("typertGateway")?.invoke === "function" && endpoint?.service === "subagents"
          && (endpoint.implementation ?? endpoint.method) === "prompt" && typeof runtime?.prompt === "function";
        const delegationGuidance = buildDsmmDelegationGuidance(settings, { scope: identity.child ? "child" : "root", tools: visible,
          deepworkActive: controller.active(agent, settings.defaultActive),
          delegation: tools === undefined ? [] : admittedCallableRoleInventory(agent, settings, policy, tools),
          // Pin prompt-facing invocation metadata to the captured initial observation so later turns do not flip routeKind or effort and invalidate prompt cache.
          ...(captured === undefined ? {} : { invocation: { view: invocationView(captured, DSMM_ROLES.find(role => role.id === captured.target)!.name, "continuable", { childId: agent.id }), routeKind: "initial" } }),
          runtimeAdmission: getSettings.subagentRuntime?.(), capabilities: { continuable: true, nativeChildDelivery: true,
            nativeTree: typeof runtime?.rootOf === "function",
            ...(browserPrompt ? { nativeBrowserPrompt: { surface: "subagents.prompt" } } : {}) } });
        return [delegationGuidance, teamGuidance].filter(Boolean).join("\n\n");
      } });
      state.promptRealm = promptRealm;
    }
    const subagents = ctx.get("subagents");
    const host = ctx.get("tools");
    // An Agent-local copy would bypass inherited restrictions and survive native withdrawal.
    const definitions = hostControls.map(name => tools.get(name, agent));
    const available = admission.callableProviders(subagents, targets);
    const providers = targets.map(role => {
      const provider = available.get(role);
      return provider === undefined ? undefined : Reflect.get(provider, symbols.original) ?? provider;
    });
    const sameProviders = providers.length === state.providers.length && providers.every((provider, index) => provider === state.providers[index]);
    const signature = JSON.stringify([identity.role, targets, settings.locale, settings.subagents, targets.map((role) => [settings.roleRouting[role], available.get(role)?.capabilities])]);
    const sameRealm = state.tools !== undefined && (Reflect.get(state.tools, symbols.original) ?? state.tools) === (Reflect.get(tools, symbols.original) ?? tools);
    const parentScope = scopeParentOf(agent);
    const sameParent = state.parentScope === parentScope;
    if (sameRealm && sameParent && sameProviders && signature === state.signature && definitions.length === state.hostDefinitions.length && definitions.every((definition, i) => definition === state.hostDefinitions[i])) return;
    state.signature = undefined;
    state.stopLsp?.();
    for (const dispose of state.owned.splice(0)) dispose();
    state.restriction?.(); state.guard?.();
    state.tools = tools;
    state.guard = tools.guard((execution) => execution.agent === agent ? policy.toolDenial(agent, execution.name, tools, execution) : undefined);
    const candidates = new Set(policy.visibleDefinitions(agent, tools).map(tool => tool.name));
    // Global providers can reveal inherited tools later, but isolated presets may have only a scoped root.
    try {
      for (const tool of tools.getAll()) candidates.add(tool.name);
    } catch (error) {
      if (!(error instanceof ToolRegistryUnavailableError)) throw error;
    }
    const forbidden = [...candidates].filter(name => name !== "run_code" && policy.toolDenial(agent, name) !== undefined);
    if (forbidden.length > 0) state.restriction = tools.restrict({ deny: forbidden });
    else state.restriction = undefined;
    const inventory = callableRoleInventory(settings, [...available.keys()]);
    if (inventory.length) {
      const registry = new AgentToolRegistry();
      for (const entry of inventory) state.owned.push(registerRoleTool(agent, ctx, tools, registry, entry, getSettings, policy, admission, available));
      registry.set(agent as Agent, inventory.map(entry => entry.name));
      state.owned.push(tools.include(registry), policy.trackBindings(agent, registry));
    }
    policy.captureTools(agent, tools, [...inventory.map(entry => entry.name), ...hostControls], !sameRealm || !sameParent);
    const hostRealm = host && (Reflect.get(host, symbols.original) ?? host) === (Reflect.get(tools, symbols.original) ?? tools);
    const lspNames = new Set<string>();
    let removeLspRegistry: (() => void) | undefined;
    let stopBindings: (() => void) | undefined;
    state.stopLsp = ctx.get("dsmmProjectLsp")?.((definition, registry) => {
      const { name } = definition;
      if (!getSettings(agent).modules.deepwork.enabled || policy.toolDenial(agent, name) !== undefined) return;
      if (lspNames.size === 0) {
        if (!hostRealm) removeLspRegistry = tools.include(registry);
        stopBindings = policy.trackBindings(agent, registry);
      }
      lspNames.add(name);
      registry.set(agent as Agent, [...lspNames]);
      policy.captureTools(agent, tools, [name]);
      return () => {
        lspNames.delete(name);
        registry.set(agent as Agent, [...lspNames]);
        if (lspNames.size === 0) { stopBindings?.(); removeLspRegistry?.(); }
      };
    });
    state.signature = signature;
    state.providers = providers;
    state.hostDefinitions = definitions;
    state.parentScope = parentScope;
  };
  // Native assembly collects sections before its waterfall. Update the Agent layer before collection.
  const stopIdentity = controller.watch(changed => { if (changed === agent) reconcile(); });
  const retire = ctx.effect(() => () => {
    stopIdentity(); state.stopLsp?.();
    state.restriction?.(); state.guard?.(); state.guidance?.();
    for (const dispose of state.owned) dispose();
    admittedRealms.delete(ctx);
  });
  try { reconcile(); admittedRealms.set(ctx, reconcile); }
  catch (error) { retire(); throw error; }
}
