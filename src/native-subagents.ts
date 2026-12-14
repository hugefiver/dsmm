import type { Agent } from "@deepseek-ai/dsh-agent";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type { SubagentActivation, SubagentActivationSpec, SubagentCatalogEntry, SubagentDescendantListEntry, SubagentInterruptReceipt, SubagentPromptReceipt, SubagentPromptRequest, SubagentRuntime } from "@deepseek-ai/dsh-subagent";

const childOrdinals = new WeakMap<Agent, number>();

export function supportsNativeNames(runtime: SubagentRuntime): boolean {
  return "namesOf" in runtime && typeof runtime.namesOf === "function" && "resolveName" in runtime && typeof runtime.resolveName === "function";
}

/** Start through the Host's flat activation contract, retaining the reserved child id. */
export async function startNativeActivation(runtime: SubagentRuntime, spec: SubagentActivationSpec, naming?: { role: string; name?: string }): Promise<SubagentActivation> {
  if (!naming) return runtime.startActivation(spec);
  if (naming.name !== undefined) return runtime.startActivation({ ...spec, name: naming.name });
  const parent = spec.parent;
  for (;;) {
    spec.signal.throwIfAborted();
    const ordinal = (childOrdinals.get(parent) ?? parent.session.snapshotEvents().slice(parent.session.inheritedEventCount).filter(event => event.type === "subagent/catalog").length) + 1;
    childOrdinals.set(parent, ordinal);
    try { return await runtime.startActivation({ ...spec, name: `${naming.role}-${ordinal}` }); }
    catch (error) {
      // Only a rejected name reservation precedes child startup; never replay an ambiguous start.
      if (!(error instanceof Error && "code" in error && error.code === "DUPLICATE_AGENT_NAME")) throw error;
    }
  }
}

export type NativeChildEntry = Pick<SubagentCatalogEntry, "id" | "mode"> & { readonly label?: string };
type ChildDiscovery = {
  listChildren?(parentId: SessionId, signal?: AbortSignal): Promise<NativeChildEntry[]>;
  listDescendants(parentId: SessionId, signal?: AbortSignal): Promise<SubagentDescendantListEntry[]>;
};

/** Discover direct catalog membership without loading or resuming a child. */
export async function listNativeChildren(runtime: ChildDiscovery, parentId: SessionId, signal?: AbortSignal): Promise<NativeChildEntry[]> {
  if (typeof runtime.listChildren === "function") return runtime.listChildren(parentId, signal);
  const descendants = await runtime.listDescendants(parentId, signal);
  return descendants.filter(row => row.parentId === parentId).map(row => row.kind === "diagnostic"
    ? { id: row.id, mode: "unknown" as const }
    : { id: row.id, mode: row.mode, ...row.label === undefined ? {} : { label: row.label } });
}

type AddressedPromptRequest = SubagentPromptRequest & {
  readonly parentSessionId: string;
  readonly mode: "continuable";
};

/** Transport an already-authorized direct-child prompt through the Host's control contract. */
export function promptNativeChild(runtime: SubagentRuntime, request: AddressedPromptRequest, signal: AbortSignal): Promise<SubagentPromptReceipt> {
  const { parentSessionId: _parent, mode: _mode, ...prompt } = request;
  return runtime.prompt(prompt, signal);
}

/** Caller-side catalog and exact-parent checks remain authoritative for this interrupt. */
export function interruptNativeChild(runtime: SubagentRuntime, childId: SessionId, caller: Agent): SubagentInterruptReceipt {
  runtime.interrupt(childId, { kind: "ancestor", agent: caller });
  return { accepted: true };
}
