import { applyEdits, modify, parse, parseTree } from "jsonc-parser";
import type { Node, ParseError } from "jsonc-parser";
import type { JsonPath } from "./structured.js";
import { SUBAGENT_ROUTING_DIFFICULTIES } from "../subagent-routing-types.js";
import type {
  SubagentRoutingCategory,
  SubagentRoutingDifficulty,
  SubagentRoutingDifficultyOverride,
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

function isRouteEntry(value: unknown): value is SubagentRoutingRouteEntry {
  return isRecord(value)
    && typeof value.provider === "string"
    && typeof value.model === "string"
    && (value.reasoningEffort === undefined || typeof value.reasoningEffort === "string");
}

function isDifficultyOverride(value: unknown): value is SubagentRoutingDifficultyOverride {
  if (isRouteEntry(value)) return true;
  return isRecord(value)
    && value.provider === undefined
    && value.model === undefined
    && typeof value.reasoningEffort === "string";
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
  if (!isRecord(raw.categories)) return null;
  const categories: Record<string, SubagentRoutingCategory> = {};
  for (const [catId, rawCat] of Object.entries(raw.categories)) {
    if (UNSAFE_KEYS.has(catId) || !isRecord(rawCat)) return null;
    if (typeof rawCat.description !== "string") return null;
    if (rawCat.label !== undefined && typeof rawCat.label !== "string") return null;
    if (!Array.isArray(rawCat.chain) || !rawCat.chain.every(isRouteEntry)) return null;
    let difficulties: SubagentRoutingCategory["difficulties"];
    if (rawCat.difficulties !== undefined) {
      if (!isRecord(rawCat.difficulties)) return null;
      const parsed: Partial<Record<SubagentRoutingDifficulty, SubagentRoutingDifficultyOverride>> = {};
      for (const [level, override] of Object.entries(rawCat.difficulties)) {
        if (!(SUBAGENT_ROUTING_DIFFICULTIES as readonly string[]).includes(level)) return null;
        if (!isDifficultyOverride(override)) return null;
        parsed[level as SubagentRoutingDifficulty] = override;
      }
      difficulties = parsed;
    }
    categories[catId] = {
      ...(rawCat.label === undefined ? {} : { label: rawCat.label }),
      description: rawCat.description,
      chain: rawCat.chain.map(entry => ({
        provider: entry.provider,
        model: entry.model,
        ...(entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort }),
      })),
      ...(difficulties === undefined ? {} : { difficulties }),
    };
  }
  return {
    version: 1,
    id: raw.id,
    ...(raw.label === undefined ? {} : { label: raw.label }),
    ...(raw.notes === undefined ? {} : { notes: raw.notes }),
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
