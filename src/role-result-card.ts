import type { DsmmLocale } from "./profile-locale.js";
import type { DsmmInvocationView } from "./profile-types.js";

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…";
}

function categoryName(role: string) {
  return role.replace(/^dsmm-/u, "").split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function routeSourceName(source: DsmmInvocationView["routeSource"], zh: boolean) {
  const names = zh
    ? { inherited: "继承", primary: "主配置", level: "档位配置", "invocation-route": "调用指定" }
    : { inherited: "Inherited", primary: "Primary", level: "Level", "invocation-route": "Invocation" };
  return names[source];
}

export function roleResultCard(invocation: DsmmInvocationView, locale?: DsmmLocale) {
  const { role, label, level, delivery, stopReason, routeSource, routeComparison } = invocation;
  if (!routeComparison || !delivery || (delivery === "caller" && stopReason !== "completed")) return;
  const zh = locale === "zh-Hans" || locale === "zh-Hant";
  const category = categoryName(role);
  const description = label.trim().replace(/\s+/gu, " ").replace(new RegExp(`^${category}:\\s*`, "iu"), "");
  const { initialRoute, liveRoute } = routeComparison;
  const initial = initialRoute.status === "known" ? clip(initialRoute.route.model, 200) : zh ? "未知" : "Unknown";
  const observed = liveRoute.status === "known" ? clip(liveRoute.route.model, 200) : zh ? "未观测到" : "Not observed";
  const effort = liveRoute.status === "known" && liveRoute.route.reasoningEffort !== undefined
    ? clip(liveRoute.route.reasoningEffort, 100) : undefined;
  const text = [
    zh ? `状态：${delivery === "parent" ? "后台已接收" : "已完成"}` : `Status: ${delivery === "parent" ? "Background accepted" : "Completed"}`,
    zh ? `档位：${level}` : `Level: ${level}`,
    zh ? `路由：${routeSourceName(routeSource, true)}` : `Route: ${routeSourceName(routeSource, false)}`,
    zh ? `模型：${initial} → ${observed}` : `Model: ${initial} → ${observed}`,
    ...(effort === undefined ? [] : [zh ? `推理强度：${effort}` : `Reasoning effort: ${effort}`]),
  ].join("\n");
  // Go renders a root title separately. Only the collapsible label toggles the body.
  return { v: 2, type: "collapsible", label: clip(`${category}: ${description}`, 200), expanded: false, children: [{ type: "text", text }] };
}
