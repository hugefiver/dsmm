import type { PtcToolRegistry } from "@deepseek-ai/dsh-tool-registry-ptc";
import type { ToolDefinition, ToolExecution } from "@deepseek-ai/dsh-tools";

export const stockWrappers = new WeakMap<ToolDefinition["execute"], (controller: object, definition: ToolDefinition, body: ToolDefinition["execute"]) => boolean>();
export const ptcExecutionChecks = new WeakMap<Readonly<ToolExecution>, () => boolean>();

export const ptcRoots = new WeakMap<ToolDefinition, PtcToolRegistry>();

/** A host may add resolveHost, but a different body is a different capability. */
export function ptcRoot(entry: ToolDefinition): PtcToolRegistry | undefined {
  while (entry.origin && entry.origin.name === entry.name && entry.origin.host === entry.host
    && entry.origin.execute === entry.execute) entry = entry.origin;
  return ptcRoots.get(entry);
}
