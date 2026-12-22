import type { RemoteResult } from "@deepseek-ai/dsh-typert-protocol";
import type { HostObservable } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { ConnectionGenerationState } from "@deepseek-ai/dsh-client-connection/client";
import type { ModelCatalog } from "@deepseek-ai/dsh-api-settings-controller/types";
import type { ModelCatalogRemote } from "./controller.js";
import type { JsonPath } from "./structured.js";
import type { ProfileDiagnostic, ProfileDiagnosticCode, ProfileDiagnosticLocation, ProfileErrorInfo } from "../profile-types.js";
import { isProfileId } from "../profile-remote.js";
import type { DsmmSubagentRoutingRemote } from "../subagent-routing-remote.js";
import { DEFAULT_SUBAGENT_ROUTING_CATEGORIES, isSubagentEncouragementPolicy } from "../subagent-routing-types.js";
import type {
  SubagentEncouragementPolicy,
  SubagentRoutingCategory,
  SubagentRoutingDifficulty,
  SubagentRoutingDirectRouteEntry,
  SubagentRoutingProfileDocument,
  SubagentRoutingProfileReadResult,
  SubagentRoutingProfileSnapshot,
  SubagentRoutingSessionProfileScope,
  SubagentRoutingSessionSnapshot,
  SubagentRoutingSessionUpdateRequest,
} from "../subagent-routing-types.js";
import {
  editRoutingAlias,
  editRoutingPath,
  editRoutingRouteAlias,
  editRoutingRouteModel,
  isAliasRouteEntry,
  isDirectRouteEntry,
  moveRoutingChainItem,
  parseStructuredRoutingDocument,
  removeRoutingAlias,
} from "./subagent-routing-structured.js";

export interface SubagentRoutingEditor {
  id: string;
  content: string;
  revision: string | null;
  warnings?: ProfileDiagnostic[];
  refreshRequired?: true;
}

export interface SubagentRoutingIssue {
  kind: "domain" | "transport";
  code: string;
  message?: string;
  field?: string;
  reason?: ProfileDiagnosticCode;
  location?: ProfileDiagnosticLocation;
}

export interface SubagentRoutingNotice {
  key: "saved" | "applied" | "cleared" | "deleted";
  id?: string;
}

export interface SubagentRoutingViewSnapshot {
  snapshot: SubagentRoutingProfileSnapshot | null;
  editor: SubagentRoutingEditor | null;
  dirty: boolean;
  busy: "refresh" | "read" | "save" | "apply" | "clear" | "delete" | null;
  issue: SubagentRoutingIssue | null;
  notice: SubagentRoutingNotice | null;
  pendingEditor: string | null;
  catalog: ModelCatalog | null;
  catalogBusy: boolean;
  catalogUnavailable: boolean;
  editorEpoch: number;
  currentSessionId: string | null;
  session: SubagentRoutingSessionSnapshot | null;
  sessionBusy: "read" | "update" | null;
  sessionIssue: SubagentRoutingIssue | null;
  sessionViewEpoch: number;
}

export type DifficultyOverrideMode = "unset" | "effort" | "route" | "alias";

export interface SubagentRoutingActions {
  refresh(): Promise<void>;
  refreshSession(): Promise<void>;
  setSessionEnabled(enabled: boolean | null): Promise<void>;
  setSessionPolicy(policy: SubagentEncouragementPolicy | null): Promise<void>;
  setSessionProfile(scope: SubagentRoutingSessionProfileScope, profileId?: string | null): Promise<void>;
  open(id: string): Promise<void>;
  create(): Promise<void>;
  reload(): Promise<void>;
  editId(id: string): void;
  editContent(content: string): void;
  editPath(path: JsonPath, value: unknown): void;
  setEncouragementPolicy(value: SubagentEncouragementPolicy | undefined): void;
  setEncourageSubagent(value: boolean | undefined): void;
  addAlias(aliasId: string, provider?: string, model?: string, reasoningEffort?: string): boolean;
  editAlias(aliasId: string, provider: string, model: string): void;
  editAliasEffort(aliasId: string, reasoningEffort: string | undefined): void;
  removeAlias(aliasId: string): void;
  addCategory(id: string, label: string, description: string): boolean;
  removeCategory(id: string): void;
  toggleCategoryStarred(categoryId: string): void;
  addChainRoute(categoryId: string): void;
  removeChainRoute(categoryId: string, index: number): void;
  moveChainRoute(categoryId: string, from: number, to: number): void;
  editChainRoute(categoryId: string, index: number, provider: string, model: string): void;
  setChainRouteMode(categoryId: string, index: number, mode: "direct" | "alias", aliasId?: string): void;
  editChainRouteAlias(categoryId: string, index: number, aliasId: string): void;
  setDifficultyMode(categoryId: string, difficulty: SubagentRoutingDifficulty, mode: DifficultyOverrideMode): void;
  editDifficultyRoute(categoryId: string, difficulty: SubagentRoutingDifficulty, provider: string, model: string): void;
  editDifficultyAlias(categoryId: string, difficulty: SubagentRoutingDifficulty, aliasId: string): void;
  save(): Promise<void>;
  apply(): Promise<void>;
  clearDefault(): Promise<void>;
  remove(id: string): Promise<void>;
  discard(): void;
  discardAndOpen(): Promise<void>;
  cancelDiscard(): void;
  refreshCatalog(): Promise<void>;
}

const NEW_EDITOR = "";
const CATEGORY_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_ALIASES = 32;

export function createStarterRoutingJsonc(id = "default"): string {
  const categories: Record<string, SubagentRoutingCategory> = {};
  for (const item of DEFAULT_SUBAGENT_ROUTING_CATEGORIES) {
    categories[item.id] = { label: item.label, description: item.description, chain: [] };
  }
  const doc: SubagentRoutingProfileDocument = {
    version: 1,
    id,
    label: id === "default" ? "Default Subagent Routing" : id,
    categories,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function issueFromError(result: Extract<RemoteResult<unknown>, { ok: false }>): SubagentRoutingIssue {
  if (result.error.code === "dsmm-profiles/refused" && typeof result.error.details === "object" && result.error.details !== null) {
    const info = result.error.details as ProfileErrorInfo;
    return {
      kind: "domain",
      code: info.code ?? "validation",
      message: info.message,
      field: info.field,
      reason: info.reason,
      location: info.location,
    };
  }
  return { kind: "transport", code: result.error.code, message: result.error.message };
}

export class SubagentRoutingController {
  private state: SubagentRoutingViewSnapshot = {
    snapshot: null,
    editor: null,
    dirty: false,
    busy: null,
    issue: null,
    notice: null,
    pendingEditor: null,
    catalog: null,
    catalogBusy: false,
    catalogUnavailable: false,
    editorEpoch: 0,
    currentSessionId: null,
    session: null,
    sessionBusy: null,
    sessionIssue: null,
    sessionViewEpoch: 0,
  };
  private baseContent = "";
  private listeners = new Set<() => void>();
  private catalogRemote: ModelCatalogRemote | null = null;
  private stopConnection: (() => void) | null = null;
  private disposed = false;
  private readEpoch = 0;
  private sessionEpoch = 0;

  readonly store: HostObservable<SubagentRoutingViewSnapshot> = {
    getSnapshot: () => this.state,
    subscribe: (listener) => {
      this.listeners.add(listener);
      return () => { this.listeners.delete(listener); };
    },
  };

  readonly actions: SubagentRoutingActions;

  constructor(private readonly remote: DsmmSubagentRoutingRemote) {
    this.actions = {
      refresh: () => this.refresh(),
      refreshSession: () => this.refreshSession(),
      setSessionEnabled: enabled => this.setSessionEnabled(enabled),
      setSessionPolicy: policy => this.setSessionPolicy(policy),
      setSessionProfile: (scope, profileId) => this.setSessionProfile(scope, profileId),
      open: id => this.open(id),
      create: () => this.create(),
      reload: () => this.reload(),
      editId: id => this.editId(id),
      editContent: content => this.editContent(content),
      editPath: (path, value) => this.editPath(path, value),
      setEncouragementPolicy: value => this.setEncouragementPolicy(value),
      setEncourageSubagent: value => this.setEncourageSubagent(value),
      addAlias: (aliasId, provider, model, reasoningEffort) => this.addAlias(aliasId, provider, model, reasoningEffort),
      editAlias: (aliasId, provider, model) => this.editAlias(aliasId, provider, model),
      editAliasEffort: (aliasId, reasoningEffort) => this.editAliasEffort(aliasId, reasoningEffort),
      removeAlias: aliasId => this.removeAlias(aliasId),
      addCategory: (id, label, description) => this.addCategory(id, label, description),
      removeCategory: id => this.removeCategory(id),
      toggleCategoryStarred: categoryId => this.toggleCategoryStarred(categoryId),
      addChainRoute: categoryId => this.addChainRoute(categoryId),
      removeChainRoute: (categoryId, index) => this.removeChainRoute(categoryId, index),
      moveChainRoute: (categoryId, from, to) => this.moveChainRoute(categoryId, from, to),
      editChainRoute: (categoryId, index, provider, model) => this.editChainRoute(categoryId, index, provider, model),
      setChainRouteMode: (categoryId, index, mode, aliasId) => this.setChainRouteMode(categoryId, index, mode, aliasId),
      editChainRouteAlias: (categoryId, index, aliasId) => this.editChainRouteAlias(categoryId, index, aliasId),
      setDifficultyMode: (categoryId, difficulty, mode) => this.setDifficultyMode(categoryId, difficulty, mode),
      editDifficultyRoute: (categoryId, difficulty, provider, model) => this.editDifficultyRoute(categoryId, difficulty, provider, model),
      editDifficultyAlias: (categoryId, difficulty, aliasId) => this.editDifficultyAlias(categoryId, difficulty, aliasId),
      save: () => this.save(),
      apply: () => this.apply(),
      clearDefault: () => this.clearDefault(),
      remove: id => this.remove(id),
      discard: () => this.discard(),
      discardAndOpen: () => this.discardAndOpen(),
      cancelDiscard: () => this.cancelDiscard(),
      refreshCatalog: () => this.refreshCatalog(),
    };
  }

  private emit(patch: Partial<SubagentRoutingViewSnapshot>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  bindConnection(source: ConnectionGenerationState | null): void {
    this.stopConnection?.();
    this.stopConnection = null;
    if (source === null) return;
    let last = source.getSnapshot();
    this.stopConnection = source.subscribe(() => {
      const next = source.getSnapshot();
      if (next !== last) {
        last = next;
        if (next !== undefined) void this.refresh();
      }
    });
  }

  setSession(id: string | null): void {
    if (this.disposed || id === this.state.currentSessionId) return;
    this.sessionEpoch += 1;
    this.emit({
      currentSessionId: id,
      session: null,
      sessionBusy: null,
      sessionIssue: null,
      sessionViewEpoch: this.state.sessionViewEpoch + 1,
    });
    if (id !== null) void this.refreshSession();
  }

  async refreshSession(): Promise<void> {
    const id = this.state.currentSessionId;
    if (id === null || this.disposed || this.state.sessionBusy === "update") return;
    const token = ++this.sessionEpoch;
    this.emit({ sessionBusy: "read", sessionIssue: null });
    try {
      const res = await this.remote.describeSession(id);
      if (this.disposed || token !== this.sessionEpoch || this.state.currentSessionId !== id) return;
      if (!res.ok) {
        this.emit({ session: null, sessionBusy: null, sessionIssue: issueFromError(res) });
        return;
      }
      this.emit({ session: res.value, sessionBusy: null, sessionIssue: null });
    } catch {
      if (!this.disposed && token === this.sessionEpoch && this.state.currentSessionId === id) {
        this.emit({ session: null, sessionBusy: null, sessionIssue: { kind: "transport", code: "transport" } });
      }
    }
  }

  private async updateSession(patch: Omit<SubagentRoutingSessionUpdateRequest, "sessionId" | "expectedRevision">): Promise<void> {
    const id = this.state.currentSessionId;
    const current = this.state.session;
    if (id === null || current === null || !current.canModify || this.state.sessionBusy !== null || this.disposed) return;
    const token = ++this.sessionEpoch;
    this.emit({ sessionBusy: "update", sessionIssue: null });
    try {
      const res = await this.remote.updateSession(id, {
        sessionId: id,
        ...patch,
        expectedRevision: current.revision,
      });
      if (this.disposed || token !== this.sessionEpoch || this.state.currentSessionId !== id) return;
      if (!res.ok) {
        this.emit({ sessionBusy: null, sessionIssue: issueFromError(res) });
        return;
      }
      this.emit({
        session: res.value,
        sessionBusy: null,
        sessionIssue: null,
        sessionViewEpoch: this.state.sessionViewEpoch + 1,
      });
    } catch {
      if (!this.disposed && token === this.sessionEpoch && this.state.currentSessionId === id) {
        this.emit({ sessionBusy: null, sessionIssue: { kind: "transport", code: "transport" } });
      }
    }
  }

  async setSessionEnabled(enabled: boolean | null): Promise<void> {
    await this.updateSession({ enabled });
  }

  async setSessionPolicy(policy: SubagentEncouragementPolicy | null): Promise<void> {
    await this.updateSession({ encouragementPolicy: policy });
  }

  async setSessionProfile(scope: SubagentRoutingSessionProfileScope, profileId?: string | null): Promise<void> {
    await this.updateSession(
      scope === "selected"
        ? { profileScope: "selected", profileId: profileId ?? null }
        : { profileScope: scope },
    );
  }

  attachCatalog(remote: ModelCatalogRemote | null): void {
    this.catalogRemote = remote;
    if (remote === null) {
      this.emit({ catalog: null, catalogBusy: false, catalogUnavailable: false });
    } else {
      void this.refreshCatalog();
    }
  }

  async refreshCatalog(): Promise<void> {
    const remote = this.catalogRemote;
    if (remote === null || this.disposed) return;
    this.emit({ catalogBusy: true, catalogUnavailable: false });
    try {
      const res = await remote.catalog();
      if (this.disposed || this.catalogRemote !== remote) return;
      if (res.ok) this.emit({ catalog: res.value, catalogBusy: false, catalogUnavailable: false });
      else this.emit({ catalogBusy: false, catalogUnavailable: true });
    } catch {
      if (!this.disposed && this.catalogRemote === remote) {
        this.emit({ catalogBusy: false, catalogUnavailable: true });
      }
    }
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    const sessionRefresh = this.refreshSession();
    this.emit({ busy: "refresh", issue: null });
    try {
      const res = await this.remote.describe();
      if (this.disposed) return;
      if (!res.ok) {
        this.emit({ busy: null, issue: issueFromError(res) });
        return;
      }
      const snapshot = res.value;
      this.emit({ snapshot, busy: null });
      if (this.state.editor === null) {
        const target = snapshot.profiles.find(item => item.id === snapshot.selectedId && !item.error)
          ?? snapshot.profiles.find(item => !item.error);
        if (target) await this.loadEditor(target.id);
      }
      if (snapshot.selectionError && !this.state.issue) {
        this.emit({ issue: { kind: "domain", ...snapshot.selectionError } });
      }
    } catch {
      if (!this.disposed) this.emit({ busy: null, issue: { kind: "transport", code: "transport" } });
    } finally {
      await sessionRefresh;
    }
  }

  async open(id: string): Promise<void> {
    if (this.state.dirty) {
      this.emit({ pendingEditor: id });
      return;
    }
    await this.loadEditor(id);
  }

  async create(): Promise<void> {
    if (this.state.dirty) {
      this.emit({ pendingEditor: NEW_EDITOR });
      return;
    }
    this.openNewDraft();
  }

  private openNewDraft(): void {
    const existing = new Set(this.state.snapshot?.profiles.map(p => p.id) ?? []);
    let id = "default";
    let n = 2;
    while (existing.has(id)) {
      id = `routing-${n}`;
      n += 1;
    }
    const content = createStarterRoutingJsonc(id);
    this.baseContent = "";
    this.emit({
      editor: { id, content, revision: null },
      dirty: true,
      issue: null,
      notice: null,
      pendingEditor: null,
      editorEpoch: this.state.editorEpoch + 1,
    });
  }

  private async loadEditor(id: string): Promise<void> {
    const token = ++this.readEpoch;
    this.emit({ busy: "read", issue: null, pendingEditor: null });
    try {
      const res = await this.remote.read(id);
      if (this.disposed || token !== this.readEpoch) return;
      if (!res.ok) {
        this.emit({ busy: null, issue: issueFromError(res) });
        return;
      }
      const loaded: SubagentRoutingProfileReadResult = res.value;
      this.baseContent = loaded.content;
      this.emit({
        editor: {
          id: loaded.id,
          content: loaded.content,
          revision: loaded.revision,
          warnings: loaded.warnings,
          refreshRequired: loaded.refreshRequired,
        },
        dirty: false,
        busy: null,
        issue: null,
        notice: null,
        editorEpoch: this.state.editorEpoch + 1,
      });
    } catch {
      if (!this.disposed && token === this.readEpoch) {
        this.emit({ busy: null, issue: { kind: "transport", code: "transport" } });
      }
    }
  }

  async reload(): Promise<void> {
    const editor = this.state.editor;
    if (editor === null || editor.revision === null) return;
    await this.loadEditor(editor.id);
  }

  editId(nextId: string): void {
    const editor = this.state.editor;
    if (editor === null || editor.revision !== null) return;
    const updated = editRoutingPath(editor.content, ["id"], nextId);
    const content = updated ?? editor.content;
    this.emit({
      editor: { ...editor, id: nextId, content },
      dirty: true,
      issue: null,
      notice: null,
    });
  }

  editContent(content: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const parsed = parseStructuredRoutingDocument(content);
    const id = editor.revision === null && parsed !== null ? parsed.id : editor.id;
    this.emit({
      editor: { ...editor, id, content },
      dirty: editor.revision === null || content !== this.baseContent,
      issue: null,
      notice: null,
    });
  }

  editPath(path: JsonPath, value: unknown): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = editRoutingPath(editor.content, path, value);
    if (next !== null) this.editContent(next);
  }

  addCategory(rawId: string, rawLabel: string, rawDescription: string): boolean {
    const editor = this.state.editor;
    if (editor === null) return false;
    const doc = parseStructuredRoutingDocument(editor.content);
    if (doc === null) return false;
    const id = rawId.trim();
    if (!CATEGORY_ID_PATTERN.test(id) || Object.hasOwn(doc.categories, id)) return false;
    const label = rawLabel.trim();
    const description = rawDescription.trim() || `${label || id} tasks.`;
    const next = editRoutingPath(editor.content, ["categories", id], {
      ...(label ? { label } : {}),
      description,
      chain: [],
    });
    if (next === null) return false;
    this.editContent(next);
    return true;
  }

  removeCategory(id: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const doc = parseStructuredRoutingDocument(editor.content);
    if (doc === null || Object.keys(doc.categories).length <= 1) return;
    const next = editRoutingPath(editor.content, ["categories", id], undefined);
    if (next !== null) this.editContent(next);
  }

  addChainRoute(categoryId: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const doc = parseStructuredRoutingDocument(editor.content);
    const cat = doc?.categories[categoryId];
    if (cat === undefined) return;
    const next = editRoutingPath(editor.content, ["categories", categoryId, "chain"], [
      ...cat.chain,
      { provider: "", model: "" },
    ]);
    if (next !== null) this.editContent(next);
  }

  removeChainRoute(categoryId: string, index: number): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const doc = parseStructuredRoutingDocument(editor.content);
    const cat = doc?.categories[categoryId];
    if (cat === undefined || index < 0 || index >= cat.chain.length) return;
    const nextChain = cat.chain.filter((_, idx) => idx !== index);
    const next = editRoutingPath(editor.content, ["categories", categoryId, "chain"], nextChain);
    if (next !== null) this.editContent(next);
  }

  moveChainRoute(categoryId: string, from: number, to: number): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = moveRoutingChainItem(editor.content, categoryId, from, to);
    if (next !== null) this.editContent(next);
  }

  setEncouragementPolicy(value: SubagentEncouragementPolicy | undefined): void {
    const editor = this.state.editor;
    if (editor === null) return;
    if (value !== undefined && !isSubagentEncouragementPolicy(value)) return;
    const clearedLegacy = editRoutingPath(editor.content, ["encourageSubagent"], undefined);
    if (clearedLegacy === null) return;
    const next = editRoutingPath(clearedLegacy, ["encouragementPolicy"], value);
    if (next !== null) this.editContent(next);
  }

  setEncourageSubagent(value: boolean | undefined): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const clearedPolicy = editRoutingPath(editor.content, ["encouragementPolicy"], undefined);
    if (clearedPolicy === null) return;
    const next = editRoutingPath(clearedPolicy, ["encourageSubagent"], value);
    if (next !== null) this.editContent(next);
  }

  addAlias(rawAliasId: string, provider = "", model = "", reasoningEffort?: string): boolean {
    const editor = this.state.editor;
    if (editor === null) return false;
    const doc = parseStructuredRoutingDocument(editor.content);
    if (doc === null) return false;
    const aliasId = rawAliasId.trim();
    const existing = doc.aliases ?? {};
    if (!CATEGORY_ID_PATTERN.test(aliasId) || UNSAFE_KEYS.has(aliasId) || Object.hasOwn(existing, aliasId) || Object.keys(existing).length >= MAX_ALIASES) {
      return false;
    }
    const next = editRoutingAlias(editor.content, aliasId, {
      provider,
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    });
    if (next === null) return false;
    this.editContent(next);
    return true;
  }

  editAlias(aliasId: string, provider: string, model: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = editRoutingAlias(editor.content, aliasId, { provider, model });
    if (next !== null) this.editContent(next);
  }

  editAliasEffort(aliasId: string, reasoningEffort: string | undefined): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = editRoutingPath(editor.content, ["aliases", aliasId, "reasoningEffort"], reasoningEffort || undefined);
    if (next !== null) this.editContent(next);
  }

  removeAlias(aliasId: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = removeRoutingAlias(editor.content, aliasId);
    if (next !== null) this.editContent(next);
  }

  toggleCategoryStarred(categoryId: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const doc = parseStructuredRoutingDocument(editor.content);
    const cat = doc?.categories[categoryId];
    if (cat === undefined) return;
    const next = editRoutingPath(editor.content, ["categories", categoryId, "starred"], cat.starred === true ? undefined : true);
    if (next !== null) this.editContent(next);
  }

  editChainRoute(categoryId: string, index: number, provider: string, model: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = editRoutingRouteModel(editor.content, ["categories", categoryId, "chain", index], provider, model);
    if (next !== null) this.editContent(next);
  }

  setChainRouteMode(categoryId: string, index: number, mode: "direct" | "alias", aliasId?: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const doc = parseStructuredRoutingDocument(editor.content);
    const current = doc?.categories[categoryId]?.chain[index];
    if (doc === null || current === undefined) return;
    if (mode === "alias") {
      const target = aliasId ?? (isAliasRouteEntry(current) ? current.alias : Object.keys(doc.aliases ?? {})[0] ?? "");
      const next = editRoutingRouteAlias(editor.content, ["categories", categoryId, "chain", index], target);
      if (next !== null) this.editContent(next);
      return;
    }
    const resolved: SubagentRoutingDirectRouteEntry | undefined = isDirectRouteEntry(current)
      ? current
      : doc.aliases?.[current.alias];
    const next = editRoutingRouteModel(
      editor.content,
      ["categories", categoryId, "chain", index],
      resolved?.provider ?? "",
      resolved?.model ?? "",
    );
    if (next !== null) this.editContent(next);
  }

  editChainRouteAlias(categoryId: string, index: number, aliasId: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = editRoutingRouteAlias(editor.content, ["categories", categoryId, "chain", index], aliasId);
    if (next !== null) this.editContent(next);
  }

  setDifficultyMode(categoryId: string, difficulty: SubagentRoutingDifficulty, mode: DifficultyOverrideMode): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const doc = parseStructuredRoutingDocument(editor.content);
    const cat = doc?.categories[categoryId];
    if (doc === null || cat === undefined) return;
    if (mode === "unset") {
      const remaining = { ...(cat.difficulties ?? {}) };
      delete remaining[difficulty];
      const next = Object.keys(remaining).length === 0
        ? editRoutingPath(editor.content, ["categories", categoryId, "difficulties"], undefined)
        : editRoutingPath(editor.content, ["categories", categoryId, "difficulties", difficulty], undefined);
      if (next !== null) this.editContent(next);
      return;
    }
    const existing = cat.difficulties?.[difficulty];
    if (mode === "effort") {
      const effort = existing?.reasoningEffort ?? "high";
      const next = editRoutingPath(editor.content, ["categories", categoryId, "difficulties", difficulty], { reasoningEffort: effort });
      if (next !== null) this.editContent(next);
      return;
    }
    if (mode === "alias") {
      const firstChain = cat.chain[0];
      const fallbackAlias = existing && isAliasRouteEntry(existing)
        ? existing.alias
        : firstChain && isAliasRouteEntry(firstChain)
          ? firstChain.alias
          : Object.keys(doc.aliases ?? {})[0] ?? "";
      const next = editRoutingRouteAlias(editor.content, ["categories", categoryId, "difficulties", difficulty], fallbackAlias);
      if (next !== null) this.editContent(next);
      return;
    }
    const firstChain = cat.chain[0];
    const resolvedFirst = firstChain === undefined
      ? undefined
      : isDirectRouteEntry(firstChain)
        ? firstChain
        : doc.aliases?.[firstChain.alias];
    const resolvedExisting = existing === undefined
      ? undefined
      : isDirectRouteEntry(existing)
        ? existing
        : isAliasRouteEntry(existing)
          ? doc.aliases?.[existing.alias]
          : undefined;
    const provider = resolvedExisting?.provider || resolvedFirst?.provider || "";
    const model = resolvedExisting?.model || resolvedFirst?.model || "";
    const next = editRoutingPath(editor.content, ["categories", categoryId, "difficulties", difficulty], { provider, model });
    if (next !== null) this.editContent(next);
  }

  editDifficultyRoute(categoryId: string, difficulty: SubagentRoutingDifficulty, provider: string, model: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = editRoutingRouteModel(editor.content, ["categories", categoryId, "difficulties", difficulty], provider, model);
    if (next !== null) this.editContent(next);
  }

  editDifficultyAlias(categoryId: string, difficulty: SubagentRoutingDifficulty, aliasId: string): void {
    const editor = this.state.editor;
    if (editor === null) return;
    const next = editRoutingRouteAlias(editor.content, ["categories", categoryId, "difficulties", difficulty], aliasId);
    if (next !== null) this.editContent(next);
  }

  async save(): Promise<void> {
    const editor = this.state.editor;
    if (editor === null || this.disposed) return;
    if (!isProfileId(editor.id)) {
      this.emit({ issue: { kind: "domain", code: "validation", field: "id", message: "Invalid profile ID." } });
      return;
    }
    this.emit({ busy: "save", issue: null, notice: null });
    try {
      const res = await this.remote.save({
        id: editor.id,
        content: editor.content,
        expectedRevision: editor.revision,
      });
      if (this.disposed) return;
      if (!res.ok) {
        this.emit({ busy: null, issue: issueFromError(res) });
        return;
      }
      const saved = res.value;
      this.baseContent = saved.content;
      this.emit({
        editor: {
          id: saved.id,
          content: saved.content,
          revision: saved.revision,
          warnings: saved.warnings,
          refreshRequired: saved.refreshRequired,
        },
        dirty: false,
        busy: "refresh",
        issue: null,
        notice: { key: "saved", id: saved.id },
      });
      const snapRes = await this.remote.describe();
      this.emit(snapRes.ok ? { snapshot: snapRes.value, busy: null } : { busy: null, issue: issueFromError(snapRes) });
    } catch {
      if (!this.disposed) this.emit({ busy: null, issue: { kind: "transport", code: "transport" } });
    }
  }

  async apply(): Promise<void> {
    const { snapshot, editor } = this.state;
    if (snapshot === null || editor === null || editor.revision === null || this.state.dirty || this.disposed) return;
    this.emit({ busy: "apply", issue: null, notice: null });
    try {
      const res = await this.remote.select({
        id: editor.id,
        expectedRevision: editor.revision,
        expectedSelectionRevision: snapshot.selectionRevision,
      });
      if (this.disposed) return;
      if (!res.ok) {
        this.emit({ busy: null, issue: issueFromError(res) });
        return;
      }
      this.emit({
        snapshot: res.value,
        busy: null,
        issue: null,
        notice: { key: "applied", id: editor.id },
      });
    } catch {
      if (!this.disposed) this.emit({ busy: null, issue: { kind: "transport", code: "transport" } });
    }
  }

  async clearDefault(): Promise<void> {
    const { snapshot } = this.state;
    if (snapshot === null || this.disposed) return;
    this.emit({ busy: "clear", issue: null, notice: null });
    try {
      const res = await this.remote.select({
        id: null,
        expectedSelectionRevision: snapshot.selectionRevision,
      });
      if (this.disposed) return;
      if (!res.ok) {
        this.emit({ busy: null, issue: issueFromError(res) });
        return;
      }
      this.emit({
        snapshot: res.value,
        busy: null,
        issue: null,
        notice: { key: "cleared" },
      });
    } catch {
      if (!this.disposed) this.emit({ busy: null, issue: { kind: "transport", code: "transport" } });
    }
  }

  async remove(id: string): Promise<void> {
    const { snapshot, editor } = this.state;
    if (snapshot === null || this.disposed) return;
    const summary = snapshot.profiles.find(p => p.id === id);
    const expectedRevision = editor?.id === id && editor.revision !== null ? editor.revision : summary?.revision;
    if (expectedRevision === null || expectedRevision === undefined) return;
    this.emit({ busy: "delete", issue: null, notice: null });
    try {
      const res = await this.remote.delete({ id, expectedRevision });
      if (this.disposed) return;
      if (!res.ok) {
        this.emit({ busy: null, issue: issueFromError(res) });
        return;
      }
      const nextSnap = res.value;
      const closedEditor = editor?.id === id;
      this.emit({
        snapshot: nextSnap,
        ...(closedEditor ? { editor: null, dirty: false } : {}),
        busy: null,
        issue: null,
        notice: { key: "deleted", id },
      });
      if (closedEditor && nextSnap.profiles.length > 0) {
        await this.loadEditor(nextSnap.selectedId ?? nextSnap.profiles[0]!.id);
      }
    } catch {
      if (!this.disposed) this.emit({ busy: null, issue: { kind: "transport", code: "transport" } });
    }
  }

  discard(): void {
    const editor = this.state.editor;
    if (editor === null) return;
    if (editor.revision === null) {
      this.emit({ editor: null, dirty: false, pendingEditor: null, issue: null, notice: null });
      return;
    }
    this.emit({
      editor: { ...editor, content: this.baseContent },
      dirty: false,
      pendingEditor: null,
      issue: null,
      notice: null,
    });
  }

  async discardAndOpen(): Promise<void> {
    const target = this.state.pendingEditor;
    if (target === null) return;
    if (target === NEW_EDITOR) {
      this.openNewDraft();
      return;
    }
    await this.loadEditor(target);
  }

  cancelDiscard(): void {
    this.emit({ pendingEditor: null });
  }

  dispose(): void {
    this.disposed = true;
    this.stopConnection?.();
    this.stopConnection = null;
    this.listeners.clear();
  }
}
