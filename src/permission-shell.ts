import { evaluateCommandSegment, parseShellCommand, segmentHasRedirection, shellCommandHasDynamicSyntax } from "./shell-command.js";
import type { ShellDialect } from "./shell-command.js";
import { isAbsolute, resolve } from "node:path";
import type { ToolExecution } from "@deepseek-ai/dsh-tools";

export type PermissionReadExecutable = "git" | "echo" | "printf" | "pwd" | "ls" | "cat" | "head" | "tail" | "wc" | "rg" | "grep"
  | "write-output" | "get-location" | "get-childitem" | "get-content";
export interface PermissionShellReadCapability {
  readonly signal: AbortSignal;
  resolveExecutable(token: string, workingDirectory: string, execution?: Readonly<ToolExecution>): PermissionReadExecutable | undefined;
  assertCurrent(execution: Readonly<ToolExecution>): void;
}
export interface PermissionShellIdentity {
  readonly executable: string;
  readonly dialect: ShellDialect;
  readonly commandField: string;
  readonly cwdField?: string;
  readonly readCapability?: PermissionShellReadCapability;
}
export type PermissionEffect = "read" | "local-write" | "external-write" | "destructive" | "unknown";
export interface PermissionOperation {
  readonly effect: PermissionEffect;
  readonly operations: readonly string[];
  readonly rememberable: boolean;
  readonly executable: string;
  readonly command: string;
  readonly workingDirectory: string;
}
const reads = new Set<PermissionReadExecutable>(["echo", "printf", "pwd", "ls", "cat", "head", "tail", "wc", "rg", "grep", "write-output", "get-location", "get-childitem", "get-content"]);
const localWrites = new Set(["mkdir", "touch", "cp", "mv", "tee", "new-item", "set-content", "add-content", "copy-item", "move-item"]);
const destroys = new Set(["rm", "rmdir", "del", "erase", "remove-item", "format-volume"]);
const rank: Record<PermissionEffect, number> = { read: 0, "local-write": 1, "external-write": 2, destructive: 3, unknown: 4 };
const base = (name: string) => name.replace(/^.*[\\/]/u, "").replace(/\.exe$/iu, "").toLowerCase();

export function classifyPermissionShell(identity: PermissionShellIdentity, args: unknown, cwd: string, execution?: Readonly<ToolExecution>): PermissionOperation {
  const row = typeof args === "object" && args !== null && !Array.isArray(args) ? args as Record<string, unknown> : {};
  const command = typeof row[identity.commandField] === "string" ? row[identity.commandField] as string : "";
  const explicitCwd = identity.cwdField !== undefined && typeof row[identity.cwdField] === "string" ? row[identity.cwdField] as string : undefined;
  const workingDirectory = explicitCwd === undefined ? cwd : cwd !== "" && !isAbsolute(explicitCwd) ? resolve(cwd, explicitCwd) : explicitCwd;
  let effect: PermissionEffect = "read";
  const operations: string[] = [];
  const unsupportedQuotes = identity.dialect === "powershell" && /[\u2018-\u201f]/u.test(command);
  const dynamic = unsupportedQuotes || command === "" || shellCommandHasDynamicSyntax(command, identity.dialect);
  for (const segment of parseShellCommand(command, identity.dialect)) {
    const token = segment.words[0] ?? "";
    const trusted = identity.readCapability?.signal.aborted === false ? identity.readCapability.resolveExecutable(token, workingDirectory, execution) : undefined;
    const name = trusted ?? base(token);
    let next: PermissionEffect = "unknown", operation = name;
    if (name === "git") {
      const evaluated = evaluateCommandSegment(segment, identity.dialect);
      const item = evaluated[0];
      const commandName = item?.path[0];
      operation = `git:${item?.path.join(" ") ?? "unknown"}`;
      const risk = item?.risk;
      if (risk === "high-risk") next = "destructive";
      else if (risk === "write") next = commandName === "push" ? "external-write" : "local-write";
      else if (risk === "read" && trusted === "git") next = "read";
    } else if (reads.has(name as PermissionReadExecutable) && trusted !== undefined) next = "read";
    else if (reads.has(name as PermissionReadExecutable)) next = "unknown";
    else if (localWrites.has(name)) next = "local-write";
    else if (destroys.has(name)) next = "destructive";
    if (/[\\/]/u.test(token) && trusted === undefined) next = "unknown";
    if (segmentHasRedirection(segment) && rank[next] < rank["local-write"]) next = "local-write";
    if (rank[next] > rank[effect]) effect = next;
    operations.push(operation);
  }
  if (dynamic || operations.length === 0) effect = "unknown";
  return Object.freeze({ effect, operations: Object.freeze(operations), rememberable: effect !== "unknown" && workingDirectory !== "", executable: identity.executable, command, workingDirectory });
}

export interface PermissionShellReadPaths { readonly workingDirectory: string; readonly paths: readonly string[] }
export function parsePermissionShellReadPaths(identity: PermissionShellIdentity, args: unknown, cwd: string, execution?: Readonly<ToolExecution>): PermissionShellReadPaths | undefined {
  const operation = classifyPermissionShell(identity, args, cwd, execution);
  if (operation.effect !== "read" || operation.workingDirectory === "" || identity.readCapability === undefined) return undefined;
  if (/[|<>]/u.test(operation.command)) return undefined;
  const paths: string[] = [];
  for (const segment of parseShellCommand(operation.command, identity.dialect)) {
    if (segment.tokens.some(token => token.kind === "operator" && ![";", "&&"].includes(token.value))) return undefined;
    const command = identity.readCapability.resolveExecutable(segment.words[0] ?? "", operation.workingDirectory, execution);
    if (command === undefined || command === "git") return undefined;
    if (["echo", "printf", "pwd", "write-output", "get-location"].includes(command)) continue;
    const operands: string[] = [];
    let options = true;
    for (const word of segment.words.slice(1)) {
      if (word === "--" && options) { options = false; continue; }
      if (options && word.startsWith("-")) continue;
      operands.push(word);
    }
    if (command === "rg" || command === "grep") {
      if (command === "rg" && segment.words.some(word => word === "--pre" || word.startsWith("--pre="))) return undefined;
      if (!(command === "rg" && segment.words.includes("--files"))) { if (operands.length === 0) return undefined; operands.shift(); }
      if (operands.length === 0) operands.push(".");
    } else if (["ls", "get-childitem"].includes(command) && operands.length === 0) operands.push(".");
    else if (operands.length === 0) return undefined;
    if (operands.some(path => path === "-" || /[*?\[\]]/u.test(path) || /^~(?:[\\/]|$)/u.test(path))) return undefined;
    paths.push(...operands);
  }
  return Object.freeze({ workingDirectory: operation.workingDirectory, paths: Object.freeze(paths) });
}
