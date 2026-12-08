import type { ProfileDiagnostic, ProfileErrorInfo, ProfileReadResult, ProfileSaveRequest, ProfileSelectRequest, ProfileSelectionState, ProfileSummary } from "./profile-types.js";

export const SUBAGENT_ROUTING_DIFFICULTIES = ["low", "medium", "high"] as const;
export type SubagentRoutingDifficulty = (typeof SUBAGENT_ROUTING_DIFFICULTIES)[number];

export interface SubagentRoutingRouteEntry {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export type SubagentRoutingDifficultyOverride =
  | SubagentRoutingRouteEntry
  | { reasoningEffort: string; provider?: never; model?: never };

export interface SubagentRoutingCategory {
  label?: string;
  description: string;
  chain: SubagentRoutingRouteEntry[];
  difficulties?: Partial<Record<SubagentRoutingDifficulty, SubagentRoutingDifficultyOverride>>;
}

export interface SubagentRoutingProfileDocument {
  version: 1;
  id: string;
  label?: string;
  notes?: string;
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
}
