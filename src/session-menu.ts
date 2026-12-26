import type { Agent } from "@deepseek-ai/dsh-agent";
import { DSMM_STATUS_VIEWS, handleDeepworkCommand, type DsmmCommandDefinition } from "./commands.js";
import { nativeAgentContext } from "./native-scope.js";
import { sessionOperator } from "./go-commands.js";
import type { DsmmProfileRuntime } from "./profile-runtime.js";
import { latestModelSelectionSeq } from "./role-routing.js";
import { applySessionProfile } from "./session-profile-command.js";
import { querySessionStatus, type SessionStatusServices } from "./session-status.js";
import type { DsmmSettingsGetter } from "./settings.js";
import type { DeepworkModeController } from "./state.js";

export const SESSION_ACTIONS = {
  brief: ["会话状态", "Session status"],
  roles: ["可用角色", "Available roles"],
  routing: ["模型路由", "Model routing"],
  profiles: ["查看方案", "View profiles"],
  profile: ["切换会话方案", "Switch session profile"],
  agents: ["子代理状态", "Subagent status"],
  enable: ["开启 Deepwork", "Enable Deepwork"],
  disable: ["关闭 Deepwork", "Disable Deepwork"],
  config: ["配置范围与继承", "Settings and inheritance"]
};

const configHelp = [
  "插件 → DSMM → 配置。启用 Remote 双层适配器后可分别编辑全局和当前 Profile。清除覆盖后恢复继承。\n本机：设置 → DSMM 全局配置。",
  "Plugins → DSMM → Configuration. With the Remote adapter, edit Global and the current Profile separately. Clear overrides to inherit.\nLocal editor: Settings → DSMM Global."
];

export function createSessionMenu(controller: DeepworkModeController, getSettings: DsmmSettingsGetter,
  services: SessionStatusServices, lifetime: AbortSignal, profiles: DsmmProfileRuntime): DsmmCommandDefinition {
  const startup = getSettings();
  const hint = `[on|off|${DSMM_STATUS_VIEWS.join("|")}|config|profile [<id> [--model]|--reset]]`;
  return {
    name: "dsmm",
    description: "DSMM command menu (fallback; Desktop/Web uses composer toolbar) · 会话命令菜单（文本兜底，桌面/网页端优先使用输入框工具栏下拉菜单）",
    input: { hint },
    async handler(invocation) {
      const { agent, signal } = invocation;
      const native = agent as Agent;
      const input = invocation.rawInput.trim();
      let zh = startup.locale?.startsWith("zh");
      try {
        lifetime.throwIfAborted();
        signal?.throwIfAborted();
        const admission = services.assert(native);
        const { settings } = admission;
        zh = settings.locale?.startsWith("zh");
        const language = zh ? 0 : 1;
        const [verb, ...args] = input.split(/\s+/u);
        const operator = !input || input === "config" || verb === "profile" ? sessionOperator(native, signal) : undefined;
        const cursor = operator ? latestModelSelectionSeq(agent) : -1;
        const allowed = startup.modules.deepwork.enabled && settings.modules.deepwork.enabled;
        const mode = controller.describe(agent, settings.defaultActive);
        const prefix = startup.modeName === "dsmm" ? "/dsmm-status menu" : "/dsmm";
        const help = startup.modeName === "dsmm" ? `/dsmm-status ${DSMM_STATUS_VIEWS.join("|")} · ${prefix} profile · /dsmm · /dsmm off` : `/dsmm ${hint}`;
        const current = () => {
          lifetime.throwIfAborted();
          signal?.throwIfAborted();
          if (services.assert(native) !== admission || controller.describe(agent, settings.defaultActive).revision !== mode.revision) {
            throw new Error("Session changed");
          }
        };
        const request = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
        const ask = async (id: string, question: string, labels: string[], detail?: string) => {
          const questions = nativeAgentContext(agent).get("userQuestions", false);
          if (!questions) return undefined;
          const wait = AbortSignal.any([request, AbortSignal.timeout(25_000)]);
          const result = await questions.ask({ agent: native, signal: wait, questions: [{ id, header: "DSMM", question,
            options: labels.map(label => ({ label })), ...(detail ? { detail } : {}) }] }).catch(() => undefined);
          current();
          if (!result || wait.aborted) return undefined;
          const [answer] = result.answers;
          return result.answers.length === 1 && answer?.id === id && answer.selected.length === 1 && !answer.custom
            && labels.includes(answer.selected[0]) ? answer.selected[0] : null;
        };
        let action = input === "on" ? "enable" : input === "off" ? "disable" : verb === "profile" ? verb : input;
        if (input === "" || input === "config") {
          const actions: (keyof typeof SESSION_ACTIONS)[] = input === "" ? [...DSMM_STATUS_VIEWS, "config"] : ["brief", "routing", "profiles"];
          if (operator) actions.splice(actions.indexOf("profiles") + 1, 0, "profile");
          if (allowed) actions.unshift(mode.active ? "disable" : "enable");
          const answer = await ask("dsmm", zh ? "选择当前会话的操作" : "Choose a session action",
            actions.map(key => SESSION_ACTIONS[key][language]), input === "config" ? configHelp[language] : undefined);
          if (answer === undefined) return { kind: "success", text: input === "config" ? `${configHelp[language]}\n${help}` : help };
          const selected = actions.find(key => SESSION_ACTIONS[key][language] === answer);
          if (!selected) return { kind: "success", text: zh ? "已取消。" : "Cancelled." };
          action = selected;
        }
        if (action === "profile") {
          if (!operator) return { kind: "error", text: zh ? "请在服务端启用 DSMM 会话命令适配器，并使用交互式操作员连接。" : "Enable the DSMM session command adapter on the Host and use an interactive operator connection." };
          return await applySessionProfile({ agent, profiles, args, prefix, zh: !!zh, cursor, signal: request, operator, current, ask,
            assertApplied(epoch) {
              request.throwIfAborted(); operator();
              if (services.assert(native).epoch !== epoch || native.status !== "idle") throw new Error("Session changed");
            } });
        }
        if (action === "config") {
          return { kind: "success", text: configHelp[language] };
        }
        if (allowed && (action === "enable" || action === "disable")) {
          return await handleDeepworkCommand(controller, getSettings, { ...invocation, rawInput: action === "enable" ? "" : "off" }, current);
        }
        const view = DSMM_STATUS_VIEWS.find(name => name === action);
        if (!view) return { kind: "error", text: help };
        return querySessionStatus(view, invocation, controller, services);
      } catch {
        return { kind: "error", text: zh ? "会话已变化或正忙，请稍后重试。" : "Session changed or busy. Try again." };
      }
    }
  };
}
