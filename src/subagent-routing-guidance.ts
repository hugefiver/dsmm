import { type Context, symbols } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ToolSchema } from "@deepseek-ai/dsh-llm";
import type { DshAgent, DshSession } from "./dsh-types.js";
import { agentScopeService } from "./native-scope.js";
import type { DsmmRoleId } from "./roles.js";
import { roleFromToolName } from "./role-policy.js";
import type { DsmmRolePolicy } from "./role-policy.js";
import { sessionEvents } from "./session-scope.js";
import type { DsmmSettings, DsmmSettingsGetter } from "./settings.js";
import type { DsmmSubagentRoutingRuntime } from "./subagent-routing-runtime.js";
import { SUBAGENT_ROUTING_DIFFICULTIES } from "./subagent-routing-types.js";
import type { SubagentRoutingProfileDocument, SubagentRoutingRouteEntry } from "./subagent-routing-types.js";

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

function normalizeAllowedModels(raw: unknown): AllowedSubagentModelRoute[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const seen = new Set<string>();
  const result: AllowedSubagentModelRoute[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.provider !== "string" || typeof row.model !== "string") continue;
    const provider = row.provider.trim();
    const model = row.model.trim();
    if (!provider || !model) continue;
    const key = routeKey(provider, model);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ provider, model });
  }
  return result.length > 0 ? result : undefined;
}

/**
 * Read DSH's session-captured `subagent/model-selection-policy` (`allowedModels`)
 * without ever mutating host state or session logs.
 */
export function readSessionAllowedSubagentModels(
  ctx: { get?<T>(name: string): T | undefined } | undefined,
  session: DshSession | undefined,
): AllowedSubagentModelRoute[] | undefined {
  if (session === undefined) return undefined;
  const projections = ctx?.get?.<{ stateOf?(target: unknown, key: string): unknown }>("sessionProjections");
  if (projections?.stateOf !== undefined) {
    try {
      const projected = normalizeAllowedModels(projections.stateOf(session, "subagentModelSelectionPolicy"));
      if (projected !== undefined) return projected;
    } catch {
      // Projection may not be registered when tool-subagent is not loaded.
    }
  }
  for (const event of sessionEvents(session)) {
    if (event.type !== "subagent/model-selection-policy") continue;
    // DSH uses first-policy-wins folding: never skip an empty or malformed first record to accept a later list.
    const data = event.data as Record<string, unknown> | undefined;
    return normalizeAllowedModels(data?.allowedModels);
  }
  return undefined;
}

/**
 * Build non-role subagent model-selection prompt guidance grounded in the session's
 * captured DSH `allowedModels` and visible native delegation tool schemas.
 * Returns empty string whenever the feature is disabled, gated off, or inactive in DSH.
 */
export function buildSubagentRoutingGuidance(input: SubagentRoutingGuidanceContext): string {
  const { settings, profile, role, tools, allowedModels } = input;
  if (!settings.subagents.nativeModelRouting.enabled) return "";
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

  const lines: string[] = [
    "<dsmm-subagent-model-routing>",
    `Active non-role subagent routing profile: ${profileLabel}.`,
    `Use this routing guide when delegating through ${toolList}${hasListTool ? " (you may also inspect permitted routes via `list_subagent_models`)" : ""}.`,
    "Choose the task category that best fits the delegated work, then pass `provider`, `model`, and optional `reasoning_effort` from the first route in that category's permitted chain.",
    "If the task has an explicit difficulty level (`low`, `medium`, or `high`) with a listed override below, apply that override. An effort-only override (`reasoning_effort:...`) adjusts `reasoning_effort` on top of the selected permitted `provider`/`model`; never pass bare `reasoning_effort` without `provider` and `model`.",
    "Never pass a `provider`/`model` outside this session's permitted `allowedModels` list. If a category has no permitted route in its chain, either choose a suitable model from `Session allowedModels` below or omit all three parameters (`provider`, `model`, `reasoning_effort`) to use DSH's native default.",
    "",
    "Task categories:",
  ];

  for (const [catId, cat] of categoryEntries) {
    const allowedChain: SubagentRoutingRouteEntry[] = [];
    let excludedCount = 0;
    for (const entry of cat.chain) {
      if (allowedSet.has(routeKey(entry.provider, entry.model))) allowedChain.push(entry);
      else excludedCount += 1;
    }

    const heading = cat.label?.trim() && cat.label.trim().toLowerCase() !== catId.toLowerCase()
      ? `- \`${catId}\` (${cat.label.trim()}): ${cat.description}`
      : `- \`${catId}\`: ${cat.description}`;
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
        if ("provider" in override && override.provider !== undefined && override.model !== undefined) {
          if (allowedSet.has(routeKey(override.provider, override.model))) {
            activeOverrides.push(`${level}=${formatRoute(override)}`);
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
        text(context) {
          if (context.scope !== agent) return "";
          const settings = getSettings(agent);
          if (!settings.subagents.nativeModelRouting.enabled) return "";
          const captured = routingRuntime.admission(agent);
          if (captured.document === null) return "";
          const tools = agentScopeService(ctx, "tools");
          if (tools === undefined) return "";
          let role: DsmmRoleId | undefined;
          try { role = policy.identity(agent).role; } catch { return ""; }
          const allowedModels = readSessionAllowedSubagentModels(ctx, agent.session);
          return buildSubagentRoutingGuidance({
            settings,
            profile: captured.document,
            role,
            tools: tools.schemas(agent as Agent),
            allowedModels,
          });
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
