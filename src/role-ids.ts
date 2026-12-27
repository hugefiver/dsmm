export const DSMM_ROLE_IDS = [
  "dsmm-orchestrator", "dsmm-planner", "dsmm-plan-critic", "dsmm-builder",
  "dsmm-reviewer", "dsmm-oracle", "dsmm-oracle-2nd", "dsmm-cleanup-auditor", "dsmm-creative",
  "dsmm-code-search", "dsmm-doc-search", "dsmm-clarifier", "dsmm-media-reader",
  "dsmm-frontend", "dsmm-hard-reasoning", "dsmm-research", "dsmm-quick",
  "dsmm-coding", "dsmm-normal-task", "dsmm-complex", "dsmm-deep",
  "dsmm-documenting", "dsmm-cross-cutting"
] as const;

export type DsmmRoleId = (typeof DSMM_ROLE_IDS)[number];

export function isDsmmRoleId(value: unknown): value is DsmmRoleId {
  return typeof value === "string" && (DSMM_ROLE_IDS as readonly string[]).includes(value);
}
