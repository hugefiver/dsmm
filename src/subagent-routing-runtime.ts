import { Context } from "@deepseek-ai/cordis";
import { randomBytes } from "node:crypto";
import type { DshAgent, DshContext } from "./dsh-types.js";
import { resolveDshHome } from "./dsh-home.js";
import { scopeLifetime } from "./lifetime.js";
import { DsmmProfileError } from "./profiles.js";
import { freezeSettings } from "./settings.js";
import type { DsmmSettings } from "./settings.js";
import { appendSubagentRoutingRecord, readSubagentRoutingRecord } from "./session-metadata.js";
import { isSubagentEncouragementPolicy, resolveEncouragementPolicy, type SubagentEncouragementPolicy } from "./subagent-routing-types.js";
import { parseSubagentRoutingProfileDocument } from "./subagent-routing-profiles.js";
import { SubagentRoutingProfileStore } from "./subagent-routing-store.js";
import type { LoadedSubagentRoutingSelection } from "./subagent-routing-store.js";
import type {
  SubagentRoutingProfileDeleteRequest,
  SubagentRoutingProfileDocument,
  SubagentRoutingProfileReadResult,
  SubagentRoutingProfileSaveRequest,
  SubagentRoutingProfileSelectRequest,
  SubagentRoutingProfileSnapshot,
  SubagentRoutingSessionProfileScope,
  SubagentRoutingSessionSnapshot,
  SubagentRoutingSessionUpdateRequest,
} from "./subagent-routing-types.js";

export interface SubagentRoutingProfileAdmission {
  readonly selectedId: string | null;
  readonly appliedRevision: string | null;
  readonly selectionRevision: string;
  readonly document: SubagentRoutingProfileDocument | null;
}

export interface SubagentRoutingAgentState {
  readonly enabledOverride: boolean | null;
  readonly encouragementPolicyOverride: SubagentEncouragementPolicy | null;
  readonly profileScope: SubagentRoutingSessionProfileScope;
  readonly profileId: string | null;
  readonly admission: SubagentRoutingProfileAdmission;
  readonly revision: string;
}

export interface SubagentRoutingRuntimeStore {
  readonly profileDir?: string;
  readonly origin?: "central" | "explicit";
  describe(): Promise<SubagentRoutingProfileSnapshot>;
  read(id: string): Promise<SubagentRoutingProfileReadResult>;
  save(request: SubagentRoutingProfileSaveRequest, assertCurrent?: () => void): Promise<SubagentRoutingProfileReadResult>;
  select(request: SubagentRoutingProfileSelectRequest, assertCurrent?: () => void): Promise<SubagentRoutingProfileSnapshot>;
  delete(request: SubagentRoutingProfileDeleteRequest, assertCurrent?: () => void): Promise<SubagentRoutingProfileSnapshot>;
  loadSelection(): Promise<LoadedSubagentRoutingSelection>;
}

export interface SubagentRoutingRuntimeOptions {
  getSettings?: () => DsmmSettings | Promise<DsmmSettings>;
  entryId?: string;
}

function freezeAdmission(selection: Pick<LoadedSubagentRoutingSelection, "selectedId" | "appliedRevision" | "selectionRevision" | "document">): SubagentRoutingProfileAdmission {
  return freezeSettings({
    selectedId: selection.selectedId,
    appliedRevision: selection.appliedRevision,
    selectionRevision: selection.selectionRevision,
    document: selection.document,
  });
}

const EMPTY_ADMISSION: SubagentRoutingProfileAdmission = freezeSettings({
  selectedId: null,
  appliedRevision: null,
  selectionRevision: "absent",
  document: null,
});

function newRevision(): string {
  return randomBytes(32).toString("hex");
}

function agentState(
  enabledOverride: boolean | null,
  profileScope: SubagentRoutingSessionProfileScope,
  profileId: string | null,
  admission: SubagentRoutingProfileAdmission,
  encouragementPolicyOverride: SubagentEncouragementPolicy | null = null,
): SubagentRoutingAgentState {
  return { enabledOverride, profileScope, profileId, admission, encouragementPolicyOverride, revision: newRevision() };
}

/** Owns non-role routing profiles and live per-session overrides. */
export class DsmmSubagentRoutingRuntime {
  private current: SubagentRoutingProfileAdmission = EMPTY_ADMISSION;
  private globalState = agentState(null, "inherit", null, EMPTY_ADMISSION);
  private readonly liveState = new WeakMap<DshAgent, SubagentRoutingAgentState>();
  private readonly pendingHydration = new WeakSet<SubagentRoutingAgentState>();
  private disposed = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly ctx: DshContext,
    private readonly store: SubagentRoutingRuntimeStore,
    private readonly options: SubagentRoutingRuntimeOptions = {},
  ) {}

  async initialize(): Promise<void> {
    const retire = () => { this.disposed = true; };
    if (Context.is(this.ctx)) scopeLifetime(this.ctx, "dsmm: retire subagent routing runtime", retire);
    else this.ctx.effect?.(() => retire);
    await this.refreshCurrent();
  }

  private assertCurrent(): void {
    if (this.disposed) throw new DsmmProfileError("disposed", "DSMM subagent routing runtime is retired.");
  }

  private setCurrent(admission: SubagentRoutingProfileAdmission): void {
    this.current = admission;
    this.globalState = agentState(null, "inherit", admission.selectedId, admission);
  }

  private async routingFlags(): Promise<Pick<SubagentRoutingProfileSnapshot, "routingEnabled" | "orchestratorEnabled" | "encourageSubagent" | "encouragementPolicy">> {
    if (this.options.getSettings === undefined) return {};
    try {
      const settings = await this.options.getSettings();
      const encouragementPolicy = resolveEncouragementPolicy(settings.subagents.nativeModelRouting, null);
      return {
        routingEnabled: settings.subagents.nativeModelRouting.enabled,
        orchestratorEnabled: settings.subagents.nativeModelRouting.orchestratorEnabled,
        encouragementPolicy,
        encourageSubagent: encouragementPolicy === "all",
      };
    } catch {
      return {};
    }
  }

  private async refreshCurrent(): Promise<void> {
    try {
      const selection = await this.store.loadSelection();
      if (!this.disposed) this.setCurrent(freezeAdmission(selection));
    } catch {
      if (!this.disposed) this.setCurrent(EMPTY_ADMISSION);
    }
  }

  private async readProfile(profileId: string): Promise<SubagentRoutingProfileAdmission> {
    const result = await this.store.read(profileId);
    const document = parseSubagentRoutingProfileDocument(result.content, profileId);
    return freezeAdmission({
      selectedId: profileId,
      appliedRevision: result.revision,
      selectionRevision: this.current.selectionRevision,
      document,
    });
  }

  captureForAgent(agent: DshAgent, parent?: DshAgent): SubagentRoutingProfileAdmission {
    const existing = this.liveState.get(agent);
    if (existing !== undefined) return existing.admission;
    const record = readSubagentRoutingRecord(agent.session, parent !== undefined);
    let state: SubagentRoutingAgentState;
    if (record === undefined && parent !== undefined) {
      this.captureForAgent(parent);
      const inherited = this.liveState.get(parent)!;
      state = agentState(inherited.enabledOverride, inherited.profileScope, inherited.profileId, inherited.admission, inherited.encouragementPolicyOverride);
    } else if (record?.profileScope === "none") {
      state = agentState(record.enabled, "none", null, EMPTY_ADMISSION, record.encouragementPolicy);
    } else {
      state = record?.profileScope === "selected"
        ? agentState(record.enabled, "selected", record.profileId, EMPTY_ADMISSION, record.encouragementPolicy)
        : agentState(record?.enabled ?? null, "inherit", this.current.selectedId, this.current, record?.encouragementPolicy);
      this.pendingHydration.add(state);
    }
    this.liveState.set(agent, state);
    return state.admission;
  }

  async hydrateAgent(agent: DshAgent, parent?: DshAgent): Promise<SubagentRoutingAgentState> {
    this.captureForAgent(agent, parent);
    const state = this.liveState.get(agent)!;
    if (!this.pendingHydration.has(state)) return state;
    return this.serialized(async () => {
      if (this.liveState.get(agent) !== state) return this.sessionState(agent);
      let admission = EMPTY_ADMISSION;
      if (state.profileScope === "inherit") {
        await this.refreshCurrent();
        admission = this.current;
      } else if (state.profileId !== null) {
        try { admission = await this.readProfile(state.profileId); }
        catch { admission = freezeAdmission({ ...EMPTY_ADMISSION, selectedId: state.profileId }); }
      }
      const profileId = state.profileScope === "inherit" ? admission.selectedId : state.profileId;
      const hydrated = agentState(state.enabledOverride, state.profileScope, profileId, admission, state.encouragementPolicyOverride);
      if (this.liveState.get(agent) === state) this.liveState.set(agent, hydrated);
      return hydrated;
    });
  }

  release(agent: DshAgent): void {
    this.liveState.delete(agent);
  }

  admission(agent?: DshAgent): SubagentRoutingProfileAdmission {
    if (agent === undefined) return this.current;
    return this.liveState.get(agent)?.admission ?? this.current;
  }

  sessionState(agent?: DshAgent): SubagentRoutingAgentState {
    if (agent === undefined) return this.globalState;
    return this.liveState.get(agent) ?? this.globalState;
  }

  async describeSession(agent: DshAgent, settings: DsmmSettings, canModify = true): Promise<SubagentRoutingSessionSnapshot> {
    this.assertCurrent();
    const sessionId = agent.id ?? agent.session.id;
    if (sessionId === undefined) throw new DsmmProfileError("unavailable", "The native session identity is unavailable.", "sessionId");
    const state = this.sessionState(agent);
    const document = state.admission.document;
    const inheritedEncouragementPolicy = resolveEncouragementPolicy(settings.subagents.nativeModelRouting, document);
    const encouragementPolicy = state.encouragementPolicyOverride ?? inheritedEncouragementPolicy;
    return {
      sessionId,
      enabled: state.enabledOverride ?? settings.subagents.nativeModelRouting.enabled,
      enabledOverride: state.enabledOverride,
      defaultEnabled: settings.subagents.nativeModelRouting.enabled,
      profileId: state.profileId,
      ...(document?.label === undefined ? {} : { profileLabel: document.label }),
      appliedRevision: state.admission.appliedRevision,
      profileScope: state.profileScope,
      defaultProfileId: this.current.selectedId,
      encouragementPolicy,
      encouragementPolicyOverride: state.encouragementPolicyOverride,
      inheritedEncouragementPolicy,
      encourageSubagent: encouragementPolicy === "all",
      revision: state.revision,
      canModify,
      ...(canModify ? {} : { unavailableReason: "not-owned" as const }),
    };
  }

  async updateSession(
    agent: DshAgent,
    request: SubagentRoutingSessionUpdateRequest,
    settings: DsmmSettings,
    assertAuthority?: () => void,
  ): Promise<SubagentRoutingSessionSnapshot> {
    return this.serialized(async () => {
      this.assertCurrent();
      if (request.sessionId !== agent.id) throw new DsmmProfileError("not-owned", "The requested session identities must match.", "sessionId");
      const before = this.sessionState(agent);
      if (request.expectedRevision !== undefined && request.expectedRevision !== before.revision) {
        throw new DsmmProfileError("conflict", "The session routing configuration changed; refresh before updating.", "expectedRevision");
      }
      if (Object.hasOwn(request, "enabled") && request.enabled !== null && typeof request.enabled !== "boolean") {
        throw new DsmmProfileError("validation", "enabled must be boolean or null.", "enabled");
      }
      if (request.profileScope !== undefined && !["inherit", "none", "selected"].includes(request.profileScope)) {
        throw new DsmmProfileError("validation", "Unsupported session profile scope.", "profileScope");
      }
      let encouragementPolicyOverride = before.encouragementPolicyOverride;
      if (Object.hasOwn(request, "encouragementPolicy")) {
        if (request.encouragementPolicy !== null && !isSubagentEncouragementPolicy(request.encouragementPolicy)) {
          throw new DsmmProfileError("validation", "Unsupported delegation policy.", "encouragementPolicy");
        }
        if (request.expectedRevision === undefined) throw new DsmmProfileError("validation", "A policy update requires the current session revision.", "expectedRevision");
        encouragementPolicyOverride = request.encouragementPolicy;
      }
      const enabledOverride = Object.hasOwn(request, "enabled") ? request.enabled! : before.enabledOverride;
      const profileScope = request.profileScope
        ?? (Object.hasOwn(request, "profileId") ? (request.profileId === null ? "inherit" : "selected") : before.profileScope);
      let profileId: string | null;
      let admission: SubagentRoutingProfileAdmission;
      if (request.profileScope === undefined && !Object.hasOwn(request, "profileId")) {
        profileId = before.profileId;
        admission = before.admission;
      } else if (profileScope === "selected") {
        profileId = request.profileId === undefined ? before.profileId : request.profileId;
        if (typeof profileId !== "string") throw new DsmmProfileError("validation", "A selected session profile requires profileId.", "profileId");
        admission = await this.readProfile(profileId);
      } else {
        if (request.profileId != null) throw new DsmmProfileError("validation", "profileId must be null unless profileScope is selected.", "profileId");
        if (profileScope === "none") {
          profileId = null;
          admission = EMPTY_ADMISSION;
        } else {
          await this.refreshCurrent();
          profileId = this.current.selectedId;
          admission = this.current;
        }
      }
      this.assertCurrent();
      assertAuthority?.();
      appendSubagentRoutingRecord(agent.session, { version: 1, enabled: enabledOverride, profileScope, profileId, encouragementPolicy: encouragementPolicyOverride });
      this.liveState.set(agent, agentState(enabledOverride, profileScope, profileId, admission, encouragementPolicyOverride));
      return this.describeSession(agent, settings);
    });
  }

  async describe(): Promise<SubagentRoutingProfileSnapshot> {
    this.assertCurrent();
    const [snapshot, flags] = await Promise.all([this.store.describe(), this.routingFlags()]);
    return { ...snapshot, ...flags };
  }

  async read(id: string): Promise<SubagentRoutingProfileReadResult> {
    this.assertCurrent();
    return this.store.read(id);
  }

  async save(request: SubagentRoutingProfileSaveRequest, assertAuthority?: () => void): Promise<SubagentRoutingProfileReadResult> {
    return this.serialized(async () => {
      this.assertCurrent();
      const assertCurrent = () => { this.assertCurrent(); assertAuthority?.(); };
      const saved = await this.store.save(request, assertCurrent);
      if (this.current.selectedId === saved.id) await this.refreshCurrent();
      return saved;
    });
  }

  async select(request: SubagentRoutingProfileSelectRequest, assertAuthority?: () => void): Promise<SubagentRoutingProfileSnapshot> {
    return this.serialized(async () => {
      this.assertCurrent();
      const assertCurrent = () => { this.assertCurrent(); assertAuthority?.(); };
      const snapshot = await this.store.select(request, assertCurrent);
      await this.refreshCurrent();
      return { ...snapshot, ...(await this.routingFlags()) };
    });
  }

  async delete(request: SubagentRoutingProfileDeleteRequest, assertAuthority?: () => void): Promise<SubagentRoutingProfileSnapshot> {
    return this.serialized(async () => {
      this.assertCurrent();
      const assertCurrent = () => { this.assertCurrent(); assertAuthority?.(); };
      const snapshot = await this.store.delete(request, assertCurrent);
      return { ...snapshot, ...(await this.routingFlags()) };
    });
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }
}

export async function createSubagentRoutingRuntime(
  ctx: DshContext,
  options: SubagentRoutingRuntimeOptions = {},
): Promise<DsmmSubagentRoutingRuntime> {
  const profile = ctx.get?.<{ dir?: string; home?: string }>("profileContext");
  const entry = options.entryId ?? (Context.is(ctx) ? ctx.fiber.entry?.id : undefined) ?? "trusted-direct";
  let store: SubagentRoutingRuntimeStore;
  try {
    if (!profile?.dir) throw new DsmmProfileError("activation", "Subagent routing profiles require an exact native profile directory.");
    store = SubagentRoutingProfileStore.fromCentral(resolveDshHome(profile.home), profile.dir, entry);
  } catch (error) {
    const failure = error instanceof DsmmProfileError ? error : new DsmmProfileError("unavailable", "Subagent routing profile storage is unavailable.");
    const fail = async (): Promise<never> => { throw failure; };
    store = {
      origin: "central",
      describe: fail,
      read: fail,
      save: fail,
      select: fail,
      delete: fail,
      loadSelection: fail,
    };
  }
  const runtime = new DsmmSubagentRoutingRuntime(ctx, store, options);
  await runtime.initialize();
  return runtime;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    dsmmSubagentRoutingRuntime: DsmmSubagentRoutingRuntime;
  }
}
