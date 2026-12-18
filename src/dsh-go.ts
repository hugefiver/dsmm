import type { Context } from "@deepseek-ai/cordis";
import { DSMM_STATUS_COMMAND, DSMM_STATUS_VIEWS } from "./commands.js";
import type { DsmmSettings } from "./settings.js";
import type { DsmmTuiAdapterHandle } from "./tui-adapter.js";

interface GoScope { sessionId?: string }
interface GoBridge {
  panel(id: string, definition: {
    view(scope: GoScope, caps: { locale: string; components?: string[] }): object;
    actions: { run(scope: GoScope, event: { signal: AbortSignal; value?: { values?: Record<string, unknown> } }): object | undefined };
  }): void;
}

const labels = {
  brief: ["会话状态", "Session status"],
  roles: ["可用角色", "Available roles"],
  routing: ["模型路由", "Model routing"],
  profiles: ["查看方案", "View profiles"],
  agents: ["子代理状态", "Subagent status"],
  enable: ["开启 Deepwork", "Enable Deepwork"],
  disable: ["关闭 Deepwork", "Disable Deepwork"]
};

export function registerDshGoMenu(ctx: Context, commands: DsmmTuiAdapterHandle, settings: DsmmSettings): void {
  ctx.inject(["dshGo"], scope => {
    const bridge = scope.get("dshGo") as GoBridge;
    const { modeName } = settings;
    const modeEnabled = settings.modules.deepwork.enabled && modeName !== "permission" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u.test(modeName);
    const items = modeEnabled ? [...DSMM_STATUS_VIEWS, "enable", "disable"] as const : DSMM_STATUS_VIEWS;
    bridge.panel("dsmm-session", {
      view({ sessionId }, { locale, components }) {
        const zh = locale.startsWith("zh");
        if (!sessionId || !commands.rawCommandsRegistered) {
          return { type: "text", text: zh ? "当前会话无法使用 DSMM 命令。" : "DSMM commands are unavailable in this session." };
        }
        if (components && (!components.includes("form") || !components.includes("select"))) {
          return { type: "text", text: DSMM_STATUS_VIEWS.map(name => `/${DSMM_STATUS_COMMAND} ${name}`).join("\n") };
        }
        return {
          v: 2, type: "form", submit: "run", submitLabel: zh ? "执行" : "Run",
          children: [{
            type: "select", label: zh ? "会话操作" : "Session action", bind: "data.action", required: true,
            placeholder: zh ? "选择操作" : "Choose an action",
            options: items.map(value => ({ value, label: labels[value][zh ? 0 : 1] }))
          }]
        };
      },
      actions: {
        run({ sessionId }, { signal, value }) {
          if (!sessionId || signal.aborted || !commands.rawCommandsRegistered) return;
          const action = items.find(item => item === value?.values?.["data.action"]);
          if (action === undefined) return;
          // Only the App dispatches commands to the selected session. The bridge scope is not operator authority.
          if (action === "enable") return { type: "command", name: modeName };
          if (action === "disable") return { type: "command", name: modeName, args: "off" };
          return { type: "command", name: DSMM_STATUS_COMMAND, args: action };
        }
      }
    });
  });
}
