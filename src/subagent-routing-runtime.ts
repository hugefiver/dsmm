import { Context } from "@deepseek-ai/cordis";
import type { DshAgent, DshContext } from "./dsh-types.js";
import { resolveDshHome } from "./dsh-home.js";
import { scopeLifetime } from "./lifetime.js";
import { DsmmProfileError } from "./profiles.js";
import { freezeSettings } from "./settings.js";
import type { DsmmSettings } from "./settings.js";
import { SubagentRoutingProfileStore } from "./subagent-routing-store.js";
import type { LoadedSubagentRoutingSelection } from "./subagent-routing-store.js";
import type {
  SubagentRoutingProfileDeleteRequest,
  SubagentRoutingProfileDocument,
  SubagentRoutingProfileReadResult,
  SubagentRoutingProfileSaveRequest,
  SubagentRoutingProfileSelectRequest,
  SubagentRoutingProfileSnapshot,
} from "./subagent-routing-types.js";

export interface SubagentRoutingProfileAdmission {
  readonly selectedId: string | null;
  readonly appliedRevision: string | null;
  readonly selectionRevision: string;
  readonly document: SubagentRoutingProfileDocument | null;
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

function freezeAdmission(selection: LoadedSubagentRoutingSelection): SubagentRoutingProfileAdmission {
  return freezeSettings({
    selectedId: selection.selectedId,
    appliedRevision: selection.appliedRevision,
    selectionRevision: selection.selectionRevision,
    document: selection.document === null ? null : selection.document,
  });
}

const EMPTY_ADMISSION: SubagentRoutingProfileAdmission = freezeSettings({
  selectedId: null,
  appliedRevision: null,
  selectionRevision: "absent",
  document: null,
});

/**
 * Owns independent non-role subagent model routing profiles and per-session capture.
 * Running sessions keep their captured routing profile; new root sessions capture the active default.
 */
export class DsmmSubagentRoutingRuntime {
  private current: SubagentRoutingProfileAdmission = EMPTY_ADMISSION;
  private readonly bound = new WeakMap<DshAgent, SubagentRoutingProfileAdmission>();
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
    try {
      const selection = await this.store.loadSelection();
      this.assertCurrent();
      this.current = freezeAdmission(selection);
    } catch {
      this.current = EMPTY_ADMISSION;
    }
  }

  private assertCurrent(): void {
    if (this.disposed) throw new DsmmProfileError("disposed", "DSMM subagent routing runtime is retired.");
  }

  private async routingFlags(): Promise<Pick<SubagentRoutingProfileSnapshot, "routingEnabled" | "orchestratorEnabled">> {
    if (this.options.getSettings === undefined) return {};
    try {
      const settings = await this.options.getSettings();
      return {
        routingEnabled: settings.subagents.nativeModelRouting.enabled,
        orchestratorEnabled: settings.subagents.nativeModelRouting.orchestratorEnabled,
      };
    } catch {
      return {};
    }
  }

  private async refreshCurrent(): Promise<void> {
    try {
      const selection = await this.store.loadSelection();
      if (!this.disposed) this.current = freezeAdmission(selection);
    } catch {
      if (!this.disposed) this.current = EMPTY_ADMISSION;
    }
  }

  captureForAgent(agent: DshAgent, parent?: DshAgent): SubagentRoutingProfileAdmission {
    const existing = this.bound.get(agent);
    if (existing !== undefined) return existing;
    const inherited = parent === undefined ? undefined : this.bound.get(parent);
    const captured = inherited ?? this.current;
    this.bound.set(agent, captured);
    return captured;
  }

  release(agent: DshAgent): void {
    this.bound.delete(agent);
  }

  admission(agent?: DshAgent): SubagentRoutingProfileAdmission {
    if (agent === undefined) return this.current;
    return this.bound.get(agent) ?? this.current;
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
  if (!profile?.dir) {
    throw new DsmmProfileError("activation", "Subagent routing profiles require an exact native profile directory.");
  }
  const entry = options.entryId ?? (Context.is(ctx) ? ctx.fiber.entry?.id : undefined) ?? "trusted-direct";
  let store: SubagentRoutingRuntimeStore;
  try {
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
