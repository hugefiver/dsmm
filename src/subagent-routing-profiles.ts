import { getNodeValue } from "jsonc-parser";
import { DsmmProfileError, MAX_PROFILE_BYTES, MAX_PROFILE_COUNT, validateProfileId } from "./profiles.js";
import { diagnostic, diagnosticLocation, fieldLocation, inspectJsonDocument } from "./profile-diagnostics.js";
import type { ProfileDiagnostic, ProfileDiagnosticCode } from "./profile-diagnostics.js";
import { DEFAULT_SUBAGENT_ROUTING_CATEGORIES, isSubagentEncouragementPolicy, SUBAGENT_ROUTING_DIFFICULTIES } from "./subagent-routing-types.js";
import type { SubagentRoutingCategory, SubagentRoutingDifficulty, SubagentRoutingDifficultyOverride, SubagentRoutingDirectRouteEntry, SubagentRoutingProfileDocument, SubagentRoutingRouteEntry } from "./subagent-routing-types.js";

export const MAX_ROUTING_CATEGORIES = 32;
export const MAX_ROUTING_CHAIN_LENGTH = 32;
export const MAX_ROUTING_ALIASES = 32;
const CATEGORY_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
const PROVIDER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/u;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isSubagentRoutingCategoryId(value: unknown): value is string {
  return typeof value === "string" && CATEGORY_ID_PATTERN.test(value) && !UNSAFE_KEYS.has(value);
}

export function isSubagentRoutingAliasId(value: unknown): value is string {
  return typeof value === "string" && CATEGORY_ID_PATTERN.test(value) && !UNSAFE_KEYS.has(value);
}

export function resolveRoutingRouteEntry(
  entry: SubagentRoutingRouteEntry,
  aliases?: Readonly<Record<string, SubagentRoutingDirectRouteEntry>>,
): SubagentRoutingDirectRouteEntry | undefined {
  if (entry.alias === undefined) return entry;
  const target = aliases?.[entry.alias];
  if (target === undefined) return undefined;
  return {
    provider: target.provider,
    model: target.model,
    ...(entry.reasoningEffort ?? target.reasoningEffort) === undefined
      ? {}
      : { reasoningEffort: (entry.reasoningEffort ?? target.reasoningEffort)! },
  };
}

export function createStarterSubagentRoutingProfile(id = "default", label = "Default Subagent Routing"): SubagentRoutingProfileDocument {
  validateProfileId(id);
  const categories: Record<string, SubagentRoutingCategory> = {};
  for (const item of DEFAULT_SUBAGENT_ROUTING_CATEGORIES) {
    categories[item.id] = { label: item.label, description: item.description, chain: [] };
  }
  return { version: 1, id, label, categories };
}

export function formatSubagentRoutingProfileJsonc(doc: SubagentRoutingProfileDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function subagentRoutingProfileWarnings(document: SubagentRoutingProfileDocument | null | undefined): ProfileDiagnostic[] {
  if (document === null || document === undefined || document.label === undefined || document.label.trim() !== "") return [];
  return [diagnostic("blank-label", "label")];
}

export interface SubagentRoutingProfileValidationResult {
  document: SubagentRoutingProfileDocument;
  diagnostics: ProfileDiagnostic[];
}

export function validateSubagentRoutingProfileDocument(content: string, expectedId?: string): SubagentRoutingProfileValidationResult {
  if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > MAX_PROFILE_BYTES) {
    throw new DsmmProfileError("validation", `Subagent routing profile must be UTF-8 JSONC of at most ${MAX_PROFILE_BYTES} bytes.`, "content");
  }
  const inspected = inspectJsonDocument(content, true);
  const first = inspected.diagnostics[0];
  if (first !== undefined || inspected.tree === undefined) {
    const issue = first ?? diagnostic("invalid-jsonc", "content", diagnosticLocation(content, 0, 0));
    throw new DsmmProfileError("validation", `${issue.field}: ${issue.reason}`, issue.field, issue.code, issue.location);
  }
  const raw = getNodeValue(inspected.tree) as unknown;
  try {
    const document = normalizeSubagentRoutingDocument(raw, expectedId);
    const warnings = subagentRoutingProfileWarnings(document).map(item => ({
      ...item,
      ...(item.field === "label" ? { location: fieldLocation(content, inspected.tree!, "label", ["label"]) } : {}),
    }));
    return { document, diagnostics: warnings };
  } catch (error) {
    if (error instanceof RoutingValidationFailure) {
      const loc = fieldLocation(content, inspected.tree, error.field, error.sourcePath);
      throw new DsmmProfileError("validation", error.message, error.field, error.code, loc);
    }
    throw error;
  }
}

export function parseSubagentRoutingProfileDocument(content: string, expectedId?: string): SubagentRoutingProfileDocument {
  return validateSubagentRoutingProfileDocument(content, expectedId).document;
}

class RoutingValidationFailure extends Error {
  constructor(readonly code: ProfileDiagnosticCode, readonly field: string, readonly sourcePath: readonly (string | number)[], message: string) {
    super(message);
  }
}

function fail(code: ProfileDiagnosticCode, field: string, path: readonly (string | number)[], message: string): never {
  throw new RoutingValidationFailure(code, field, path, `${field}: ${message}`);
}

function assertRecord(value: unknown, field: string, path: readonly (string | number)[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("invalid-type", field, path, "must be a JSON object");
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail("invalid-type", field, path, "must be a plain object");
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) fail("unsafe-field", field, [...path, key], "unsafe object key");
  }
  return value as Record<string, unknown>;
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: readonly string[], field: string, path: readonly (string | number)[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail("unknown-field", field, [...path, key], `unsupported field "${key}"`);
  }
}

function normalizeBoundedText(value: unknown, field: string, path: readonly (string | number)[], max: number, allowEmpty = false, allowNewlines = false): string {
  if (typeof value !== "string" || value.length > max) fail("invalid-type", field, path, `must be text of at most ${max} characters`);
  const control = allowNewlines ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u : /[\u0000-\u001F\u007F]/u;
  if (control.test(value)) fail("invalid-type", field, path, "must not contain control characters");
  if (!allowEmpty && value.trim() === "") fail("invalid-type", field, path, "must be nonempty text");
  return value;
}

function normalizeReasoningEffort(row: Record<string, unknown>, field: string, path: readonly (string | number)[]): string | undefined {
  if (!Object.hasOwn(row, "reasoningEffort")) return undefined;
  const effort = normalizeBoundedText(row.reasoningEffort, field, [...path, "reasoningEffort"], 64).trim();
  if (effort === "") fail("invalid-route", field, [...path, "reasoningEffort"], "reasoningEffort must be nonempty");
  return effort;
}

function normalizeDirectRouteEntry(value: unknown, field: string, path: readonly (string | number)[]): SubagentRoutingDirectRouteEntry {
  const row = assertRecord(value, field, path);
  assertAllowedKeys(row, ["provider", "model", "reasoningEffort"], field, path);
  if (typeof row.provider !== "string" || !PROVIDER_PATTERN.test(row.provider.trim())) {
    fail("invalid-route", field, [...path, "provider"], "provider must be a valid provider identifier");
  }
  if (typeof row.model !== "string" || row.model.trim() === "" || row.model.length > 512 || row.model.includes("://") || /[\u0000-\u001F\u007F]/u.test(row.model)) {
    fail("invalid-route", field, [...path, "model"], "model must be a valid model identifier");
  }
  const effort = normalizeReasoningEffort(row, field, path);
  return {
    provider: row.provider.trim(),
    model: row.model.trim(),
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
  };
}

function normalizeRouteEntry(
  value: unknown,
  field: string,
  path: readonly (string | number)[],
  aliases: Readonly<Record<string, SubagentRoutingDirectRouteEntry>>,
): SubagentRoutingRouteEntry {
  const row = assertRecord(value, field, path);
  if (!Object.hasOwn(row, "alias")) return normalizeDirectRouteEntry(row, field, path);
  if (Object.hasOwn(row, "provider") || Object.hasOwn(row, "model")) {
    fail("invalid-route", field, path, "alias cannot be combined with provider or model");
  }
  assertAllowedKeys(row, ["alias", "reasoningEffort"], field, path);
  if (!isSubagentRoutingAliasId(row.alias)) {
    fail("unsupported-value", field, [...path, "alias"], "alias must be a valid routing alias ID");
  }
  if (!Object.hasOwn(aliases, row.alias)) {
    fail("unsupported-value", field, [...path, "alias"], `alias "${row.alias}" is not defined`);
  }
  const effort = normalizeReasoningEffort(row, field, path);
  return { alias: row.alias, ...(effort === undefined ? {} : { reasoningEffort: effort }) };
}

function normalizeDifficultyOverride(
  value: unknown,
  field: string,
  path: readonly (string | number)[],
  aliases: Readonly<Record<string, SubagentRoutingDirectRouteEntry>>,
): SubagentRoutingDifficultyOverride {
  const row = assertRecord(value, field, path);
  if (Object.hasOwn(row, "provider") || Object.hasOwn(row, "model") || Object.hasOwn(row, "alias")) {
    return normalizeRouteEntry(row, field, path, aliases);
  }
  assertAllowedKeys(row, ["reasoningEffort"], field, path);
  if (!Object.hasOwn(row, "reasoningEffort")) {
    fail("invalid-route", field, path, "specify either provider+model, alias, or reasoningEffort");
  }
  return { reasoningEffort: normalizeReasoningEffort(row, field, path)! };
}

export function normalizeSubagentRoutingDocument(raw: unknown, expectedId?: string): SubagentRoutingProfileDocument {
  const doc = assertRecord(raw, "document", []);
  assertAllowedKeys(doc, ["version", "id", "label", "notes", "encourageSubagent", "encouragementPolicy", "aliases", "categories"], "document", []);
  if (doc.version !== 1) fail("unsupported-value", "version", ["version"], "version must be 1");
  try { validateProfileId(doc.id); } catch { fail("unsupported-value", "id", ["id"], "invalid profile ID"); }
  const id = doc.id as string;
  if (expectedId !== undefined && id !== expectedId) {
    fail("unsupported-value", "id", ["id"], `profile ID must match "${expectedId}"`);
  }
  const result: SubagentRoutingProfileDocument = { version: 1, id, categories: {} };
  if (Object.hasOwn(doc, "label")) {
    result.label = normalizeBoundedText(doc.label, "label", ["label"], 120, true);
  }
  if (Object.hasOwn(doc, "notes")) {
    result.notes = normalizeBoundedText(doc.notes, "notes", ["notes"], 2000, true, true);
  }
  if (Object.hasOwn(doc, "encourageSubagent")) {
    if (typeof doc.encourageSubagent !== "boolean") fail("invalid-type", "document", ["encourageSubagent"], "encourageSubagent must be boolean");
    result.encourageSubagent = doc.encourageSubagent;
  }
  if (Object.hasOwn(doc, "encouragementPolicy")) {
    if (!isSubagentEncouragementPolicy(doc.encouragementPolicy)) fail("unsupported-value", "document", ["encouragementPolicy"], "Invalid delegation policy");
    result.encouragementPolicy = doc.encouragementPolicy;
  }
  const aliases: Record<string, SubagentRoutingDirectRouteEntry> = {};
  if (Object.hasOwn(doc, "aliases")) {
    const rawAliases = assertRecord(doc.aliases, "document", ["aliases"]);
    const entries = Object.entries(rawAliases);
    if (entries.length > MAX_ROUTING_ALIASES) {
      fail("invalid-type", "document", ["aliases"], `aliases must contain at most ${MAX_ROUTING_ALIASES} entries`);
    }
    for (const [alias, entry] of entries) {
      if (!isSubagentRoutingAliasId(alias)) {
        fail("unsupported-value", "document", ["aliases", alias], "alias ID must be 1–32 lowercase ASCII letters, digits, hyphens, or underscores");
      }
      aliases[alias] = normalizeDirectRouteEntry(entry, "route", ["aliases", alias]);
    }
    result.aliases = aliases;
  }
  const categories = assertRecord(doc.categories, "document", ["categories"]);
  const entries = Object.entries(categories);
  if (entries.length === 0 || entries.length > MAX_ROUTING_CATEGORIES) {
    fail("invalid-type", "document", ["categories"], `categories must contain 1 to ${MAX_ROUTING_CATEGORIES} entries`);
  }
  for (const [catId, rawCat] of entries) {
    if (!isSubagentRoutingCategoryId(catId)) {
      fail("unsupported-value", "document", ["categories", catId], "category ID must be 1–32 lowercase ASCII letters, digits, hyphens, or underscores");
    }
    const catPath = ["categories", catId];
    const cat = assertRecord(rawCat, "document", catPath);
    assertAllowedKeys(cat, ["label", "description", "starred", "chain", "difficulties"], "document", catPath);
    const description = normalizeBoundedText(cat.description, "document", [...catPath, "description"], 512);
    if (!Array.isArray(cat.chain) || cat.chain.length > MAX_ROUTING_CHAIN_LENGTH) {
      fail("invalid-type", "document", [...catPath, "chain"], `chain must be an array of at most ${MAX_ROUTING_CHAIN_LENGTH} routes`);
    }
    const chain = cat.chain.map((entry, idx) => normalizeRouteEntry(entry, "route", [...catPath, "chain", idx], aliases));
    const starred = Object.hasOwn(cat, "starred");
    if (starred && typeof cat.starred !== "boolean") {
      fail("invalid-type", "document", [...catPath, "starred"], "starred must be boolean");
    }
    const normalized: SubagentRoutingCategory = {
      ...(Object.hasOwn(cat, "label") ? { label: normalizeBoundedText(cat.label, "document", [...catPath, "label"], 80, true) } : {}),
      description: description.trim(),
      ...(cat.starred === true ? { starred: true } : {}),
      chain,
    };
    if (Object.hasOwn(cat, "difficulties")) {
      const diffs = assertRecord(cat.difficulties, "document", [...catPath, "difficulties"]);
      assertAllowedKeys(diffs, SUBAGENT_ROUTING_DIFFICULTIES, "document", [...catPath, "difficulties"]);
      const diffMap: Partial<Record<SubagentRoutingDifficulty, SubagentRoutingDifficultyOverride>> = {};
      for (const [level, override] of Object.entries(diffs)) {
        diffMap[level as SubagentRoutingDifficulty] = normalizeDifficultyOverride(override, "route", [...catPath, "difficulties", level], aliases);
      }
      if (Object.keys(diffMap).length > 0) normalized.difficulties = diffMap;
    }
    result.categories[catId] = normalized;
  }
  return result;
}

export { MAX_PROFILE_BYTES, MAX_PROFILE_COUNT };
