import type { DsmmLocale } from "./profile-locale.js";
import type { DsmmInvocationView } from "./profile-types.js";

export function roleResultCard(invocation: DsmmInvocationView, locale?: DsmmLocale) {
  const { role, label, level, delivery, phase, stopReason, routeSource, routeComparison } = invocation;
  if (!routeComparison || !delivery || !phase) return;
  const zh = locale === "zh-Hans" || locale === "zh-Hant";
  const { initialRoute, liveRoute } = routeComparison;
  const initial = initialRoute.status === "known" ? initialRoute.route.model : zh ? "未知" : "Unknown";
  const observed = liveRoute.status === "known"
    ? [liveRoute.route.model, liveRoute.route.reasoningEffort].filter(Boolean).join(" · ")
    : zh ? "未观测到" : "Not observed";
  const status = delivery === "parent" ? (zh ? "后台已接收" : "Background accepted") : (zh ? "前台" : "Foreground");
  const details = [
    [role, level, status, phase, stopReason].filter(Boolean).join(" · "),
    zh ? `路由来源：${routeSource}` : `Route source: ${routeSource}`,
    zh ? `初始模型：${initial}` : `Initial model: ${initial}`,
    zh ? `实际模型：${observed}` : `Observed model: ${observed}`,
  ];
  const children: { type: "text"; text: string; tone?: "muted" }[] = [
    { type: "text", text: label.replace(/^(.{512}).+$/su, "$1…") },
    { type: "text", text: details.join("\n"), tone: "muted" },
  ];
  const card = { type: "stack", title: `${role} · ${level} · ${status}`, children };
  if (Buffer.byteLength(JSON.stringify(card), "utf8") <= 8192) return card;
}
