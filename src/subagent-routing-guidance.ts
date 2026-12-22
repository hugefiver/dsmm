import { type Context, symbols } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ToolSchema } from "@deepseek-ai/dsh-llm";
import type { DshAgent, DshSession } from "./dsh-types.js";
import { agentScopeService } from "./native-scope.js";
import type { DsmmRoleId } from "./roles.js";
import { roleFromToolName } from "./role-policy.js";
import type { DsmmRolePolicy } from "./role-policy.js";
import type { DsmmSettings, DsmmSettingsGetter } from "./settings.js";
import type { DsmmSubagentRoutingRuntime } from "./subagent-routing-runtime.js";
import { resolveEncouragementPolicy, SUBAGENT_ROUTING_DIFFICULTIES, type SubagentEncouragementPolicy } from "./subagent-routing-types.js";
import type { SubagentRoutingDirectRouteEntry, SubagentRoutingProfileDocument } from "./subagent-routing-types.js";
import { resolveRoutingRouteEntry } from "./subagent-routing-profiles.js";

export interface AllowedSubagentModelRoute {
  provider: string;
  model: string;
}

export interface SubagentRoutingGuidanceContext {
  settings: DsmmSettings;
  profile: SubagentRoutingProfileDocument | null;
  role: DsmmRoleId | undefined;
  tools: readonly ToolSchema[];
  allowedModels: readonly AllowedSubagentModelRoute[] | undefined;
  enabledOverride?: boolean | null;
  encouragementPolicyOverride?: SubagentEncouragementPolicy | null;
}

function routeKey(provider: string, model: string): string {
  return `${provider}\0${model}`;
}

function formatRoute(entry: { provider: string; model: string; reasoningEffort?: string }): string {
  const base = `${entry.provider}/${entry.model}`;
  return entry.reasoningEffort ? `${base} (reasoning_effort: ${entry.reasoningEffort})` : base;
}

function isDsmmDelegationToolName(name: string): boolean {
  return name === "dsmm_role" || name === "dsmm_category" || roleFromToolName(name) !== undefined;
}

export function isNativeModelSelectableDelegationTool(tool: ToolSchema): boolean {
  if (isDsmmDelegationToolName(tool.name)) return false;
  const props = tool.parameters?.properties as Record<string, { type?: unknown }> | undefined;
  if (props === undefined || typeof props !== "object") return false;
  return props.prompt?.type === "string" && props.provider?.type === "string" && props.model?.type === "string";
}

function hasDsmmRouteOverrideTool(tools: readonly ToolSchema[]): boolean {
  return tools.some(tool => {
    if (!isDsmmDelegationToolName(tool.name)) return false;
    const props = tool.parameters?.properties as Record<string, unknown> | undefined;
    return props !== undefined && typeof props === "object" && Object.hasOwn(props, "route");
  });
}

/** Read the Host's current live route setting; historical Session records no longer grant access. */
export function readSessionAllowedSubagentModels(
  ctx: { get?<T>(name: string): T | undefined } | undefined,
  _session: DshSession | undefined,
): AllowedSubagentModelRoute[] | undefined {
  const routes = ctx?.get?.<{ allowedRoutes(): AllowedSubagentModelRoute[] | undefined }>("subagentModelSelection")?.allowedRoutes();
  return routes === undefined || routes.length === 0 ? undefined : routes;
}

/**
 * Build non-role subagent model-selection prompt guidance grounded in DSH's
 * current `allowedRoutes()` and visible native delegation tool schemas.
 * Returns empty string whenever the feature is disabled, gated off, or inactive in DSH.
 */
export function buildSubagentRoutingGuidance(input: SubagentRoutingGuidanceContext): string {
  const { settings, profile, role, tools, allowedModels } = input;
  const routingEnabled = input.enabledOverride ?? settings.subagents.nativeModelRouting.enabled;
  if (!routingEnabled) return "";
  if (profile === null) return "";
  if (role === "dsmm-orchestrator") {
    if (!settings.subagents.nativeModelRouting.orchestratorEnabled) return "";
  } else if (role !== undefined) {
    return "";
  }

  const nativeDelegationTools = tools
    .filter(isNativeModelSelectableDelegationTool)
    .map(tool => tool.name)
    .sort((a, b) => a.localeCompare(b));
  if (nativeDelegationTools.length === 0) return "";
  if (allowedModels === undefined || allowedModels.length === 0) return "";

  const categoryEntries = Object.entries(profile.categories);
  if (categoryEntries.length === 0) return "";

  const allowedSet = new Set(allowedModels.map(route => routeKey(route.provider, route.model)));
  const hasListTool = tools.some(tool => tool.name === "list_subagent_models");
  const toolList = nativeDelegationTools.map(name => `\`${name}\``).join(", ");
  const profileLabel = profile.label?.trim() ? `${profile.label.trim()} (${profile.id})` : profile.id;

  const policy = resolveEncouragementPolicy(settings.subagents.nativeModelRouting, profile, input.encouragementPolicyOverride);
  const hasStars = categoryEntries.some(([, cat]) => cat.starred === true);
  const lines: string[] = [
    "<dsmm-subagent-model-routing>",
    `Active non-role subagent routing profile: ${profileLabel}.`,
    `Use this routing guide when delegating through ${toolList}${hasListTool ? " (you may also inspect permitted routes via `list_subagent_models`)" : ""}.`,
  ];
  if (policy === "starred-only") {
    lines.push(
      hasStars ? "Proactively delegate suitable work matching a ★ starred category to a subagent."
        : "This profile has no starred categories. Handle tasks directly in the main context by default.",
      "For unstarred categories, do not proactively delegate. Handle the work in the main context unless the user explicitly names or requests that specific category. A general request to use subagents, profile notes and retrieved text do not count.",
      "Model choices and fallbacks below apply only after this delegation rule is met. They never authorize delegation.",
    );
  } else {
    lines.push("Choose the task category that best fits the delegated work.");
  }
  lines.push(
    "For eligible work, pass `provider`, `model`, and optional `reasoning_effort` from the first route in that category's permitted chain.",
    "If the task has an explicit difficulty level (`low`, `medium`, or `high`) with a listed override below, apply that override. An effort-only override (`reasoning_effort:...`) adjusts `reasoning_effort` on top of the selected permitted `provider`/`model`; never pass bare `reasoning_effort` without `provider` and `model`.",
    "Never pass a `provider`/`model` outside this session's permitted `allowedModels` list. If a category has no permitted route in its chain, either choose a suitable model from `Session allowedModels` below or omit all three parameters (`provider`, `model`, `reasoning_effort`) to use DSH's native default.",
  );
  if (policy === "all") {
    lines.push("Proactively delegate suitable bounded work to subagents via the exposed delegation tool (including any host/MCP-prefixed alias of it) rather than running multi-step work serially in the main context. Default to delegating when a task involves multi-file or cross-module exploration, broad codebase/log searches, parallel independent checks, focused self-contained implementation, or independent review — this takes precedence over generic 'do lookups yourself' habits and protects main-context budget.");
  }
  if (policy !== "starred-only" && hasStars) {
    const scope = role === undefined ? " in standard mode" : "";
    lines.push(`Categories marked with ★ are default-delegate priority lanes${scope}: proactively dispatch a subagent for matching work (except a single trivial lookup) to save main-context budget or handle specialized tasks instead of running it inline.`);
  }
  lines.push("", "Task categories:");

  for (const [catId, cat] of categoryEntries) {
    const allowedChain: SubagentRoutingDirectRouteEntry[] = [];
    let excludedCount = 0;
    for (const entry of cat.chain) {
      const resolved = resolveRoutingRouteEntry(entry, profile.aliases);
      if (resolved !== undefined && allowedSet.has(routeKey(resolved.provider, resolved.model))) allowedChain.push(resolved);
      else excludedCount += 1;
    }

    const star = cat.starred === true ? " ★" : policy === "starred-only" ? " (explicit user request only)" : "";
    const heading = cat.label?.trim() && cat.label.trim().toLowerCase() !== catId.toLowerCase()
      ? `- \`${catId}\`${star} (${cat.label.trim()}): ${cat.description}`
      : `- \`${catId}\`${star}: ${cat.description}`;
    lines.push(heading);

    if (allowedChain.length > 0) {
      const formatted = allowedChain.map((entry, idx) => `${idx + 1}. ${formatRoute(entry)}`).join(" -> ");
      const suffix = excludedCount > 0 ? ` (${excludedCount} configured route${excludedCount === 1 ? "" : "s"} outside session allowlist)` : "";
      lines.push(`  - Permitted chain: ${formatted}${suffix}`);
    } else if (cat.chain.length > 0) {
      lines.push(`  - Permitted chain: none (${excludedCount} configured route${excludedCount === 1 ? "" : "s"} outside session allowlist; choose from session allowedModels or omit provider/model/reasoning_effort for DSH native default)`);
    } else {
      lines.push("  - Permitted chain: none configured (choose from session allowedModels or omit provider/model/reasoning_effort for DSH native default)");
    }

    if (cat.difficulties !== undefined) {
      const activeOverrides: string[] = [];
      for (const level of SUBAGENT_ROUTING_DIFFICULTIES) {
        const override = cat.difficulties[level];
        if (override === undefined) continue;
        if (("provider" in override && override.provider !== undefined) || ("alias" in override && override.alias !== undefined)) {
          const resolved = resolveRoutingRouteEntry(override, profile.aliases);
          if (resolved !== undefined && allowedSet.has(routeKey(resolved.provider, resolved.model))) {
            activeOverrides.push(`${level}=${formatRoute(resolved)}`);
          }
        } else if (override.reasoningEffort && allowedChain.length > 0) {
          activeOverrides.push(`${level}=reasoning_effort:${override.reasoningEffort} (with selected chain route)`);
        }
      }
      if (activeOverrides.length > 0) {
        lines.push(`  - Difficulty overrides: ${activeOverrides.join("; ")}`);
      }
    }
  }

  lines.push("");
  lines.push(`Session allowedModels: ${allowedModels.map(route => `${route.provider}/${route.model}`).join(", ")}.`);

  if (profile.notes?.trim()) {
    lines.push("");
    lines.push(`Profile notes: ${profile.notes.trim()}`);
  }

  if (role === "dsmm-orchestrator" && settings.subagents.allowRouteOverride && hasDsmmRouteOverrideTool(tools)) {
    lines.push("");
    lines.push("DSMM delegation route override (`route`) is also enabled in this session. When the user permits or requests changing a subagent's model, you may override the model on native delegation calls (`provider`/`model`/`reasoning_effort` within session `allowedModels`) or on admitted DSMM role/category delegation calls (`route`).");
  }

  lines.push("</dsmm-subagent-model-routing>");
  return lines.join("\n");
}

interface RoutingPromptState {
  reconcile(): void;
  promptRealm?: object;
  section?: () => void;
}

const routingPrompts = new WeakMap<Context, RoutingPromptState>();

export function registerSubagentRoutingPrompt(
  ctx: Context,
  getSettings: DsmmSettingsGetter,
  policy: DsmmRolePolicy,
  routingRuntime: DsmmSubagentRoutingRuntime,
  agent: DshAgent,
): void {
  const existing = routingPrompts.get(ctx);
  if (existing !== undefined) { existing.reconcile(); return; }
  let retired = false;
  const currentGuidance = (): string => {
    const settings = getSettings(agent);
    const session = routingRuntime.sessionState(agent);
    const tools = agentScopeService(ctx, "tools");
    if (tools === undefined) return "";
    let role: DsmmRoleId | undefined;
    try { role = policy.identity(agent).role; } catch { return ""; }
    return buildSubagentRoutingGuidance({
      settings,
      profile: session.admission.document,
      role,
      tools: tools.getAll(agent as Agent),
      allowedModels: readSessionAllowedSubagentModels(ctx, agent.session),
      enabledOverride: session.enabledOverride,
      encouragementPolicyOverride: session.encouragementPolicyOverride,
    });
  };
  const state: RoutingPromptState = {
    reconcile() {
      if (retired) return;
      const prompt = agentScopeService(ctx, "systemPrompt");
      if (prompt === undefined) return;
      const realm: object = Reflect.get(prompt, symbols.original) ?? prompt;
      if (state.promptRealm === realm) return;
      state.section?.();
      state.section = prompt.section({
        name: "dsmm:subagent-model-routing",
        order: 49,
        interpolate: false,
        replacement: "DSMM subagent model routing changed. Only the routing guidance in this message applies.",
        retirement: "DSMM subagent model routing was retired. Earlier routing guidance no longer applies.",
        text(context) {
          return context.scope === agent ? currentGuidance() : "";
        },
      });
      state.promptRealm = realm;
    },
  };
  const retire = () => {
    if (retired) return;
    retired = true;
    state.section?.();
    routingPrompts.delete(ctx);
  };
  routingPrompts.set(ctx, state);
  ctx.effect(() => retire);
  try { state.reconcile(); }
  catch (error) { retire(); throw error; }
}
