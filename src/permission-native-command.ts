import { isAbsolute, normalize, parse, resolve } from "node:path";
import { matchCommandPattern, parseCommandPattern, parseNativeCommands } from "./permission-settings.js";
import type { NativeCommandEntry, NativeCommandsSettings } from "./permission-settings.js";
import type { PermissionShellIdentity } from "./permission-shell.js";
import { PermissionRefusal } from "./permission-errors.js";

export function parseHostNativeCommands(input: unknown = {}): NativeCommandsSettings {
  const settings = parseNativeCommands(input);
  return Object.freeze({ enabled: settings.enabled, entries: Object.freeze(settings.entries.map(entry => {
    if (typeof entry === "string") return entry;
    const cwd = entry.match.workingDirectory;
    if (!isAbsolute(cwd) || process.platform === "win32" && parse(normalize(cwd)).root.length === 1) throw new PermissionRefusal("validation");
    return Object.freeze({ ...entry, match: Object.freeze({ ...entry.match, workingDirectory: normalize(cwd) }) });
  })) });
}

/** Converts one static single-command string into argv without modeling shell expansion. */
const shellKeywords = new Set([".", "!", "if", "then", "else", "elif", "fi", "for", "while", "until", "case", "esac", "in", "do", "done", "function", "time"]);
const powershellKeywords = new Set(["return", "throw", "exit", "foreach", "configuration"]);
const legacyWrappers = /^(?:eval|exec|invoke-expression|iex|cmd(?:\.exe)?|pwsh(?:\.exe)?|powershell(?:\.exe)?|bash|sh|zsh|env|sudo|node(?:\.exe)?|python[\d.]*(?:\.exe)?)$/iu;
export function literalCommand(command: string, dialect: PermissionShellIdentity["dialect"], mode: "legacy" | "simple" = "legacy"): readonly string[] | undefined {
  if (!command || /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2018-\u201f]/u.test(command) || command.includes("--%")) return undefined;
  const words: string[] = [];
  let word = "", started = false, sawPlain = false, sawQuote = false;
  let quote: "unquoted" | "single" | "double" = "unquoted";
  const finish = (): void => {
    if (!started) return;
    words.push(word); word = ""; started = false; sawPlain = false; sawQuote = false;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote === "single") {
      if (char === "'" && dialect === "powershell" && command[index + 1] === "'") { word += "'"; index += 1; continue; }
      if (char === "'") { quote = "unquoted"; continue; }
      if (dialect === "powershell" && mode === "legacy" && char === '"') return undefined;
      word += char; continue;
    }
    if (quote === "double") {
      if (char === '"') {
        if (dialect === "powershell" && command[index + 1] === '"') return undefined;
        quote = "unquoted"; continue;
      }
      if (char === "$" && (command[index + 1] === "(" || command[index + 1] === "{" || /[A-Za-z_]/u.test(command[index + 1] ?? ""))) return undefined;
      if (char === "`") return undefined;
      if (dialect === "posix" && char === "\\") {
        const next = command[index + 1];
        if (next === undefined || ["$", "`", '"', "\\"].includes(next)) return undefined;
        word += char; continue;
      }
      word += char; continue;
    }
    if (char === " " || char === "\t") { finish(); continue; }
    if (/\s/u.test(char)) return undefined;
    if (char === "'" || char === '"') {
      if (dialect === "powershell" && (sawPlain || sawQuote || words.length === 0)) return undefined;
      quote = char === "'" ? "single" : "double"; started = true; sawQuote = true; continue;
    }
    if (dialect === "powershell" && sawQuote) return undefined;
    if (";|&<>(){}[]*?`#~$".includes(char)) return undefined;
    if (dialect === "posix" && char === "\\") return undefined;
    if (dialect === "powershell" && (char === "@" || char === ",")) return undefined;
    sawPlain = true; started = true; word += char;
  }
  if (quote !== "unquoted") return undefined;
  finish();
  if (!words.length || words[0] === "" || words[0]!.includes("=")) return undefined;
  const first = words[0]!, lowered = first.toLowerCase();
  if (shellKeywords.has(dialect === "powershell" ? lowered : first)) return undefined;
  if (dialect === "powershell" && (powershellKeywords.has(lowered) || /^(?:[\d+\-]|\.\d)/u.test(first))) return undefined;
  if (mode === "legacy" && legacyWrappers.test(first)) return undefined;
  return Object.freeze(words);
}

export function nativeCommandMatch(settings: NativeCommandsSettings, tool: "bash" | "pwsh", identity: PermissionShellIdentity, args: unknown, workspace: string): NativeCommandEntry | "ambiguous" | undefined {
  const matches = nativeCommandMatches(settings, tool, identity, args, workspace);
  return matches === "ambiguous" ? matches : matches.find(entry => entry.mode === "ask") ?? matches[0];
}
export function nativeCommandMatches(settings: NativeCommandsSettings, tool: "bash" | "pwsh", identity: PermissionShellIdentity, args: unknown, workspace: string): readonly NativeCommandEntry[] | "ambiguous" {
  if (!settings.enabled || args === null || typeof args !== "object") return [];
  const command = Reflect.get(args, identity.commandField), modelCwd = identity.cwdField === undefined ? undefined : Reflect.get(args, identity.cwdField);
  if (typeof command !== "string" || !isAbsolute(workspace) || modelCwd !== undefined && typeof modelCwd !== "string") return [];
  const cwd = normalize(modelCwd === undefined ? workspace : resolve(workspace, modelCwd));
  const words = literalCommand(command, identity.dialect);
  if (words === undefined) return [];
  const matches = parseHostNativeCommands(settings).entries.filter((entry): entry is NativeCommandEntry => {
    if (typeof entry === "string") return false;
    const match = entry.match;
    if (match.tool !== tool || normalize(match.workingDirectory) !== cwd) return false;
    return matchCommandPattern(parseCommandPattern(match.commandPattern), words, identity.dialect);
  });
  if (new Set(matches.map(entry => entry.sandboxMode)).size > 1) return "ambiguous";
  return matches;
}

export function simpleShellDialect(name: string): PermissionShellIdentity["dialect"] | undefined {
  const lower = name.toLowerCase();
  return ["bash", "sh", "zsh"].includes(lower) ? "posix" : ["pwsh", "powershell"].includes(lower) ? "powershell" : undefined;
}
export function simpleShellCommand(args: unknown): string | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  for (const field of ["command", "cmd", "script"]) {
    const value: unknown = Reflect.get(args, field);
    if (typeof value === "string") return value;
  }
  return undefined;
}
export function simpleCommandMatch(settings: NativeCommandsSettings, command: string, dialect: PermissionShellIdentity["dialect"]): boolean {
  if (!settings.enabled) return false;
  const words = literalCommand(command, dialect, "simple");
  return words !== undefined && simpleCommandWordsMatch(settings, words, dialect);
}
export function simpleCommandWordsMatch(settings: NativeCommandsSettings, words: readonly string[], dialect: PermissionShellIdentity["dialect"]): boolean {
  if (!settings.enabled) return false;
  return settings.entries.some(entry => typeof entry === "string" && matchCommandPattern(parseCommandPattern(entry), words, dialect));
}
