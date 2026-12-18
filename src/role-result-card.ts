import type { DsmmLocale } from "./profile-locale.js";
import type { DsmmInvocationView } from "./profile-types.js";

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…";
}

export function roleResultCard(invocation: DsmmInvocationView, locale?: DsmmLocale) {
  const { role, label, level, delivery, phase, stopReason, routeSource, routeComparison } = invocation;
  if (!routeComparison || !delivery || !phase) return;
  const zh = locale === "zh-Hans" || locale === "zh-Hant";
  const { initialRoute, liveRoute } = routeComparison;
  const description = label.trim();
  const summary = `${role} · ${description}`;
  const title = clip(summary, 80);
  // Leave room for JSON escapes (up to six bytes per UTF-16 unit) in the 8 KiB tool card.
  const initial = initialRoute.status === "known" ? clip(initialRoute.route.model, 200) : zh ? "未知" : "Unknown";
  const observed = liveRoute.status === "known"
    ? [liveRoute.route.model, liveRoute.route.reasoningEffort].filter(value => value !== undefined).map(value => clip(value, 200)).join(" · ")
    : zh ? "未观测到" : "Not observed";
  const status = delivery === "parent" ? (zh ? "后台已接收" : "Background accepted") : (zh ? "前台" : "Foreground");
  const details = [
    ...(summary === title ? [] : [clip(description, 512)]),
    [level, status, phase, stopReason].filter(Boolean).join(" · "),
    zh ? `路由来源：${routeSource}` : `Route source: ${routeSource}`,
    zh ? `初始模型：${initial}` : `Initial model: ${initial}`,
    zh ? `实际模型：${observed}` : `Observed model: ${observed}`,
  ];
  const card = { v: 2, type: "collapsible", title, expanded: false,
    children: [{ type: "text", text: details.join("\n"), tone: "muted" }] };
  if (Buffer.byteLength(JSON.stringify(card), "utf8") <= 8192) return card;
}
