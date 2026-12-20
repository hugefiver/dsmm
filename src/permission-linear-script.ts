import { literalCommand } from "./permission-native-command.js";
import type { PermissionShellIdentity } from "./permission-shell.js";

export interface LinearScriptComponent {
  readonly start: number;
  readonly end: number;
  readonly command: string;
  readonly words: readonly string[];
}

/** Splits only the finite separators understood by the shared shell lexer. */
export function parseLinearScript(command: string, dialect: PermissionShellIdentity["dialect"]): readonly LinearScriptComponent[] | undefined {
  if (!command || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2018-\u201f]/u.test(command)) return undefined;
  const components: LinearScriptComponent[] = [];
  let quote: "unquoted" | "single" | "double" = "unquoted";
  let rawStart = -1, rawEnd = -1, normalized = "", hadContinuation = false, pendingBinary = false;
  const flush = (): boolean => {
    if (rawStart < 0) return false;
    const raw = command.slice(rawStart, rawEnd);
    const words = literalCommand(normalized, dialect, "simple");
    if (words === undefined || raw.length === 0) return false;
    components.push(Object.freeze({ start: rawStart, end: rawEnd, command: raw, words }));
    rawStart = -1; rawEnd = -1; normalized = ""; pendingBinary = false;
    return true;
  };
  const append = (index: number, char: string): void => {
    if (rawStart < 0) rawStart = index;
    rawEnd = index + 1;
    normalized += char;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote === "single") {
      if (char === "\r" || char === "\n") return undefined;
      append(index, char);
      if (char === "'" && dialect === "powershell" && command[index + 1] === "'") { append(index + 1, "'"); index += 1; continue; }
      if (char === "'") quote = "unquoted";
      continue;
    }
    if (quote === "double") {
      if (char === "\r" || char === "\n") return undefined;
      append(index, char);
      if (char === '"') quote = "unquoted";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char === "'" ? "single" : "double";
      append(index, char); continue;
    }
    if (dialect === "posix" && char === "\\" && command[index + 1] === "\n") {
      if (rawStart < 0) return undefined;
      hadContinuation = true; rawEnd = index + 2; index += 1; continue;
    }
    if (dialect === "powershell" && char === "`" && (command[index + 1] === "\n" || command[index + 1] === "\r" && command[index + 2] === "\n")) {
      if (rawStart < 0 || !/[ \t]$/u.test(normalized)) return undefined;
      hadContinuation = true;
      const step = command[index + 1] === "\r" ? 2 : 1;
      rawEnd = index + step + 1; index += step; continue;
    }
    if (char === " " || char === "\t") {
      if (rawStart >= 0) normalized += char;
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && command[index + 1] === "\n") index += 1;
      if (rawStart >= 0 && !flush()) return undefined;
      continue;
    }
    if (/\s/u.test(char)) return undefined;
    if (char === ";") {
      if (!flush()) return undefined;
      continue;
    }
    if (char === "&") {
      if (command[index + 1] !== "&" || !flush()) return undefined;
      pendingBinary = true; index += 1; continue;
    }
    if (char === "|") {
      if (!flush()) return undefined;
      if (command[index + 1] === "|") index += 1;
      pendingBinary = true; continue;
    }
    append(index, char);
  }
  if (quote !== "unquoted") return undefined;
  if (rawStart >= 0 && !flush()) return undefined;
  if (pendingBinary) return undefined;
  if (components.length === 0 || components.length < 2 && !hadContinuation) return undefined;
  return Object.freeze(components);
}
