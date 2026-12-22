import type { InvocationDescriptor, RemoteResult, TypertCodec, TypertRemoteContribution } from "@deepseek-ai/dsh-typert-protocol";
import type { TypertContribution } from "@deepseek-ai/dsh-typert-registry";
import type { ProfileDiagnostic } from "./profile-diagnostics.js";
import { isConfigRevision } from "./config-revision.js";
import { isSubagentEncouragementPolicy, type SubagentEncouragementPolicy } from "./subagent-routing-types.js";
import { isNativeSessionId, isProfileId, parseProfileDiagnostic, parseProfileErrorInfo } from "./profile-remote.js";
import type {
  SubagentRoutingProfileDeleteRequest,
  SubagentRoutingProfileReadResult,
  SubagentRoutingProfileSaveRequest,
  SubagentRoutingProfileSelectRequest,
  SubagentRoutingProfileSnapshot,
  SubagentRoutingProfileSummary,
  SubagentRoutingSessionSnapshot,
  SubagentRoutingSessionUpdateRequest,
} from "./subagent-routing-types.js";

export interface DsmmSubagentRoutingRemote {
  describe(): Promise<RemoteResult<SubagentRoutingProfileSnapshot>>;
  read(id: string): Promise<RemoteResult<SubagentRoutingProfileReadResult>>;
  save(request: SubagentRoutingProfileSaveRequest): Promise<RemoteResult<SubagentRoutingProfileReadResult>>;
  select(request: SubagentRoutingProfileSelectRequest): Promise<RemoteResult<SubagentRoutingProfileSnapshot>>;
  delete(request: SubagentRoutingProfileDeleteRequest): Promise<RemoteResult<SubagentRoutingProfileSnapshot>>;
  describeSession(sessionId: string): Promise<RemoteResult<SubagentRoutingSessionSnapshot>>;
  updateSession(sessionId: string, request: SubagentRoutingSessionUpdateRequest): Promise<RemoteResult<SubagentRoutingSessionSnapshot>>;
}

declare module "@deepseek-ai/dsh-typert-protocol/types" {
  interface TypertRemoteMap {
    "dsmmSubagentRouting/describe": DsmmSubagentRoutingRemote["describe"];
    "dsmmSubagentRouting/read": DsmmSubagentRoutingRemote["read"];
    "dsmmSubagentRouting/save": DsmmSubagentRoutingRemote["save"];
    "dsmmSubagentRouting/select": DsmmSubagentRoutingRemote["select"];
    "dsmmSubagentRouting/delete": DsmmSubagentRoutingRemote["delete"];
    "dsmmSubagentRouting/describeSession": DsmmSubagentRoutingRemote["describeSession"];
    "dsmmSubagentRouting/updateSession": DsmmSubagentRoutingRemote["updateSession"];
  }
  interface TypertRemoteNamespaceMap {
    dsmmSubagentRouting: DsmmSubagentRoutingRemote;
  }
}

function fail(message: string): never {
  throw new TypeError(`Invalid dsmmSubagentRouting payload: ${message}`);
}

function json(value: unknown, depth = 0): unknown {
  if (depth > 32) fail("depth");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("number");
    return value;
  }
  if (Array.isArray(value)) return value.map(item => json(item, depth + 1));
  if (typeof value !== "object") fail("type");
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail("plain object");
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") fail("unsafe key");
    if (item !== undefined) out[key] = json(item, depth + 1);
  }
  return out;
}

function object(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("expected object");
  const record = value as Record<string, unknown>;
  for (const key of required) if (!Object.hasOwn(record, key)) fail(`missing ${key}`);
  for (const key of Object.keys(record)) if (!required.includes(key) && !optional.includes(key)) fail(`unexpected ${key}`);
  return record;
}

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) fail(name);
  return value;
}

function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") fail(name);
  return value;
}

function profileId(value: unknown): string {
  const result = text(value, "id", 64);
  if (!isProfileId(result)) fail("id");
  return result;
}

function revision(value: unknown): string {
  const result = text(value, "revision", 128);
  if (!isConfigRevision(result)) fail("revision");
  return result;
}

function sessionId(value: unknown): string {
  if (!isNativeSessionId(value)) fail("sessionId");
  return value;
}

function selectionRevision(value: unknown): string {
  return value === "absent" ? value : revision(value);
}

function content(value: unknown): string {
  const result = text(value, "content", 128 * 1024);
  if (new TextEncoder().encode(result).byteLength > 128 * 1024) fail("content");
  return result;
}

function warnings(value: unknown): ProfileDiagnostic[] {
  if (!Array.isArray(value) || value.length > 1) fail("warnings");
  return value.map(item => {
    const parsed = parseProfileDiagnostic(item);
    if (parsed.severity !== "warning" || parsed.code !== "blank-label" || parsed.field !== "label") fail("warning");
    return parsed;
  });
}

function summary(value: unknown): SubagentRoutingProfileSummary {
  const row = object(value, ["id", "revision"], ["label", "warnings", "error"]);
  return {
    id: profileId(row.id),
    revision: row.revision === null ? null : revision(row.revision),
    ...(Object.hasOwn(row, "label") ? { label: text(row.label, "label", 120) } : {}),
    ...(Object.hasOwn(row, "warnings") ? { warnings: warnings(row.warnings) } : {}),
    ...(Object.hasOwn(row, "error") ? { error: parseProfileErrorInfo(row.error) } : {}),
  };
}

function readResult(value: unknown): SubagentRoutingProfileReadResult {
  const row = object(value, ["id", "revision", "content"], ["label", "warnings", "refreshRequired"]);
  if (Object.hasOwn(row, "refreshRequired") && row.refreshRequired !== true) fail("refreshRequired");
  return {
    id: profileId(row.id),
    revision: row.revision === "unavailable" && row.refreshRequired === true ? "unavailable" : revision(row.revision),
    content: content(row.content),
    ...(row.refreshRequired === true ? { refreshRequired: true as const } : {}),
    ...(Object.hasOwn(row, "label") ? { label: text(row.label, "label", 120) } : {}),
    ...(Object.hasOwn(row, "warnings") ? { warnings: warnings(row.warnings) } : {}),
  };
}

function policy(value: unknown): SubagentEncouragementPolicy {
  return isSubagentEncouragementPolicy(value) ? value : fail("encouragementPolicy");
}

function snapshot(value: unknown): SubagentRoutingProfileSnapshot {
  const row = object(
    value,
    ["profiles", "selectedId", "appliedRevision", "selectionRevision"],
    ["sourceRevision", "selectedWarnings", "selectionError", "origin", "readOnly", "routingEnabled", "orchestratorEnabled", "encourageSubagent", "encouragementPolicy"],
  );
  if (!Array.isArray(row.profiles) || row.profiles.length > 128) fail("profiles");
  if (row.origin !== undefined && row.origin !== "central" && row.origin !== "explicit") fail("origin");
  if (Object.hasOwn(row, "sourceRevision") && !isConfigRevision(row.sourceRevision)) fail("sourceRevision");
  return {
    profiles: row.profiles.map(summary),
    selectedId: row.selectedId === null ? null : profileId(row.selectedId),
    appliedRevision: row.appliedRevision === null ? null : revision(row.appliedRevision),
    selectionRevision: row.selectionRevision === "unavailable" && row.selectionError !== undefined ? "unavailable" : selectionRevision(row.selectionRevision),
    ...(typeof row.sourceRevision === "string" ? { sourceRevision: row.sourceRevision } : {}),
    ...(Object.hasOwn(row, "selectedWarnings") ? { selectedWarnings: warnings(row.selectedWarnings) } : {}),
    ...(Object.hasOwn(row, "selectionError") ? { selectionError: parseProfileErrorInfo(row.selectionError) } : {}),
    ...(row.origin === undefined ? {} : { origin: row.origin }),
    ...(Object.hasOwn(row, "readOnly") ? { readOnly: boolean(row.readOnly, "readOnly") } : {}),
    ...(Object.hasOwn(row, "routingEnabled") ? { routingEnabled: boolean(row.routingEnabled, "routingEnabled") } : {}),
    ...(Object.hasOwn(row, "orchestratorEnabled") ? { orchestratorEnabled: boolean(row.orchestratorEnabled, "orchestratorEnabled") } : {}),
    ...(Object.hasOwn(row, "encourageSubagent") ? { encourageSubagent: boolean(row.encourageSubagent, "encourageSubagent") } : {}),
    ...(Object.hasOwn(row, "encouragementPolicy") ? { encouragementPolicy: policy(row.encouragementPolicy) } : {}),
  };
}

function saveRequest(value: unknown): SubagentRoutingProfileSaveRequest {
  const row = object(value, ["id", "content", "expectedRevision"]);
  return {
    id: profileId(row.id),
    content: content(row.content),
    expectedRevision: row.expectedRevision === null ? null : revision(row.expectedRevision),
  };
}

function selectRequest(value: unknown): SubagentRoutingProfileSelectRequest {
  const row = object(value, ["id", "expectedSelectionRevision"], ["expectedRevision"]);
  return {
    id: row.id === null ? null : profileId(row.id),
    expectedSelectionRevision: selectionRevision(row.expectedSelectionRevision),
    ...(Object.hasOwn(row, "expectedRevision") ? { expectedRevision: revision(row.expectedRevision) } : {}),
  };
}

function deleteRequest(value: unknown): SubagentRoutingProfileDeleteRequest {
  const row = object(value, ["id", "expectedRevision"]);
  return {
    id: profileId(row.id),
    expectedRevision: revision(row.expectedRevision),
  };
}

function sessionSnapshot(value: unknown): SubagentRoutingSessionSnapshot {
  const row = object(value, [
    "sessionId", "enabled", "enabledOverride", "defaultEnabled", "profileId", "appliedRevision",
    "profileScope", "defaultProfileId", "encourageSubagent", "revision", "canModify",
    "encouragementPolicy", "encouragementPolicyOverride", "inheritedEncouragementPolicy",
  ], ["profileLabel", "unavailableReason"]);
  if (row.enabledOverride !== null && typeof row.enabledOverride !== "boolean") fail("enabledOverride");
  if (row.profileScope !== "inherit" && row.profileScope !== "none" && row.profileScope !== "selected") fail("profileScope");
  if (row.unavailableReason !== undefined && !["busy", "not-owned", "unavailable"].includes(String(row.unavailableReason))) fail("unavailableReason");
  return {
    sessionId: sessionId(row.sessionId),
    enabled: boolean(row.enabled, "enabled"),
    enabledOverride: row.enabledOverride,
    defaultEnabled: boolean(row.defaultEnabled, "defaultEnabled"),
    profileId: row.profileId === null ? null : profileId(row.profileId),
    ...(Object.hasOwn(row, "profileLabel") ? { profileLabel: text(row.profileLabel, "profileLabel", 120) } : {}),
    appliedRevision: row.appliedRevision === null ? null : revision(row.appliedRevision),
    profileScope: row.profileScope,
    defaultProfileId: row.defaultProfileId === null ? null : profileId(row.defaultProfileId),
    encourageSubagent: boolean(row.encourageSubagent, "encourageSubagent"),
    encouragementPolicy: policy(row.encouragementPolicy),
    encouragementPolicyOverride: row.encouragementPolicyOverride === null ? null : policy(row.encouragementPolicyOverride),
    inheritedEncouragementPolicy: policy(row.inheritedEncouragementPolicy),
    revision: revision(row.revision),
    canModify: boolean(row.canModify, "canModify"),
    ...(row.unavailableReason === undefined ? {} : { unavailableReason: row.unavailableReason as "busy" | "not-owned" | "unavailable" }),
  };
}

function sessionUpdateRequest(value: unknown): SubagentRoutingSessionUpdateRequest {
  const row = object(value, ["sessionId"], ["enabled", "profileScope", "profileId", "expectedRevision", "encouragementPolicy"]);
  if (Object.hasOwn(row, "enabled") && row.enabled !== null && typeof row.enabled !== "boolean") fail("enabled");
  if (row.profileScope !== undefined && !["inherit", "none", "selected"].includes(String(row.profileScope))) fail("profileScope");
  return {
    sessionId: sessionId(row.sessionId),
    ...(Object.hasOwn(row, "enabled") ? { enabled: row.enabled as boolean | null } : {}),
    ...(Object.hasOwn(row, "encouragementPolicy") ? { encouragementPolicy: row.encouragementPolicy === null ? null : policy(row.encouragementPolicy) } : {}),
    ...(row.profileScope === undefined ? {} : { profileScope: row.profileScope as "inherit" | "none" | "selected" }),
    ...(Object.hasOwn(row, "profileId") ? { profileId: row.profileId === null ? null : profileId(row.profileId) } : {}),
    ...(Object.hasOwn(row, "expectedRevision") ? { expectedRevision: revision(row.expectedRevision) } : {}),
  };
}

function codec(symbol: string, parse: (value: unknown) => unknown): TypertCodec {
  return { mode: "strict", typeSymbol: `@dsmm/dsmm-subagent-routing#${symbol}`, create: () => ({ parse: value => parse(json(value)) }) };
}

function descriptor(method: string, result: TypertCodec, parameter?: { name: string; codec: TypertCodec }): InvocationDescriptor {
  return {
    id: `@dsmm/dsmm-subagent-routing#dsmmSubagentRouting/${method}`,
    service: "dsmmSubagentRouting",
    namespace: "dsmmSubagentRouting",
    method,
    invocation: { kind: "direct" },
    parameters: parameter === undefined ? [] : [{ name: parameter.name, wire: parameter.name, source: "json", codec: parameter.codec }],
    result,
  };
}

/** Separate package identity prevents colliding with @dsmm/dsmm host/remote contributions. */
export const SUBAGENT_ROUTING_REMOTE: TypertRemoteContribution = {
  package: "@dsmm/dsmm-subagent-routing",
  descriptors: [
    descriptor("describe", codec("SubagentRoutingProfileSnapshot", snapshot)),
    descriptor("read", codec("SubagentRoutingProfileReadResult", readResult), { name: "id", codec: codec("ProfileId", profileId) }),
    descriptor("save", codec("SubagentRoutingProfileReadResult", readResult), { name: "request", codec: codec("SubagentRoutingProfileSaveRequest", saveRequest) }),
    descriptor("select", codec("SubagentRoutingProfileSnapshot", snapshot), { name: "request", codec: codec("SubagentRoutingProfileSelectRequest", selectRequest) }),
    descriptor("delete", codec("SubagentRoutingProfileSnapshot", snapshot), { name: "request", codec: codec("SubagentRoutingProfileDeleteRequest", deleteRequest) }),
    {
      ...descriptor("describeSession", codec("SubagentRoutingSessionSnapshot", sessionSnapshot)),
      parameters: [{ name: "sessionId", wire: "sessionId", source: "json", codec: codec("NativeSessionId", sessionId) }],
    },
    {
      ...descriptor("updateSession", codec("SubagentRoutingSessionSnapshot", sessionSnapshot)),
      parameters: [
        { name: "sessionId", wire: "sessionId", source: "json", codec: codec("NativeSessionId", sessionId) },
        { name: "request", wire: "request", source: "json", codec: codec("SubagentRoutingSessionUpdateRequest", sessionUpdateRequest) },
      ],
    },
  ],
};

export const SUBAGENT_ROUTING_HOST: TypertContribution = {
  package: SUBAGENT_ROUTING_REMOTE.package,
  face: "host",
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: SUBAGENT_ROUTING_REMOTE.descriptors,
};

export default SUBAGENT_ROUTING_REMOTE;
