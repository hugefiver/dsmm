import type { ProfileDiagnostic, ProfileErrorInfo, ProfileReadResult, ProfileSaveRequest, ProfileSelectRequest, ProfileSelectionState, ProfileSummary } from "./profile-types.js";

export const SUBAGENT_ROUTING_DIFFICULTIES = ["low", "medium", "high"] as const;
export type SubagentRoutingDifficulty = (typeof SUBAGENT_ROUTING_DIFFICULTIES)[number];

export const SUBAGENT_ENCOURAGEMENT_POLICIES = ["standard", "all", "starred-only"] as const;
export type SubagentEncouragementPolicy = (typeof SUBAGENT_ENCOURAGEMENT_POLICIES)[number];

export function isSubagentEncouragementPolicy(value: unknown): value is SubagentEncouragementPolicy {
  return SUBAGENT_ENCOURAGEMENT_POLICIES.some(policy => policy === value);
}

export function resolveEncouragementPolicy(
  settings: { encourageSubagent?: boolean; encouragementPolicy?: SubagentEncouragementPolicy },
  profile: Pick<SubagentRoutingProfileDocument, "encourageSubagent" | "encouragementPolicy"> | null | undefined,
  override?: SubagentEncouragementPolicy | null,
): SubagentEncouragementPolicy {
  if (override != null) return override;
  if (profile?.encouragementPolicy !== undefined) return profile.encouragementPolicy;
  if (profile?.encourageSubagent !== undefined) return profile.encourageSubagent ? "all" : "standard";
  return settings.encouragementPolicy ?? (settings.encourageSubagent ? "all" : "standard");
}

export interface SubagentRoutingDirectRouteEntry {
  provider: string;
  model: string;
  reasoningEffort?: string;
  alias?: never;
}
export interface SubagentRoutingAliasRouteEntry {
  alias: string;
  reasoningEffort?: string;
  provider?: never;
  model?: never;
}
export type SubagentRoutingRouteEntry =
  | SubagentRoutingDirectRouteEntry
  | SubagentRoutingAliasRouteEntry;

export type SubagentRoutingDifficultyOverride =
  | SubagentRoutingRouteEntry
  | { reasoningEffort: string; provider?: never; model?: never; alias?: never };

export interface SubagentRoutingCategory {
  label?: string;
  description: string;
  starred?: boolean;
  chain: SubagentRoutingRouteEntry[];
  difficulties?: Partial<Record<SubagentRoutingDifficulty, SubagentRoutingDifficultyOverride>>;
}

export interface SubagentRoutingProfileDocument {
  version: 1;
  id: string;
  label?: string;
  notes?: string;
  encourageSubagent?: boolean;
  encouragementPolicy?: SubagentEncouragementPolicy;
  aliases?: Record<string, SubagentRoutingDirectRouteEntry>;
  categories: Record<string, SubagentRoutingCategory>;
}

export interface SubagentRoutingStarterCategory {
  readonly id: string;
  readonly label: string;
  readonly description: string;
}

export const DEFAULT_SUBAGENT_ROUTING_CATEGORIES: readonly SubagentRoutingStarterCategory[] = Object.freeze([
  Object.freeze({ id: "quick", label: "Quick", description: "Fast lookups, small mechanical edits, formatting, and short bounded checks." }),
  Object.freeze({ id: "explore", label: "Explore", description: "Codebase search, file reading, and read-only research across modules." }),
  Object.freeze({ id: "coding", label: "Coding", description: "Feature implementation, bug fixes, focused refactors, and targeted tests." }),
  Object.freeze({ id: "reasoning", label: "Reasoning", description: "Architecture tradeoffs, root-cause debugging, and complex multi-step analysis." }),
  Object.freeze({ id: "review", label: "Review", description: "Code review, plan critique, regression analysis, and edge-case verification." }),
  Object.freeze({ id: "writing", label: "Writing", description: "Documentation, specs, summaries, copywriting, and structured prose." }),
]);

export type SubagentRoutingProfileSummary = ProfileSummary;
export type SubagentRoutingProfileReadResult = ProfileReadResult;
export type SubagentRoutingProfileSaveRequest = ProfileSaveRequest;
export type SubagentRoutingProfileSelectRequest = ProfileSelectRequest;
export type SubagentRoutingProfileSelectionState = ProfileSelectionState;

export interface SubagentRoutingProfileDeleteRequest {
  id: string;
  expectedRevision: string;
}

export interface SubagentRoutingProfileSnapshot {
  profiles: SubagentRoutingProfileSummary[];
  selectedId: string | null;
  appliedRevision: string | null;
  selectionRevision: string;
  sourceRevision?: string;
  selectedWarnings?: ProfileDiagnostic[];
  selectionError?: ProfileErrorInfo;
  origin?: "central" | "explicit";
  readOnly?: boolean;
  routingEnabled?: boolean;
  orchestratorEnabled?: boolean;
  encourageSubagent?: boolean;
  encouragementPolicy?: SubagentEncouragementPolicy;
}

export type SubagentRoutingSessionProfileScope = "inherit" | "none" | "selected";
export interface SubagentRoutingSessionSnapshot {
  sessionId: string;
  enabled: boolean;
  enabledOverride: boolean | null;
  defaultEnabled: boolean;
  profileId: string | null;
  profileLabel?: string;
  appliedRevision: string | null;
  profileScope: SubagentRoutingSessionProfileScope;
  defaultProfileId: string | null;
  encourageSubagent: boolean;
  encouragementPolicy: SubagentEncouragementPolicy;
  encouragementPolicyOverride: SubagentEncouragementPolicy | null;
  inheritedEncouragementPolicy: SubagentEncouragementPolicy;
  revision: string;
  canModify: boolean;
  unavailableReason?: "busy" | "not-owned" | "unavailable";
}
export interface SubagentRoutingSessionUpdateRequest {
  sessionId: string;
  enabled?: boolean | null;
  encouragementPolicy?: SubagentEncouragementPolicy | null;
  profileScope?: SubagentRoutingSessionProfileScope;
  profileId?: string | null;
  expectedRevision?: string;
}
