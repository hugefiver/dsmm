import { type Context, symbols } from "@deepseek-ai/cordis";
import type { DshAgent } from "./dsh-types.js";
import { buildDsmmLocaleGuidance } from "./locale-guidance.js";
import { agentScopeService } from "./native-scope.js";
import { buildDsmmChildReportingGuidance } from "./prompts.js";
import { registerRoleHarnessIdentity } from "./role-identity.js";
import { isDsmmRoleId } from "./roles.js";
import type { DsmmRoleId } from "./roles.js";
import type { DsmmSettingsGetter } from "./settings.js";
import type { DsmmRolePolicy } from "./role-policy.js";
import type { DeepworkModeController } from "./state.js";

interface AgentPromptState {
  reconcile(): void;
  promptRealm?: object;
  locale?: () => void;
  childReporting?: () => void;
  identity?: () => void;
  role?: DsmmRoleId;
  child?: boolean;
  stripRolePersona?: boolean;
  stopMode?: () => void;
}

const agentPrompts = new WeakMap<Context, AgentPromptState>();

export function registerAgentPromptScope(ctx: Context, controller: DeepworkModeController, getSettings: DsmmSettingsGetter,
  policy: DsmmRolePolicy, agent: DshAgent): void {
  const existing = agentPrompts.get(ctx);
  if (existing !== undefined) { existing.reconcile(); return; }
  let retired = false;
  const state: AgentPromptState = { reconcile() {
    if (retired) return;
    const prompt = agentScopeService(ctx, "systemPrompt")!;
    const realm: object = Reflect.get(prompt, symbols.original) ?? prompt;
    if (state.promptRealm !== realm) {
      state.identity?.(); state.locale?.(); state.childReporting?.();
      state.identity = undefined; state.role = undefined; state.child = undefined; state.stripRolePersona = undefined;
      state.locale = prompt.section({ name: "dsmm:locale", order: 49, text(context) {
        if (context.scope !== agent) return "";
        const settings = getSettings(agent);
        return settings.locale === undefined ? "" : buildDsmmLocaleGuidance(settings);
      } });
      state.childReporting = prompt.section({ name: "dsmm:child-reporting", order: getSettings(agent).promptOrder + 1, interpolate: false, text(context) {
        if (context.scope !== agent) return "";
        if (!policy.identity(agent).child) return "";
        const toolSet = (context as typeof context & { toolSet?: { view(scope: object): ReadonlyMap<string, unknown> } }).toolSet;
        const hasSendMessage = toolSet !== undefined
          ? toolSet.view(agent).has("send_message")
          : (agentScopeService(ctx, "tools")?.schemas(agent) ?? []).some(tool => tool.name === "send_message");
        return hasSendMessage ? buildDsmmChildReportingGuidance() : "";
      } });
      state.promptRealm = realm;
    }
    const identity = policy.identity(agent);
    const stripRolePersona = identity.child && identity.role === undefined && isDsmmRoleId(identity.preset);
    if (state.role === identity.role && state.child === identity.child && state.stripRolePersona === stripRolePersona) return;
    state.identity?.();
    state.identity = identity.role !== undefined
      ? registerRoleHarnessIdentity(prompt, identity.role, identity.child)
      : stripRolePersona
        ? (() => {
          const prefix = prompt.section({ name: "deployment:persona-prefix", order: prompt.getSectionOrder("DEPLOYMENT_PERSONA_PREFIX"), text: "" });
          try {
            const suffix = prompt.section({ name: "deployment:persona-suffix", order: prompt.getSectionOrder("DEPLOYMENT_PERSONA_SUFFIX"), text: "" });
            return () => { suffix(); prefix(); };
          } catch (error) { prefix(); throw error; }
        })()
        : undefined;
    state.role = identity.role; state.child = identity.child; state.stripRolePersona = stripRolePersona;
  } };
  const retire = () => {
    if (retired) return;
    retired = true;
    state.stopMode?.(); state.identity?.(); state.locale?.(); state.childReporting?.();
    agentPrompts.delete(ctx);
  };
  state.stopMode = controller.watch(changed => { if (changed === agent) state.reconcile(); });
  agentPrompts.set(ctx, state);
  ctx.effect(() => retire);
  try { state.reconcile(); }
  catch (error) { retire(); throw error; }
}
