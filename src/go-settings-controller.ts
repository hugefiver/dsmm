import { createRequire } from "node:module";
import { join } from "node:path";
import { Context, symbols, type Fiber } from "@deepseek-ai/cordis";
import { SettingsController } from "@deepseek-ai/dsh-api-settings-controller";
import type { SettingsDescribeValue, SettingsNamespaceView, SettingsPathOpView } from "@deepseek-ai/dsh-settings/types";
import { RemoteError, type PeerScope } from "@deepseek-ai/dsh-typert-protocol";
import { editGlobalConfig, parseGlobalConfig, type DsmmDeploymentConfig } from "./deployment-config.js";
import { permissionConfigEditorFacade, type PermissionConfigEditor } from "./deployment-permission-rules.js";
import { checkGoEdits, goSettingsForm } from "./go-settings-form.js";
import { scopeOf } from "./native-scope.js";
import { resolveDeployment, validateNativeConfig } from "./settings.js";

const sdk = createRequire(import.meta.resolve("@deepseek-ai/dsh-agent-preset-registry"));
const { PROFILE_PATCH_FILENAME, loadOptionalPatches }: {
  PROFILE_PATCH_FILENAME: string;
  loadOptionalPatches(bin: string, path: string): { id?: string; name?: string; insert?: unknown }[] | undefined;
} = sdk("@deepseek-ai/dsh-app-boot");

type JsonRecord = Parameters<SettingsController["update"]>[1];

// Augment the defining module, not the RC4 barrel re-export.
declare module "@deepseek-ai/dsh-typert-protocol/types" {
  interface RemoteErrorDetailsMap {
    "settings/rejected": { readonly ns: string };
    "settings/conflict": { readonly ns: string; readonly expected: number; readonly actual: number };
  }
}

interface Binding {
  peer: PeerScope;
  deployment: DsmmDeploymentConfig;
  connection: object;
  settings: object;
  fiber: Fiber;
}
interface Baseline extends Binding {
  revision: number;
  nativeRevision: number;
  globalRevision: string;
  hostDepth?: number;
}

function original<T extends object>(value: T): T {
  return (Reflect.get(value, symbols.original) ?? value) as T;
}

function rejected(ns: string): never {
  throw new RemoteError("settings/rejected", "DSMM settings are unavailable or the edit is not permitted.", { ns });
}

function conflict(ns: string, expected: number | undefined, actual: number): never {
  throw new RemoteError("settings/conflict", "DSMM settings changed. Refresh before editing.", { ns, expected: expected ?? -1, actual });
}

// The relay creates a native Peer under its carrier injection, not a DeviceHub login.
// Classify the origin before checking authority so revocation cannot fall through to a profile write.
function relayCaller(ctx: Context): PeerScope | undefined {
  const peer = ctx.invocation?.peer;
  if (peer?.ctx.fiber.entry?.options.name === "ds-harness-remote") return peer;
}

function authorize(ctx: Context, peer: PeerScope, ns: string, owner: Fiber): Binding {
  const creator = peer.ctx.fiber.parent.fiber;
  const plugin = creator.parent.fiber;
  const entry = plugin.entry;
  const loader = ctx.get("loader");
  const connection = ctx.get("connection");
  const settings = ctx.get("settings");
  const deployment = ctx.get("dsmmDeploymentConfig");
  const fiber = deployment?.nativeEntry?.fiber;
  if (!entry || entry.options.name !== "ds-harness-remote" || entry.fiber?.ctx !== plugin.ctx || creator.entry !== entry
    || !loader || ![...loader.entries()].includes(entry)
    || plugin.runtime?.callback !== (entry.moduleNamespace as { apply?: unknown })?.apply
    || creator.state !== 2 || plugin.state !== 2 || owner.state !== 2 || ctx.invocation?.signal.aborted
    || scopeOf(peer.ctx) !== peer || peer.ctx[Context.root] !== ctx[Context.root]
    || peer.principal.kind !== "owner" || peer.interactions !== "answer" || peer.signal.aborted
    || !connection || connection.allowsRemoteAuthorities !== false || !settings?.writable
    || ctx.get("webServer")?.host !== "127.0.0.1" || !deployment || fiber?.state !== 2
    || deployment.nativeEntry?.options.id !== ns) return rejected(ns);
  for (const key of ["connection", "settings", "typertGateway"] as const) {
    const service = creator.ctx.get(key);
    const current = ctx.get(key);
    if (!(key in creator.inject) || !service || !current || original(service) !== original(current)) return rejected(ns);
  }
  return { peer, deployment: original(deployment), connection: original(connection), settings: original(settings), fiber };
}

function sameBinding(a: Binding, b: Binding) {
  return a.peer === b.peer && a.fiber === b.fiber && a.deployment === b.deployment && a.connection === b.connection && a.settings === b.settings;
}

/** Opt-in cold-start replacement. Only the DSMM namespace on a relay connection has two layers. */
export default class GoSettingsController extends SettingsController {
  private readonly owner = this.ctx.fiber;
  private readonly reads = new WeakMap<PeerScope, Baseline>();
  private readonly clock = { revision: Date.now() };

  private project(binding: Binding, row: SettingsNamespaceView): SettingsNamespaceView {
    const file = binding.deployment.store.read();
    const hostDepth = this.ctx.get("subagents")?.resolveMaxDepth();
    const previous = this.reads.get(binding.peer);
    const revision = previous && sameBinding(previous, binding) && previous.nativeRevision === row.revision && previous.globalRevision === file.revision && previous.hostDepth === hostDepth
      ? previous.revision : ++this.clock.revision;
    const view = goSettingsForm(row, parseGlobalConfig(file.content), revision, hostDepth);
    this.reads.set(binding.peer, { ...binding, revision, nativeRevision: row.revision, globalRevision: file.revision, hostDepth });
    return view;
  }

  override describe(): SettingsDescribeValue {
    const response = super.describe();
    const peer = relayCaller(this.ctx);
    const ns = this.ctx.get("dsmmDeploymentConfig")?.nativeEntry?.options.id;
    if (!peer || !ns) return response;
    response.namespaces = response.namespaces.flatMap(row => {
      if (row.ns !== ns) return row;
      try { return this.project(authorize(this.ctx, peer, ns, this.owner), row); }
      catch { this.reads.delete(peer); return []; }
    });
    return response;
  }

  private target(ns: string) {
    const peer = relayCaller(this.ctx);
    if (peer && ns === this.ctx.get("dsmmDeploymentConfig")?.nativeEntry?.options.id) return peer;
  }

  override async update(ns: string, patch: JsonRecord, expectedRevision: number | undefined) {
    if (this.target(ns)) return rejected(ns);
    return super.update(ns, patch, expectedRevision);
  }

  override async replace(ns: string, section: JsonRecord, expectedRevision: number | undefined) {
    if (this.target(ns)) return rejected(ns);
    return super.replace(ns, section, expectedRevision);
  }

  override async mutate(ns: string, ops: SettingsPathOpView[], expectedRevision: number | undefined): Promise<SettingsNamespaceView> {
    const peer = this.target(ns);
    if (!peer) return super.mutate(ns, ops, expectedRevision);
    const binding = authorize(this.ctx, peer, ns, this.owner);
    const previous = this.reads.get(peer);
    if (!previous || !sameBinding(previous, binding) || expectedRevision !== previous.revision) {
      return conflict(ns, expectedRevision, previous?.revision ?? this.clock.revision);
    }
    const currentRow = () => super.describe().namespaces.find(row => row.ns === ns) ?? rejected(ns);
    const assertCurrent = () => {
      if (!sameBinding(binding, authorize(this.ctx, peer, ns, this.owner))) rejected(ns);
      const row = currentRow();
      if (row.revision !== previous.nativeRevision || this.ctx.get("subagents")?.resolveMaxDepth() !== previous.hostDepth) {
        conflict(ns, expectedRevision, ++this.clock.revision);
      }
      return row;
    };
    try {
      const { layer, edits } = checkGoEdits(ops);
      const { deployment } = binding;
      if (layer === "global") {
        await deployment.saveGlobal({ edits, expectedRevision: previous.globalRevision }, assertCurrent);
      } else {
        const entry = deployment.nativeEntry!;
        const editor: PermissionConfigEditor | undefined = this.ctx.get("configEditor");
        if (!editor) return rejected(ns);
        // Check inside ConfigEditor's serialized change, after any queued writes and reloads.
        await permissionConfigEditorFacade(editor).edit(entry, (current, inherited) => {
          assertCurrent();
          const file = deployment.store.read();
          if (file.revision !== previous.globalRevision) return conflict(ns, expectedRevision, ++this.clock.revision);
          // RC4 edits the Home patch instead of the profile if it already overrides this entry.
          const home = loadOptionalPatches("dsh", join(deployment.home, PROFILE_PATCH_FILENAME));
          if (home?.some(p => p.id === ns && !p.insert && (!p.name || p.name === entry.options.name) && Object.hasOwn(p, "config"))) {
            return rejected(ns);
          }
          const resolved = edits.map(edit => {
            if (edit.op === "set") return edit;
            const value = edit.path.reduce<unknown>((obj, key) => obj && typeof obj === "object" ? Reflect.get(obj, key) : undefined, inherited);
            return value === undefined ? edit : { op: "set" as const, path: edit.path, value };
          });
          const next = editGlobalConfig(validateNativeConfig(current), resolved);
          resolveDeployment(parseGlobalConfig(file.content), next);
          return { ...next };
        });
      }
      if (!sameBinding(binding, authorize(this.ctx, peer, ns, this.owner))) return rejected(ns);
      return this.project(binding, currentRow());
    } catch (error) {
      if (error instanceof RemoteError && error.code === "settings/conflict") throw error;
      if (error instanceof Error && "code" in error && error.code === "conflict") return conflict(ns, expectedRevision, ++this.clock.revision);
      return rejected(ns);
    }
  }
}
