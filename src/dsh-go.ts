import type { Context } from "@deepseek-ai/cordis";
import { DSMM_STATUS_COMMAND, DSMM_STATUS_VIEWS } from "./commands.js";
import { SESSION_ACTIONS } from "./session-menu.js";
import type { DsmmSettings } from "./settings.js";
import type { DsmmTuiAdapterHandle } from "./tui-adapter.js";

interface GoScope { sessionId?: string }
interface GoBridge {
  panel(id: string, definition: {
    view(scope: GoScope, caps: { locale: string; components?: string[] }): object;
    actions: { run(scope: GoScope, event: { signal: AbortSignal; value?: { values?: Record<string, unknown> } }): object | undefined };
  }): void;
}

export function registerDshGoMenu(ctx: Context, commands: DsmmTuiAdapterHandle, settings: DsmmSettings): void {
  // Go otherwise substitutes the profile-only schema for every settings section in this bundle.
  ctx.inject(["dshGo", "settings"], scope => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber));
  });
  ctx.inject(["dshGo"], scope => {
    const bridge = scope.get("dshGo") as GoBridge;
    const { modeName } = settings;
    const modeEnabled = settings.modules.deepwork.enabled && modeName !== "permission" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u.test(modeName);
    const profileCommands = Reflect.get(ctx.fiber.entry?.options ?? {}, "dsmmGoCommands") === true;
    const items = [...DSMM_STATUS_VIEWS, ...profileCommands ? ["profile"] as const : [], ...modeEnabled ? ["enable", "disable"] as const : [], "menu"] as const;
    bridge.panel("dsmm-session", {
      view({ sessionId }, { locale, components }) {
        const zh = locale.startsWith("zh");
        if (!sessionId || !commands.rawCommandsRegistered) {
          return { type: "text", text: zh ? "当前会话无法使用 DSMM 命令。" : "DSMM commands are unavailable in this session." };
        }
        if (components && (!components.includes("form") || !components.includes("select"))) {
          return { type: "text", text: ["menu", ...profileCommands ? ["menu profile"] : [], ...DSMM_STATUS_VIEWS].map(name => `/${DSMM_STATUS_COMMAND} ${name}`).join("\n") };
        }
        return {
          v: 2, type: "form", submit: "run", submitLabel: zh ? "执行" : "Run",
          children: [{
            type: "select", label: zh ? "会话操作" : "Session action", bind: "data.action", required: true,
            placeholder: zh ? "选择操作" : "Choose an action",
            options: items.map(value => ({ value, label: value === "menu" ? (zh ? "交互菜单" : "Interactive menu") : SESSION_ACTIONS[value][zh ? 0 : 1] }))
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
          if (action === "profile") return { type: "command", name: DSMM_STATUS_COMMAND, args: "menu profile" };
          return { type: "command", name: DSMM_STATUS_COMMAND, args: action };
        }
      }
    });
  });
}
