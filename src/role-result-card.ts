import type { DsmmLocale } from "./profile-locale.js";
import type { DsmmInvocationView } from "./profile-types.js";

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…";
}

export function roleResultCard(invocation: DsmmInvocationView, locale?: DsmmLocale) {
  const { role, label, level, delivery, stopReason, routeSource, routeComparison } = invocation;
  if (!routeComparison || !delivery || (delivery === "caller" && stopReason !== "completed")) return;
  const zh = locale === "zh-Hans" || locale === "zh-Hant";
  const status = delivery === "parent" ? (zh ? "后台已接收" : "Background accepted") : (zh ? "已完成" : "Completed");
  const { initialRoute, liveRoute } = routeComparison;
  const initial = initialRoute.status === "known" ? clip(initialRoute.route.model, 200) : zh ? "未知" : "Unknown";
  const observed = liveRoute.status === "known"
    ? [liveRoute.route.model, liveRoute.route.reasoningEffort].filter(value => value !== undefined).map(value => clip(value, 200)).join(" · ")
    : zh ? "未观测到" : "Not observed";
  const text = [
    clip(label.trim().replace(/\s+/gu, " "), 512),
    zh ? `档位：${level} · 路由来源：${routeSource}` : `Level: ${level} · Route source: ${routeSource}`,
    zh ? `初始模型：${initial}` : `Initial model: ${initial}`,
    zh ? `实际模型：${observed}` : `Observed model: ${observed}`,
  ].join("\n");
  // Go renders a root title separately. Only the collapsible label toggles the body.
  return { v: 2, type: "collapsible", label: `${role} · ${status}`, expanded: false, children: [{ type: "text", text }] };
}
