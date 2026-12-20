import { renameSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { ABSENT_PROFILE_SELECTION_REVISION } from "./profile-types.js";
import { isProfileId } from "./profile-remote.js";
import type { ProfileDiagnostic } from "./profile-diagnostics.js";
import { inspectJsonDocument } from "./profile-diagnostics.js";
import { DsmmProfileError, MAX_PROFILE_BYTES, MAX_PROFILE_COUNT, MAX_PROFILE_DIRECTORY_ENTRIES, profileErrorInfo, validateProfileId, validateProfileRevision } from "./profiles.js";
import { validateSubagentRoutingProfileDocument } from "./subagent-routing-profiles.js";
import type { SubagentRoutingProfileDeleteRequest, SubagentRoutingProfileDocument, SubagentRoutingProfileReadResult, SubagentRoutingProfileSaveRequest, SubagentRoutingProfileSelectRequest, SubagentRoutingProfileSelectionState, SubagentRoutingProfileSnapshot, SubagentRoutingProfileSummary } from "./subagent-routing-types.js";
import { profileStoreFilePrimitives } from "./profile-store.js";

export interface LoadedSubagentRoutingSelection extends SubagentRoutingProfileSelectionState {
  selectionError?: SubagentRoutingProfileSnapshot["selectionError"];
  warnings?: ProfileDiagnostic[];
  document: SubagentRoutingProfileDocument | null;
  content: string | null;
}

export interface SubagentRoutingStoreOptions {
  lockTimeoutMs?: number;
  lockPollMs?: number;
}

interface RoutingDraft {
  content: string;
  revision: string;
  document: SubagentRoutingProfileDocument;
  warnings?: ProfileDiagnostic[];
}

interface SelectionPointer {
  version: 1;
  id: string | null;
  revision: string | null;
  sourceRevision?: string;
}

const trustedLayout = Symbol("trusted subagent routing store layout");
interface TrustedLayoutOptions extends SubagentRoutingStoreOptions {
  [trustedLayout]?: { origin: "central"; stateDir: string };
}

export class SubagentRoutingProfileStore {
  readonly profileDir: string;
  readonly stateDir: string;
  readonly origin: "central" | "explicit";
  private readonly timeoutMs: number;
  private readonly pollMs: number;

  constructor(profileDir: string, options: SubagentRoutingStoreOptions = {}) {
    const layout = (options as TrustedLayoutOptions)[trustedLayout];
    const resolved = resolve(profileDir);
    if (!isAbsolute(profileDir) || dirname(resolved) === resolved || (layout === undefined && basename(resolved) !== "dsmm-subagent-routing-profiles")) {
      throw new DsmmProfileError("unsafe-path", "Subagent routing profiles require a dedicated dsmm-subagent-routing-profiles directory.");
    }
    this.profileDir = resolved;
    this.stateDir = layout?.stateDir ?? resolved;
    this.origin = layout?.origin ?? "explicit";
    this.timeoutMs = clamp(options.lockTimeoutMs, 2000, 0, 30000);
    this.pollMs = clamp(options.lockPollMs, 25, 1, 1000);
  }

  static fromCentral(home: string, canonicalHostProfile: string, actualEntryId: string, options: SubagentRoutingStoreOptions = {}): SubagentRoutingProfileStore {
    const root = resolve(home);
    if (!isAbsolute(home) || dirname(root) === root) throw new DsmmProfileError("unsafe-path", "A valid DSH home directory is required.");
    if (!isAbsolute(canonicalHostProfile) || resolve(canonicalHostProfile) !== canonicalHostProfile) {
      throw new DsmmProfileError("unsafe-path", "A canonical Host profile identity is required.");
    }
    if (typeof actualEntryId !== "string" || actualEntryId.trim() === "" || actualEntryId.length > 256 || /[\u0000-\u001F\u007F]/u.test(actualEntryId)) {
      throw new DsmmProfileError("validation", "A bounded native entry identity is required.", "id");
    }
    const identity = process.platform === "win32" ? canonicalHostProfile.toLowerCase() : canonicalHostProfile;
    const profileDir = join(root, "plugins", "dsmm", "subagent-routing-profiles");
    const stateDir = join(profileDir, ".state", Buffer.from(JSON.stringify([identity, actualEntryId]), "utf8").toString("base64url"));
    const trusted: TrustedLayoutOptions = { ...options, [trustedLayout]: { origin: "central", stateDir } };
    const store = new SubagentRoutingProfileStore(profileDir, trusted);
    store.validateDir(store.profileDir, false);
    store.validateDir(store.stateDir, false);
    return store;
  }

  async describe(): Promise<SubagentRoutingProfileSnapshot> {
    return this.readOp(() => this.snapshotSync());
  }

  async read(id: string): Promise<SubagentRoutingProfileReadResult> {
    validateProfileId(id);
    return this.readOp(() => {
      const draft = this.readDraft(id, this.inventory());
      return { id: draft.document.id, ...(draft.document.label === undefined ? {} : { label: draft.document.label }), revision: draft.revision, content: draft.content, ...(draft.warnings?.length ? { warnings: draft.warnings } : {}) };
    });
  }

  async save(request: SubagentRoutingProfileSaveRequest, assertCurrent?: () => void): Promise<SubagentRoutingProfileReadResult> {
    assertCurrent?.();
    validateProfileId(request.id);
    const validated = validateSubagentRoutingProfileDocument(request.content, request.id);
    if (request.expectedRevision !== null) validateProfileRevision(request.expectedRevision);
    return this.locked(assertLock => {
      assertCurrent?.();
      const entries = this.inventory();
      const existing = entries.includes(`${request.id}.jsonc`) ? this.readDraft(request.id, entries) : undefined;
      if ((existing?.revision ?? null) !== request.expectedRevision) {
        throw new DsmmProfileError("conflict", "The subagent routing profile changed since it was opened. Reload before saving.");
      }
      if (existing === undefined && entries.length >= MAX_PROFILE_COUNT) {
        throw new DsmmProfileError("limit", `At most ${MAX_PROFILE_COUNT} subagent routing profiles are supported.`);
      }
      const bytes = Buffer.from(request.content, "utf8");
      const target = join(this.profileDir, `${request.id}.jsonc`);
      assertLock();
      const owned = profileStoreFilePrimitives.atomicReplace(target, bytes, () => {}, assertLock, renameSync, assertCurrent);
      const revision = profileStoreFilePrimitives.observeCommitted(target, owned).revision;
      return {
        id: validated.document.id,
        ...(validated.document.label === undefined ? {} : { label: validated.document.label }),
        revision,
        content: request.content,
        ...(validated.diagnostics.length ? { warnings: validated.diagnostics } : {}),
      };
    });
  }

  async select(request: SubagentRoutingProfileSelectRequest, assertCurrent?: () => void): Promise<SubagentRoutingProfileSnapshot> {
    assertCurrent?.();
    if (request.id !== null) validateProfileId(request.id);
    if (request.expectedSelectionRevision !== ABSENT_PROFILE_SELECTION_REVISION) {
      validateProfileRevision(request.expectedSelectionRevision, "expectedSelectionRevision");
    }
    if (request.expectedRevision !== undefined) {
      validateProfileRevision(request.expectedRevision, "expectedRevision");
    }
    return this.locked(assertLock => {
      assertCurrent?.();
      this.validateDir(this.stateDir, true);
      const current = this.readSelectionSync(true);
      if (current.selectionRevision !== request.expectedSelectionRevision) {
        throw new DsmmProfileError("conflict", "The active subagent routing selection changed. Refresh before selecting.");
      }
      let pointer: SelectionPointer;
      if (request.id === null) {
        pointer = { version: 1, id: null, revision: null };
      } else {
        const draft = this.readDraft(request.id, this.inventory());
        if (request.expectedRevision !== undefined && draft.revision !== request.expectedRevision) {
          throw new DsmmProfileError("conflict", "The subagent routing profile changed before selection. Reload and try again.");
        }
        pointer = { version: 1, id: draft.document.id, revision: draft.revision, sourceRevision: draft.revision };
      }
      const target = join(this.stateDir, "selection.json");
      profileStoreFilePrimitives.atomicReplace(target, Buffer.from(`${JSON.stringify(pointer, null, 2)}\n`, "utf8"), () => {}, assertLock, renameSync, assertCurrent);
      return this.committedSnapshot(pointer.id);
    });
  }

  async delete(request: SubagentRoutingProfileDeleteRequest, assertCurrent?: () => void): Promise<SubagentRoutingProfileSnapshot> {
    assertCurrent?.();
    validateProfileId(request.id);
    validateProfileRevision(request.expectedRevision);
    return this.locked(assertLock => {
      assertCurrent?.();
      const entries = this.inventory();
      const existing = this.readDraft(request.id, entries);
      if (existing.revision !== request.expectedRevision) {
        throw new DsmmProfileError("conflict", "The subagent routing profile changed before deletion. Reload and try again.");
      }
      const selected = this.readSelectionSync(true);
      if (selected.selectedId === request.id) {
        throw new DsmmProfileError("conflict", "Deselect the active subagent routing profile before deleting it.");
      }
      const target = join(this.profileDir, `${request.id}.jsonc`);
      profileStoreFilePrimitives.regularFile(target, MAX_PROFILE_BYTES);
      assertCurrent?.();
      unlinkSync(target);
      return this.committedSnapshot(selected.selectedId);
    });
  }

  async loadSelection(): Promise<LoadedSubagentRoutingSelection> {
    return this.readOp(() => this.readSelectionSync(false));
  }

  private committedSnapshot(selectedId: string | null): SubagentRoutingProfileSnapshot {
    try { return this.snapshotSync(); }
    catch {
      return {
        origin: this.origin, profiles: [], selectedId, appliedRevision: null, selectionRevision: "unavailable", readOnly: true,
        selectionError: { code: "unavailable", message: "Change saved. Refresh to reload the routing profiles." },
      };
    }
  }

  private snapshotSync(): SubagentRoutingProfileSnapshot {
    const entries = this.inventory();
    if (entries.length > MAX_PROFILE_COUNT) throw new DsmmProfileError("limit", "Too many subagent routing profiles.");
    const profiles: SubagentRoutingProfileSummary[] = entries.map(name => {
      const id = name.slice(0, -6);
      try {
        const draft = this.readDraft(id, entries);
        return {
          id,
          ...(draft.document.label === undefined ? {} : { label: draft.document.label.trim() === "" ? id : draft.document.label }),
          revision: draft.revision,
          ...(draft.warnings?.length ? { warnings: draft.warnings } : {}),
        };
      } catch (error) {
        return { id, revision: null, error: profileErrorInfo(error) };
      }
    });
    try {
      const selected = this.readSelectionSync(true);
      const current = profiles.find(profile => profile.id === selected.selectedId);
      const selectionError = selected.selectedId !== null && current === undefined
        ? profileErrorInfo(new DsmmProfileError("not-found", `Subagent routing profile "${selected.selectedId}" was not found.`, "id"))
        : current?.error;
      return {
        origin: this.origin,
        readOnly: false,
        profiles,
        selectedId: selected.selectedId,
        appliedRevision: current?.revision ?? null,
        selectionRevision: selected.selectionRevision,
        ...(selectionError === undefined ? {} : { selectionError }),
        ...(selected.sourceRevision === undefined ? {} : { sourceRevision: selected.sourceRevision }),
        ...(current?.warnings?.length ? { selectedWarnings: current.warnings } : {}),
      };
    } catch (error) {
      return {
        origin: this.origin,
        readOnly: false,
        profiles,
        selectedId: null,
        appliedRevision: null,
        selectionRevision: "unavailable",
        selectionError: profileErrorInfo(error, "corrupt-selection"),
      };
    }
  }

  private readSelectionSync(identityOnly: boolean): LoadedSubagentRoutingSelection {
    this.validateDir(this.profileDir, false);
    this.validateDir(this.stateDir, false);
    const path = join(this.stateDir, "selection.json");
     const stat = profileStoreFilePrimitives.status(path);
    if (stat === undefined) {
      return { selectedId: null, appliedRevision: null, selectionRevision: ABSENT_PROFILE_SELECTION_REVISION, document: null, content: null };
    }
    const file = profileStoreFilePrimitives.regularFile(path, MAX_PROFILE_BYTES);
    const { content } = file;
    const selectionRevision = file.revision;
    const inspected = inspectJsonDocument(content, false);
    if (inspected.diagnostics.length > 0) {
      throw new DsmmProfileError("corrupt-selection", "Subagent routing selection pointer is corrupted.");
    }
    let raw: unknown;
    try { raw = JSON.parse(content); } catch {
      throw new DsmmProfileError("corrupt-selection", "Subagent routing selection pointer is invalid JSON.");
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new DsmmProfileError("corrupt-selection", "Subagent routing selection pointer must be an object.");
    }
    const pointer = raw as Record<string, unknown>;
    if (pointer.version !== 1 || !Object.hasOwn(pointer, "id") || !Object.hasOwn(pointer, "revision")) {
      throw new DsmmProfileError("corrupt-selection", "Subagent routing selection pointer has an unsupported shape.");
    }
    if (pointer.id === null) {
      if (pointer.revision !== null) throw new DsmmProfileError("corrupt-selection", "Unselected routing pointer must have null revision.");
      return { selectedId: null, appliedRevision: null, selectionRevision, document: null, content: null };
    }
    validateProfileId(pointer.id);
    validateProfileRevision(pointer.revision, "revision");
    const identity = {
      selectedId: pointer.id,
      appliedRevision: null,
      selectionRevision,
      sourceRevision: pointer.revision,
      document: null,
      content: null,
    };
    if (identityOnly) return identity;
    try {
      const draft = this.readDraft(pointer.id, this.inventory());
      return { ...identity, appliedRevision: draft.revision, warnings: draft.warnings, document: draft.document, content: draft.content };
    } catch (error) {
      if (!(error instanceof DsmmProfileError) || (error.code !== "validation" && error.code !== "not-found")) throw error;
      return { ...identity, selectionError: profileErrorInfo(error) };
    }
  }

  private inventory(): string[] {
    this.validateDir(this.profileDir, false);
    const stat = profileStoreFilePrimitives.status(this.profileDir);
    if (stat === undefined) return [];
    return profileStoreFilePrimitives.boundedEntries(this.profileDir, MAX_PROFILE_DIRECTORY_ENTRIES)
      .filter(name => name.endsWith(".jsonc") && isProfileId(name.slice(0, -6))).sort((a, b) => a.localeCompare(b));
  }

  private readDraft(id: string, entries: readonly string[]): RoutingDraft {
    const fileName = `${id}.jsonc`;
    if (!entries.includes(fileName)) {
      throw new DsmmProfileError("not-found", `Subagent routing profile "${id}" was not found.`, "id");
    }
    const path = join(this.profileDir, fileName);
    const file = profileStoreFilePrimitives.regularFile(path, MAX_PROFILE_BYTES);
    const { content } = file;
    const validated = validateSubagentRoutingProfileDocument(content, id);
    return {
      content,
      revision: file.revision,
      document: validated.document,
      ...(validated.diagnostics.length ? { warnings: validated.diagnostics } : {}),
    };
  }

  private validateDir(target: string, create: boolean): void {
    profileStoreFilePrimitives.validateDirectories(target, create, !create);
  }

  private async readOp<T>(fn: () => T): Promise<T> {
    try { return fn(); }
    catch (error) {
      if (error instanceof DsmmProfileError) throw error;
      throw new DsmmProfileError("io", "Subagent routing profile storage could not be read safely.");
    }
  }

  private async locked<T>(operation: (assertLock: () => void) => T | Promise<T>): Promise<T> {
    return profileStoreFilePrimitives.locked(this.profileDir, ".lock", create => this.validateDir(this.profileDir, create), this.timeoutMs, this.pollMs, operation);
  }
}

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
}
