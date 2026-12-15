import type { Context } from "@deepseek-ai/cordis";
import type { ISessions, SessionEventLikeEntry, SessionEventSource } from "@deepseek-ai/dsh-api-session-controller/client";
import type { HostObservable } from "@deepseek-ai/dsh-client-ui-slots";
import type { SessionId } from "@deepseek-ai/dsh-session/types";

interface ParentToolCallSpan {
  readonly seq: number;
  readonly time: number;
  readonly name: string;
  readonly resultSeq?: number;
}
export interface ParentCallWindowIndex {
  readonly callsById: ReadonlyMap<string, readonly ParentToolCallSpan[]>;
  readonly catalogSeqByChildId: ReadonlyMap<string, number | null>;
}
const empty: ParentCallWindowIndex = { callsById: new Map(), catalogSeqByChildId: new Map() };
const unbound = { getSnapshot: () => empty, subscribe: () => () => {} };

function indexEntries(entries: readonly SessionEventLikeEntry[], previous?: ParentCallWindowIndex): ParentCallWindowIndex {
  const calls = new Map(previous?.callsById), catalog = new Map(previous?.catalogSeqByChildId);
  for (const entry of entries) {
    if (entry.type !== "event") continue;
    const event = entry.event;
    if (event.type === "tool/call") {
      const { callId, name } = event.data;
      if (name === "dsmm_category" || name === "dsmm_role") {
        calls.set(callId, [...calls.get(callId) ?? [], { seq: event.seq, time: event.time, name }]);
      }
    } else if (event.type === "tool/result") {
      const id = event.data.message.toolCallId, spans = calls.get(id);
      if (spans && event.sourceEventSeqs?.length === 1) {
        const seq = event.sourceEventSeqs[0];
        calls.set(id, spans.map(span => span.seq === seq ? { ...span, resultSeq: event.seq } : span));
      }
    } else if (event.type === "subagent/catalog") {
      const { childId } = event.data;
      catalog.set(childId, catalog.has(childId) ? null : event.seq);
    }
  }
  return { callsById: calls, catalogSeqByChildId: catalog };
}

// Share the binding's event window across cards. Assistant token deltas don't change call identity.
function callWindow(source: SessionEventSource): HostObservable<ParentCallWindowIndex> {
  let revision: number | undefined, index: ParentCallWindowIndex;
  return {
    subscribe: listener => source.subscribe(listener),
    getSnapshot() {
      const window = source.getSnapshot();
      if (revision === window.revision) return index;
      const { change } = window;
      if (revision === undefined || revision + 1 !== window.revision || change.kind === "replace" || change.kind === "prepend") {
        index = indexEntries(window.entries);
      } else if (change.kind === "append" && change.entries.some(entry => entry.type === "event"
        && ["tool/call", "tool/result", "subagent/catalog"].includes(entry.event.type))) {
        index = indexEntries(change.entries, index);
      }
      revision = window.revision;
      return index;
    },
  };
}

export function parentCallWindowSource(ctx: Context): (id: SessionId) => HostObservable<ParentCallWindowIndex> {
  const windows = new WeakMap<SessionEventSource, HostObservable<ParentCallWindowIndex>>();
  let sessions: ISessions | undefined;
  void ctx.inject(["sessions"], scope => {
    sessions = scope.get("sessions") as unknown as ISessions;
    scope.effect(() => () => { sessions = undefined; });
  });
  return id => {
    const source = sessions?.binding(id)?.eventSource;
    if (!source) return unbound;
    let window = windows.get(source);
    if (!window) { window = callWindow(source); windows.set(source, window); }
    return window;
  };
}

export function resolveRoleCallSpan(index: ParentCallWindowIndex, callId: string, toolName: string, childId: string, cardTime: number | undefined) {
  const catalog = index.catalogSeqByChildId.get(childId);
  const calls = index.callsById.get(callId);
  if (catalog == null || !calls) return undefined;
  const matches = calls.filter(call => call.name === toolName && call.seq < catalog && (call.resultSeq === undefined || catalog < call.resultSeq));
  if (matches.length !== 1 || matches[0].time !== cardTime) return undefined;
  return calls.some(call => call !== matches[0] && call.name === toolName && call.time === cardTime) ? undefined : matches[0];
}

// An interruption projected from an earlier closed step precedes this call; a real result cannot.
export function isSyntheticStaleInterrupted(result: { seq: number; error?: { code?: string }; meta?: unknown }, callSeq: number): boolean {
  return result.error?.code === "interrupted" && result.meta === undefined && !Number.isInteger(result.seq) && result.seq < callSeq;
}
