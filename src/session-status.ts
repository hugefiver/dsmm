import type { Agent } from "@deepseek-ai/dsh-agent";
import type { DSMM_STATUS_VIEWS } from "./commands.js";
import type { DshAgent, DshCommandInvocation, DshCommandResult, DshModelSelection } from "./dsh-types.js";
import { nativeIsOwnedBy, nativeRoots } from "./native-ownership.js";
import { agentScopeService, nativeAgentContext } from "./native-scope.js";
import { listNativeChildren } from "./native-subagents.js";
import type { DsmmProfileRuntime } from "./profile-runtime.js";
import { capturedRoleInvocation } from "./role-invocation.js";
import type { DsmmRolePolicy } from "./role-policy.js";
import { admittedCallableRoleInventory, roleRouteComparison } from "./role-subagents.js";
import { resolveRoleRuntimePolicy } from "./routing-policy.js";
import type { DsmmProfileAdmission } from "./settings.js";
import type { DeepworkModeController } from "./state.js";
import type { DsmmSubagentRoutingRuntime } from "./subagent-routing-runtime.js";
import { resolveEncouragementPolicy } from "./subagent-routing-types.js";

export interface SessionStatusServices {
  assert(agent: Agent): DsmmProfileAdmission;
  policy: DsmmRolePolicy;
  profiles: Pick<DsmmProfileRuntime, "describe">;
  subagentRouting: Pick<DsmmSubagentRoutingRuntime, "sessionState">;
}

function field(value: string): string {
  return value.slice(0, 96).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
}

function model(route: Partial<DshModelSelection> | undefined): string {
  if (!route?.provider || !route.model) return "—";
  return `${field(route.provider)}/${field(route.model)}${route.reasoningEffort ? ` (${field(route.reasoningEffort)})` : ""}`;
}

function callableRoles(agent: DshAgent, admission: DsmmProfileAdmission, policy: DsmmRolePolicy): string[] | undefined {
  const tools = agentScopeService(nativeAgentContext(agent), "tools");
  if (!tools) return undefined;
  const definitions = policy.visibleDefinitions(agent, tools);
  const { settings } = admission;
  return admittedCallableRoleInventory(agent, settings, policy, tools).flatMap(entry => {
    const definition = definitions.find(tool => tool.name === entry.name);
    const properties = definition?.parameters.properties as Record<string, { enum?: unknown[] }> | undefined;
    const targets = entry.targetParameter && properties?.[entry.targetParameter]?.enum;
    return entry.targets.flatMap(id => {
      if (entry.targetParameter && !targets?.includes(id) || admission.roleAvailability?.some(row => row.id === id && !row.admitted)) return [];
      const levels = (["normal", "low", "high", "max"] as const).filter(level => properties?.level?.enum?.includes(level)
        && (level === "normal" || settings.roleRouting[id]?.levels?.[level] !== undefined));
      return [`${entry.name} · ${id}${levels.length ? ` (${levels.join(", ")})` : ""}`];
    });
  });
}

export async function querySessionStatus(view: typeof DSMM_STATUS_VIEWS[number], invocation: DshCommandInvocation,
  controller: DeepworkModeController, services: SessionStatusServices): Promise<DshCommandResult> {
  const { agent, signal } = invocation;
  const native = agent as Agent;
  let zh = false;
  const unavailable = (): DshCommandResult => ({ kind: "error", text: zh ? "当前会话状态不可用。" : "Session status unavailable." });
  if (signal?.aborted) return unavailable();
  try {
    const admission = services.assert(native);
    const { settings } = admission;
    zh = settings.locale?.startsWith("zh") === true;
    const onOff = (on: boolean) => zh ? on ? "开" : "关" : on ? "on" : "off";
    const profile = admission.profile ? field(admission.profile.id) : zh ? "部署基线" : "deployment baseline";
    const current = `${zh ? "当前方案" : "Current profile"}: ${profile} (${admission.scope})`;
    const list = <T>(title: string, rows: T[], render: (row: T) => string) => [
      `${title}: ${rows.length}`, ...rows.slice(0, 32).map(render), ...(rows.length > 32 ? ["…"] : [])
    ];
    let lines: string[];
    switch (view) {
      case "brief": {
        const { role, child } = services.policy.identity(agent);
        const level = capturedRoleInvocation(agent)?.effectiveLevel;
        const selected = agent.model?.current() ?? agent.options;
        const ctx = agent.ctx && nativeAgentContext(agent);
        const { session } = native;
        const unknown = zh ? "未知" : "unknown";
        const presets = ctx?.get("permissionPresets") as { current(session: Agent["session"]): string } | undefined;
        const sandbox = ctx?.get("sandboxPolicy")?.resolve({ session }).mode;
        const approval = ctx?.get("approval");
        const policy = approval ? approval.overrideOf(session) ?? approval.config.policy ?? "ask" : unknown;
        lines = [
          `/${field(settings.modeName)}: ${onOff(controller.active(agent, settings.defaultActive))}`,
          `${zh ? "角色" : "Role"}: ${role ?? "—"}${level ? ` (${level})` : ""} · ${zh ? child ? "子代理" : "主代理" : child ? "child" : "root"}`,
          current,
          `${zh ? "所选模型" : "Selected model"}: ${model(selected)}`,
          `Deepwork ${zh ? "模块" : "module"}: ${onOff(settings.modules.deepwork.enabled)}`,
          `${zh ? "后台委派配置" : "Background policy"}: ${settings.subagents.forceBackground ? (zh ? "强制" : "forced") : onOff(settings.subagents.enableRunInBackground)}`,
          `${zh ? "权限控制配置" : "Permission controls (configured)"}: ${onOff(settings.permissionControl.enabled)}`,
          `${zh ? "原生权限预设" : "Native permission preset"}: ${field(presets?.current(session) ?? unknown)}`,
          `${zh ? "常驻沙箱模式" : "Standing sandbox mode"}: ${sandbox ?? unknown}`,
          `${zh ? "审批策略" : "Approval policy"}: ${policy}`,
          `${zh ? "需重启" : "Restart required"}: ${onOff(!!admission.restartRequired?.length || !!admission.subagentRuntime?.restartRequired)}`
        ];
        break;
      }
      case "roles": {
        const roles = callableRoles(agent, admission, services.policy);
        if (!roles) return unavailable();
        lines = list(zh ? "可调用角色与类别" : "Callable roles and categories", roles, row => row);
        break;
      }
      case "routing": {
        const { role } = services.policy.identity(agent);
        const configured = resolveRoleRuntimePolicy(settings, role);
        const observed = roleRouteComparison(native).liveRoute;
        const routing = services.subagentRouting.sessionState(agent);
        const enabled = routing.enabledOverride ?? settings.subagents.nativeModelRouting.enabled;
        const policy = resolveEncouragementPolicy(settings.subagents.nativeModelRouting, routing.admission.document, routing.encouragementPolicyOverride);
        const source = routing.encouragementPolicyOverride === null ? (zh ? "继承" : "inherited") : (zh ? "会话覆盖" : "session override");
        lines = [
          `${zh ? "角色配置" : "Configured role route"}: ${model(configured.primary)}`,
          `${zh ? "配置策略" : "Configured strategy"}: ${configured.strategy} · ${zh ? "备用路由" : "fallbacks"}: ${configured.fallbackRoutes.length}`,
          `${zh ? "最近请求" : "Last observed request"}: ${observed.status === "known" ? model(observed.route) : "—"}`,
          `${zh ? "原生子代理路由" : "Native subagent routing"}: ${onOff(enabled)}`,
          `${zh ? "主动委派策略" : "Delegation policy"}: ${policy} (${source})`,
          `${zh ? "路由方案" : "Routing profile"}: ${routing.profileId ? field(routing.profileId) : "—"} (${routing.profileScope})`
        ];
        break;
      }
      case "profiles": {
        const inventory = await services.profiles.describe();
        if (signal?.aborted || services.assert(native) !== admission) return unavailable();
        const available = inventory.profiles.filter(row => !row.error && typeof row.revision === "string");
        lines = [current, ...list(zh ? "可用命名方案" : "Available named profiles", available, row => field(row.id))];
        break;
      }
      case "agents": {
        const ctx = nativeAgentContext(agent);
        const agents = ctx.get("agents"), runtime = ctx.get("subagents");
        if (!agents || !runtime || agent.session.header?.origin === "subagent" || !nativeRoots(agents).includes(native)) return unavailable();
        const children = await listNativeChildren(runtime, native.id, signal);
        if (signal?.aborted || services.assert(native) !== admission || !nativeRoots(agents).includes(native)) return unavailable();
        lines = list(zh ? "直属子代理" : "Direct children", children, row => {
          const live = nativeIsOwnedBy(agents, row.id, native) ? agents.get(row.id) : undefined;
          const state = !live ? (zh ? "未知" : "unknown") : live.status === "running" ? (zh ? "运行中" : "running") : (zh ? "空闲" : "inactive");
          const task = live?.status === "running" && row.label ? ` · ${field(row.label)}` : "";
          const observed = live && roleRouteComparison(live).liveRoute;
          const route = observed?.status === "known" ? ` · ${zh ? "最近请求" : "Last observed request"}: ${model(observed.route)}` : "";
          return `${field(row.id)} · ${row.mode} · ${state}${task}${route}`;
        });
        break;
      }
    }
    return { kind: "success", text: lines.join("\n") };
  } catch {
    return unavailable();
  }
}
