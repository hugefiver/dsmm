import { applyEdits, modify, parse, parseTree } from "jsonc-parser";
import type { Node, ParseError } from "jsonc-parser";
import type { JsonPath } from "./structured.js";
import { isSubagentEncouragementPolicy, SUBAGENT_ROUTING_DIFFICULTIES } from "../subagent-routing-types.js";
import type {
  SubagentRoutingAliasRouteEntry,
  SubagentRoutingCategory,
  SubagentRoutingDifficulty,
  SubagentRoutingDifficultyOverride,
  SubagentRoutingDirectRouteEntry,
  SubagentRoutingProfileDocument,
  SubagentRoutingRouteEntry,
} from "../subagent-routing-types.js";

const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const FORMAT = { formattingOptions: { tabSize: 2, insertSpaces: true } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validTree(node: Node, depth = 0): boolean {
  if (depth > 32) return false;
  if (node.type === "object") {
    const seen = new Set<string>();
    for (const property of node.children ?? []) {
      const key: unknown = property.children?.[0]?.value;
      if (typeof key !== "string" || seen.has(key) || UNSAFE_KEYS.has(key)) return false;
      seen.add(key);
    }
  }
  return (node.children ?? []).every(child => validTree(child, depth + 1));
}

export function isDirectRouteEntry(value: unknown): value is SubagentRoutingDirectRouteEntry {
  return isRecord(value)
    && value.alias === undefined
    && typeof value.provider === "string"
    && typeof value.model === "string"
    && (value.reasoningEffort === undefined || typeof value.reasoningEffort === "string");
}

export function isAliasRouteEntry(value: unknown): value is SubagentRoutingAliasRouteEntry {
  return isRecord(value)
    && typeof value.alias === "string"
    && value.provider === undefined
    && value.model === undefined
    && (value.reasoningEffort === undefined || typeof value.reasoningEffort === "string");
}

function isRouteEntry(value: unknown): value is SubagentRoutingRouteEntry {
  return isDirectRouteEntry(value) || isAliasRouteEntry(value);
}

function isDifficultyOverride(value: unknown): value is SubagentRoutingDifficultyOverride {
  if (isRouteEntry(value)) return true;
  return isRecord(value)
    && value.provider === undefined
    && value.model === undefined
    && value.alias === undefined
    && typeof value.reasoningEffort === "string";
}

function copyRouteEntry(entry: SubagentRoutingRouteEntry): SubagentRoutingRouteEntry {
  if (isAliasRouteEntry(entry)) {
    return {
      alias: entry.alias,
      ...(entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort }),
    };
  }
  return {
    provider: entry.provider,
    model: entry.model,
    ...(entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort }),
  };
}

function copyDifficultyOverride(override: SubagentRoutingDifficultyOverride): SubagentRoutingDifficultyOverride {
  if (isRouteEntry(override)) return copyRouteEntry(override);
  return { reasoningEffort: override.reasoningEffort };
}

/** Lenient structured projection for live editing (allows in-progress empty route fields). */
export function parseStructuredRoutingDocument(content: string): SubagentRoutingProfileDocument | null {
  const errors: ParseError[] = [];
  const tree = parseTree(content, errors, { allowTrailingComma: true });
  if (errors.length !== 0 || tree === undefined || !validTree(tree)) return null;
  const raw: unknown = parse(content, errors, { allowTrailingComma: true });
  if (errors.length !== 0 || !isRecord(raw) || raw.version !== 1 || typeof raw.id !== "string") return null;
  if (raw.label !== undefined && typeof raw.label !== "string") return null;
  if (raw.notes !== undefined && typeof raw.notes !== "string") return null;
  if (raw.encourageSubagent !== undefined && typeof raw.encourageSubagent !== "boolean") return null;
  if (raw.encouragementPolicy !== undefined && !isSubagentEncouragementPolicy(raw.encouragementPolicy)) return null;

  let aliases: Record<string, SubagentRoutingDirectRouteEntry> | undefined;
  if (raw.aliases !== undefined) {
    if (!isRecord(raw.aliases)) return null;
    const parsedAliases: Record<string, SubagentRoutingDirectRouteEntry> = {};
    for (const [aliasId, rawEntry] of Object.entries(raw.aliases)) {
      if (UNSAFE_KEYS.has(aliasId) || !isDirectRouteEntry(rawEntry)) return null;
      parsedAliases[aliasId] = {
        provider: rawEntry.provider,
        model: rawEntry.model,
        ...(rawEntry.reasoningEffort === undefined ? {} : { reasoningEffort: rawEntry.reasoningEffort }),
      };
    }
    aliases = parsedAliases;
  }

  if (!isRecord(raw.categories)) return null;
  const categories: Record<string, SubagentRoutingCategory> = {};
  for (const [catId, rawCat] of Object.entries(raw.categories)) {
    if (UNSAFE_KEYS.has(catId) || !isRecord(rawCat)) return null;
    if (typeof rawCat.description !== "string") return null;
    if (rawCat.label !== undefined && typeof rawCat.label !== "string") return null;
    if (rawCat.starred !== undefined && typeof rawCat.starred !== "boolean") return null;
    if (!Array.isArray(rawCat.chain) || !rawCat.chain.every(isRouteEntry)) return null;
    let difficulties: SubagentRoutingCategory["difficulties"];
    if (rawCat.difficulties !== undefined) {
      if (!isRecord(rawCat.difficulties)) return null;
      const parsed: Partial<Record<SubagentRoutingDifficulty, SubagentRoutingDifficultyOverride>> = {};
      for (const [level, override] of Object.entries(rawCat.difficulties)) {
        if (!(SUBAGENT_ROUTING_DIFFICULTIES as readonly string[]).includes(level)) return null;
        if (!isDifficultyOverride(override)) return null;
        parsed[level as SubagentRoutingDifficulty] = copyDifficultyOverride(override);
      }
      difficulties = parsed;
    }
    categories[catId] = {
      ...(rawCat.label === undefined ? {} : { label: rawCat.label }),
      description: rawCat.description,
      ...(rawCat.starred === undefined ? {} : { starred: rawCat.starred }),
      chain: rawCat.chain.map(copyRouteEntry),
      ...(difficulties === undefined ? {} : { difficulties }),
    };
  }
  return {
    version: 1,
    id: raw.id,
    ...(raw.label === undefined ? {} : { label: raw.label }),
    ...(raw.notes === undefined ? {} : { notes: raw.notes }),
    ...(raw.encourageSubagent === undefined ? {} : { encourageSubagent: raw.encourageSubagent }),
    ...(raw.encouragementPolicy === undefined ? {} : { encouragementPolicy: raw.encouragementPolicy }),
    ...(aliases === undefined ? {} : { aliases }),
    categories,
  };
}

export function editRoutingPath(content: string, path: JsonPath, value: unknown): string | null {
  if (parseStructuredRoutingDocument(content) === null) return null;
  try {
    return applyEdits(content, modify(content, path, value, FORMAT));
  } catch {
    return null;
  }
}

export function moveRoutingChainItem(content: string, categoryId: string, from: number, to: number): string | null {
  const doc = parseStructuredRoutingDocument(content);
  const cat = doc?.categories[categoryId];
  if (cat === undefined || from === to || from < 0 || to < 0 || from >= cat.chain.length || to >= cat.chain.length) {
    return null;
  }
  const next = [...cat.chain];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return editRoutingPath(content, ["categories", categoryId, "chain"], next);
}

export function editRoutingRouteModel(content: string, path: JsonPath, provider: string, model: string): string | null {
  const doc = parseStructuredRoutingDocument(content);
  if (doc === null) return null;
  // Changing provider or model clears reasoningEffort so stale model-specific efforts are not carried over.
  return editRoutingPath(content, path, { provider, model });
}

export function editRoutingRouteAlias(
  content: string,
  path: JsonPath,
  alias: string,
  reasoningEffort?: string,
): string | null {
  const doc = parseStructuredRoutingDocument(content);
  if (doc === null) return null;
  return editRoutingPath(content, path, {
    alias,
    ...(reasoningEffort === undefined || reasoningEffort === "" ? {} : { reasoningEffort }),
  });
}

export function editRoutingAlias(
  content: string,
  aliasId: string,
  entry: SubagentRoutingDirectRouteEntry,
): string | null {
  const doc = parseStructuredRoutingDocument(content);
  if (doc === null || UNSAFE_KEYS.has(aliasId)) return null;
  const payload: SubagentRoutingDirectRouteEntry = {
    provider: entry.provider,
    model: entry.model,
    ...(entry.reasoningEffort === undefined || entry.reasoningEffort === "" ? {} : { reasoningEffort: entry.reasoningEffort }),
  };
  return editRoutingPath(content, ["aliases", aliasId], payload);
}

export function removeRoutingAlias(content: string, aliasId: string): string | null {
  const doc = parseStructuredRoutingDocument(content);
  if (doc === null || doc.aliases === undefined || !Object.hasOwn(doc.aliases, aliasId)) return null;
  const remaining = Object.keys(doc.aliases).filter(key => key !== aliasId);
  return remaining.length === 0
    ? editRoutingPath(content, ["aliases"], undefined)
    : editRoutingPath(content, ["aliases", aliasId], undefined);
}
