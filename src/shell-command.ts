export type ShellDialect = "posix" | "powershell";

export type ShellToken =
  | { kind: "word"; value: string; quoted: boolean }
  | { kind: "operator"; value: string };

export interface ParsedShellSegment {
  readonly tokens: readonly ShellToken[];
  readonly words: readonly string[];
}

type QuoteState = "unquoted" | "single-quoted" | "double-quoted";

function lower(value: string): string { return value.toLowerCase(); }
function basename(value: string): string { return value.replace(/^.*[\\/]/u, ""); }
function executableMatches(value: string, expected: string, dialect: ShellDialect): boolean {
  const actual = basename(value), wanted = basename(expected);
  return dialect === "powershell" ? lower(actual) === lower(wanted) || lower(actual) === lower(`${wanted}.exe`)
    : actual === wanted || actual === `${wanted}.exe`;
}
function posixAssignment(value: string): boolean { return /^[A-Za-z_][A-Za-z0-9_]*=/u.test(value); }
function redirection(value: string): boolean { return /^(?:\d*[<>]|&>>?|>>?)/u.test(value); }

interface ParsedWithSpan extends ParsedShellSegment { readonly start: number; readonly end: number; }

function parseWithSpans(input: string, dialect: ShellDialect): readonly ParsedWithSpan[] {
  const result: ParsedWithSpan[] = [];
  let tokens: ShellToken[] = [], words: string[] = [], word = "", quoted = false, started = false;
  let quote: QuoteState = "unquoted", start = 0;
  const escape = dialect === "posix" ? "\\" : "`";
  const finishWord = (): void => {
    if (!started) return;
    tokens.push({ kind: "word", value: word, quoted }); words.push(word);
    word = ""; quoted = false; started = false;
  };
  const finish = (end: number): void => {
    finishWord();
    if (tokens.length > 0) result.push(Object.freeze({ tokens: Object.freeze(tokens), words: Object.freeze(words), start, end }));
    tokens = []; words = []; start = end;
  };
  const append = (value: string): void => { word += value; started = true; };
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index] ?? "";
    if (char === escape && quote !== "single-quoted") {
      const next = input[index + 1];
      if (next === "\r" && input[index + 2] === "\n") { index += 2; continue; }
      if (next === "\n") { index += 1; continue; }
      if (quote === "double-quoted" && dialect === "posix" && next !== undefined && !["$", "`", '"', "\\"].includes(next)) { append(char); continue; }
      if (next !== undefined) { append(next); index += 1; continue; }
      append(char); continue;
    }
    if (quote === "single-quoted") {
      if (char === "'" && dialect === "powershell" && input[index + 1] === "'") { append("'"); index += 1; }
      else if (char === "'") quote = "unquoted";
      else append(char);
      continue;
    }
    if (quote === "double-quoted") {
      if (char === '"') quote = "unquoted"; else append(char);
      continue;
    }
    if (char === "'") { quote = "single-quoted"; quoted = true; started = true; continue; }
    if (char === '"') { quote = "double-quoted"; quoted = true; started = true; continue; }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      finish(index + 1); start = index + 1; continue;
    }
    if (char === ";") { finish(index); start = index + 1; continue; }
    if (char === "&" && input[index + 1] === ">") {
      let op = "&>"; index += 1; if (input[index + 1] === ">") { op = "&>>"; index += 1; }
      finishWord(); tokens.push({ kind: "operator", value: op }); continue;
    }
    if (char === "&") {
      if (input[index + 1] === "&") { const separator = index; index += 1; finish(separator); start = index + 1; continue; }
      if (dialect === "powershell" && tokens.length === 0 && !started) { tokens.push({ kind: "operator", value: "&" }); continue; }
      finish(index); start = index + 1; continue;
    }
    if (char === "|") {
      const separator = index; if (input[index + 1] === "|") index += 1;
      finish(separator); start = index + 1; continue;
    }
    if (char === ">" || char === "<") {
      let op = char;
      if (input[index + 1] === char) { op += char; index += 1; }
      if (input[index + 1] === "&") { op += "&"; index += 1; }
      finishWord(); tokens.push({ kind: "operator", value: op }); continue;
    }
    if (/\s/u.test(char)) { finishWord(); continue; }
    append(char);
  }
  finish(input.length);
  return quote === "unquoted" ? result : [];
}

/** Lightweight shell lexer. It intentionally models words and command boundaries, not expansion or execution. */
export function parseShellCommand(input: string, dialect: ShellDialect): readonly ParsedShellSegment[] {
  return parseWithSpans(input, dialect).map(({ tokens, words }) => ({ tokens, words }));
}
export function parseShellCommandWithSpans(input: string, dialect: ShellDialect): readonly (ParsedShellSegment & { readonly start: number; readonly end: number })[] {
  return parseWithSpans(input, dialect);
}

export function shellCommandHasDynamicSyntax(input: string, dialect: ShellDialect): boolean {
  let quote: QuoteState = "unquoted";
  const escape = dialect === "posix" ? "\\" : "`";
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!;
    if (quote === "single-quoted") {
      if (char === "'" && dialect === "powershell" && input[index + 1] === "'") { index += 1; continue; }
      if (char === "'") quote = "unquoted";
      continue;
    }
    if (quote === "double-quoted") {
      if (char === escape && input[index + 1] !== undefined) { index += 1; continue; }
      if (char === '"') { quote = "unquoted"; continue; }
      if (char === "$") {
        const next = input[index + 1] ?? "";
        if (next === "(" || next === "{" || /[A-Za-z_]/u.test(next)) return true;
      }
      if (dialect === "posix" && char === "`") return true;
      continue;
    }
    if (char === "'") { quote = "single-quoted"; continue; }
    if (char === '"') { quote = "double-quoted"; continue; }
    if (dialect === "powershell" && (/[\u2018-\u201f]/u.test(char) || char === "@" && /[A-Za-z_]/u.test(input[index + 1] ?? ""))) return true;
    if (char === "`") return true;
    if (char === "$") {
      const next = input[index + 1] ?? "";
      if (next === "(" || next === "{" || /[A-Za-z_]/u.test(next)) return true;
    }
    if (char === "*" || char === "?" || char === "[" || char === "]" || char === "{" || char === "}" || char === "(" || char === ")") return true;
    if (dialect === "posix" && char === "\\" && input[index + 1] !== undefined) {
      if (input[index + 1] === "\r" && input[index + 2] === "\n") { index += 2; continue; }
      index += 1;
    }
  }
  return quote !== "unquoted";
}

export function segmentHasRedirection(segment: ParsedShellSegment): boolean {
  return segment.tokens.some(token => token.kind === "operator" && redirection(token.value));
}

export type CommandRisk = "read" | "write" | "high-risk" | "unknown";
export interface CommandFlags {
  readonly flags: ReadonlySet<string>;
  readonly positional: readonly string[];
}
export interface SubcommandClassification { readonly risk: CommandRisk; readonly id?: string }
export interface SubcommandRule {
  readonly path: readonly string[];
  readonly risk: CommandRisk;
  readonly id?: string;
  readonly readOnlyFlags?: readonly string[];
  readonly highRiskFlags?: readonly string[];
  readonly classify?: (args: readonly string[], flags: CommandFlags) => CommandRisk | SubcommandClassification;
}
export interface CliCommandSpec {
  readonly executable: string;
  readonly globalValueFlags?: readonly string[];
  readonly subcommands: readonly SubcommandRule[];
  readonly fallbackRisk: CommandRisk;
}
export interface EvaluatedCommand {
  readonly executable: string;
  readonly path: readonly string[];
  readonly args: readonly string[];
  readonly flags: CommandFlags;
  readonly risk: CommandRisk;
  readonly id: string;
  readonly segment: ParsedShellSegment;
}

const readOnly = ["--help", "-h"] as const;
const rule = (path: string, risk: CommandRisk, options: Omit<SubcommandRule, "path" | "risk"> = {}): SubcommandRule => ({ path: path.split(" "), risk, readOnlyFlags: readOnly, ...options });
function flagSet(args: readonly string[]): CommandFlags {
  const flags = new Set<string>(), positional: string[] = [];
  let afterSeparator = false;
  for (const value of args) {
    if (afterSeparator) { positional.push(value); continue; }
    if (value === "--") { afterSeparator = true; continue; }
    if (value.startsWith("-") && value !== "-") {
      const eq = value.indexOf("=");
      flags.add(eq > 0 ? value.slice(0, eq) : value);
      if (/^-[a-zA-Z]{2,}$/u.test(value)) for (const letter of value.slice(1)) flags.add(`-${letter}`);
    } else positional.push(value);
  }
  return { flags, positional };
}
const classified = (args: readonly string[], flags: CommandFlags, base: SubcommandRule): SubcommandClassification => {
  if (base.readOnlyFlags?.some(flag => flags.flags.has(flag))) return { risk: "read", id: "query" };
  if (base.highRiskFlags?.some(flag => flags.flags.has(flag))) return { risk: "high-risk", id: base.id ?? "force" };
  const value = base.classify?.(args, flags);
  return typeof value === "string" ? { risk: value, id: base.id ?? base.path.at(-1) } : value ?? { risk: base.risk, id: base.id ?? base.path.at(-1) };
};

const gitRules: readonly SubcommandRule[] = [
  rule("status", "read"), rule("diff", "read"), rule("log", "read"), rule("show", "read"), rule("grep", "read"), rule("blame", "read"), rule("shortlog", "read"), rule("describe", "read"), rule("rev-parse", "read"), rule("rev-list", "read"), rule("ls-files", "read"), rule("ls-tree", "read"), rule("cat-file", "read"), rule("version", "read"), rule("help", "read"),
  rule("branch", "read", { id: "create", classify: (_args, flags) => flags.flags.has("-D") ? { risk: "high-risk", id: "force-delete" } : flags.flags.has("-d") || flags.flags.has("--delete") ? { risk: "high-risk", id: "delete" } : flags.flags.has("-M") ? { risk: "high-risk", id: "force-rename" } : flags.flags.has("-C") ? { risk: "high-risk", id: "force-copy" } : flags.flags.has("-m") ? { risk: "write", id: "rename" } : flags.flags.has("-c") ? { risk: "write", id: "copy" } : flags.flags.has("-u") || flags.flags.has("--set-upstream-to") ? { risk: "write", id: "set-upstream" } : flags.flags.has("--unset-upstream") ? { risk: "write", id: "unset-upstream" } : flags.flags.has("--edit-description") ? { risk: "write", id: "edit-description" } : flags.positional.length === 0 || [...flags.flags].some(flag => ["-l", "--list", "-a", "--all", "-r", "--remotes", "--show-current", "--contains", "--merged", "--no-merged", "--points-at"].includes(flag)) ? "read" : "write" }),
  rule("tag", "read", { id: "create", classify: (_args, flags) => flags.flags.has("-d") || flags.flags.has("--delete") ? { risk: "high-risk", id: "delete" } : flags.flags.has("-f") || flags.flags.has("--force") ? { risk: "high-risk", id: "force-update" } : flags.positional.length === 0 || [...flags.flags].some(flag => ["-l", "--list", "-v", "--verify", "--contains", "--merged", "--no-merged", "--points-at"].includes(flag)) ? "read" : "write" }),
  rule("remote", "write", { classify: (args, flags) => flags.positional.length === 0 || ["show", "get-url"].includes(args[0]!) ? "read" : "write" }),
  rule("remote show", "read"), rule("remote get-url", "read"),
  rule("stash", "write", { classify: args => ["list", "show"].includes(args[0] ?? "") ? "read" : "write" }), rule("stash list", "read"), rule("stash show", "read"), rule("stash drop", "high-risk"), rule("stash clear", "high-risk"),
  rule("worktree", "write", { classify: (args, flags) => args[0] === "list" ? "read" : args[0] === "prune" ? (flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : "high-risk") : args[0] === "remove" ? "high-risk" : "write" }), rule("worktree list", "read"), rule("worktree remove", "high-risk"), rule("worktree prune", "high-risk", { classify: (_args, flags) => flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : "high-risk" }),
  rule("submodule", "write", { classify: args => args[0] === undefined || ["status", "summary"].includes(args[0]!) ? "read" : "write" }), rule("submodule status", "read"), rule("submodule summary", "read"),
  rule("commit", "write", { id: "create", classify: (_args, flags) => flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : flags.flags.has("--amend") ? { risk: "high-risk", id: "amend" } : "write" }),
  rule("push", "write", { id: "update", classify: (_args, flags) => flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : flags.flags.has("-d") || flags.flags.has("--delete") ? { risk: "high-risk", id: "delete" } : flags.flags.has("--force-with-lease") ? { risk: "high-risk", id: "force-with-lease" } : flags.flags.has("--force-if-includes") ? { risk: "high-risk", id: "force-if-includes" } : flags.flags.has("--mirror") ? { risk: "high-risk", id: "mirror" } : flags.flags.has("-f") || flags.flags.has("--force") ? { risk: "high-risk", id: "force" } : "write" }),
  rule("reset", "write", { id: "update", classify: (_args, flags) => flags.flags.has("--hard") ? { risk: "high-risk", id: "hard" } : "write" }),
  rule("clean", "high-risk", { id: "remove", classify: (_args, flags) => flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : "high-risk" }),
  rule("rm", "high-risk", { id: "remove", classify: (_args, flags) => flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : "high-risk" }),
  rule("checkout", "write", { classify: (_args, flags) => [...flags.flags].some(flag => ["-f", "--force", "-B", "--orphan"].includes(flag)) ? "high-risk" : "write" }),
  rule("switch", "write", { classify: (_args, flags) => [...flags.flags].some(flag => ["-f", "--force", "-C", "--discard-changes"].includes(flag)) ? "high-risk" : "write" }),
  rule("restore", "high-risk", { classify: (_args, flags) => flags.flags.has("--staged") || flags.flags.has("-S") ? "write" : "high-risk" }),
  rule("merge", "write", { id: "start" }), rule("rebase", "high-risk", { id: "start", classify: (_args, flags) => flags.flags.has("--show-current-patch") ? "read" : "high-risk" }),
  rule("add", "write", { id: "write", classify: (_args, flags) => flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : "write" }),
  rule("fetch", "write", { id: "write", classify: (_args, flags) => flags.flags.has("--dry-run") ? "read" : "write" }),
  rule("pull", "write", { id: "write", classify: (_args, flags) => flags.flags.has("--dry-run") ? "read" : "write" }),
  rule("clone", "write", { id: "clone" }), rule("init", "write", { id: "init" }),
  rule("mv", "write", { id: "move", classify: (_args, flags) => flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : "write" }),
  rule("apply", "write", { id: "apply", classify: (_args, flags) => flags.flags.has("--check") ? "read" : "write" }),
  rule("am", "write", { id: "start" }), rule("cherry-pick", "write", { id: "start" }), rule("revert", "write", { id: "start" }),
  rule("config", "write", { classify: (args, flags) => [...flags.flags].some(flag => ["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l"].includes(flag)) || ["get", "list"].includes(args[0] ?? "") ? "read" : [...flags.flags].some(flag => ["--unset", "--unset-all", "--add", "--replace-all", "--rename-section", "--remove-section"].includes(flag)) || flags.positional.length >= 2 ? "write" : "read" }),
  rule("notes", "write", { classify: (args, flags) => flags.positional.length === 0 || ["list", "show", "get-ref"].includes(args[0] ?? "") ? "read" : "write" }),
  rule("notes add", "write"), rule("notes list", "read"), rule("notes show", "read"), rule("notes get-ref", "read"),
  rule("replace", "high-risk", { classify: (_args, flags) => flags.positional.length === 0 || flags.flags.has("-l") || flags.flags.has("--list") ? "read" : "high-risk" }),
  rule("update-ref", "high-risk"),
  rule("symbolic-ref", "high-risk", { classify: (_args, flags) => flags.flags.has("-d") || flags.flags.has("--delete") ? "high-risk" : flags.positional.length < 2 ? "read" : "high-risk" }),
  rule("reflog", "high-risk", { classify: (args, flags) => flags.positional.length === 0 || ["show", "list", "exists"].includes(args[0] ?? "") || flags.flags.has("-n") || flags.flags.has("--dry-run") ? "read" : "high-risk" }),
  rule("filter-branch", "high-risk")
];
export const CLI_COMMAND_SPECS: readonly CliCommandSpec[] = Object.freeze([{ executable: "git", globalValueFlags: ["-C", "-c", "--config-env", "--exec-path", "--git-dir", "--namespace", "--super-prefix", "--work-tree"], subcommands: gitRules, fallbackRisk: "unknown" }]);

function commandStart(words: readonly string[], dialect: ShellDialect): number {
  let index = 0;
  while (dialect === "posix" && posixAssignment(words[index] ?? "")) index += 1;
  if (dialect === "powershell" && /^\$[A-Za-z_][A-Za-z0-9_:]*$/u.test(words[0] ?? "") && words[1] === "=") return words.length;
  return index;
}
function unwrapEnv(words: readonly string[], dialect: ShellDialect): { words: readonly string[]; environment: readonly string[]; known: boolean } {
  let current = [...words], environment: string[] = [], known = true;
  while (executableMatches(current[0] ?? "", "env", dialect)) {
    environment.push(current[0]!); let index = 1;
    while (index < current.length) {
      const value = current[index]!;
      if (value.includes("=") && !value.startsWith("-")) { environment.push(value); index += 1; continue; }
      if (value === "--") { environment.push(value); index += 1; while ((current[index] ?? "").includes("=") && !(current[index] ?? "").startsWith("-")) { environment.push(current[index]!); index += 1; } break; }
      if (value === "-" || value === "-i" || value === "-v" || value === "--debug") { environment.push(value); index += 1; continue; }
      if (value === "-C" || value === "-u" || value === "-a" || value === "-f" || value === "--chdir" || value === "--unset") {
        environment.push(value); if (current[index + 1] !== undefined) environment.push(current[index + 1]!); index += 2; continue;
      }
      if (/^-[Cuaf].+/u.test(value) || value.startsWith("--") && value.includes("=")) { environment.push(value); index += 1; continue; }
      if (value.startsWith("-")) { known = false; index += 1; continue; }
      break;
    }
    if (index >= current.length) return { words: [], environment, known: false };
    current = current.slice(index);
  }
  return { words: current, environment, known };
}
function findSpec(value: string, dialect: ShellDialect, specs: readonly CliCommandSpec[]): CliCommandSpec | undefined { return specs.find(spec => executableMatches(value, spec.executable, dialect)); }
function parseInvocation(words: readonly string[], spec: CliCommandSpec): { path: string[]; args: string[]; flags: CommandFlags; known: boolean; risk: CommandRisk; id: string } {
  if (words.slice(1).some(word => word === "-h" || word === "--help")) return { path: [], args: [], flags: { flags: new Set(["--help"]), positional: [] }, known: true, risk: "read", id: "help" };
  let index = 1, known = true;
  while (index < words.length) {
    const word = words[index]!;
    if (spec.globalValueFlags?.includes(word)) { if (words[index + 1] === undefined) known = false; index += 2; continue; }
    if (word.startsWith("-") && word !== "-") { index += 1; continue; }
    break;
  }
  const rest = words.slice(index), rules = spec.subcommands;
  let best: SubcommandRule | undefined;
  for (const candidate of rules) if (candidate.path.every((part, offset) => rest[offset] === part) && (best === undefined || candidate.path.length > best.path.length)) best = candidate;
  const path = best?.path.slice() ?? (rest[0] === undefined ? [] : [rest[0]]);
  const args = rest.slice(path.length);
  const flags = flagSet(args);
  const classifiedResult = best === undefined ? { risk: path.length === 0 ? "read" as const : spec.fallbackRisk, id: path.join(".") || "root" } : classified(args, flags, best);
  return { path, args, flags, known, risk: classifiedResult.risk, id: classifiedResult.id ?? `${path.join(".") || "root"}` };
}
export function evaluateCommand(input: string, dialect: ShellDialect, specs: readonly CliCommandSpec[] = CLI_COMMAND_SPECS): readonly EvaluatedCommand[] {
  if (shellCommandHasDynamicSyntax(input, dialect)) return [];
  const result: EvaluatedCommand[] = [];
  for (const segment of parseShellCommand(input, dialect)) {
    const item = evaluateSegment(segment, dialect, specs);
    if (item !== undefined) result.push(item);
  }
  return Object.freeze(result);
}
export function evaluateCommandSegment(segment: ParsedShellSegment, dialect: ShellDialect, specs: readonly CliCommandSpec[] = CLI_COMMAND_SPECS): readonly EvaluatedCommand[] {
  const item = evaluateSegment(segment, dialect, specs);
  return item === undefined ? Object.freeze([]) : Object.freeze([item]);
}
function evaluateSegment(segment: ParsedShellSegment, dialect: ShellDialect, specs: readonly CliCommandSpec[]): EvaluatedCommand | undefined {
  const start = commandStart(segment.words, dialect), words = segment.words.slice(start);
  if (words.length === 0) return undefined;
  const unwrapped = unwrapEnv(words, dialect), executable = unwrapped.words[0] ?? "", spec = findSpec(executable, dialect, specs);
  if (spec === undefined) return undefined;
  const parsed = parseInvocation(unwrapped.words, spec);
  if (!parsed.known) return undefined;
  return Object.freeze({ executable, path: Object.freeze(parsed.path), args: Object.freeze(parsed.args), flags: parsed.flags, risk: parsed.risk, id: parsed.id, segment });
}

export interface GitStaticContext { readonly executable: string; readonly globalOptions: readonly string[]; readonly environment: readonly string[] }
export interface GitCommandAction { readonly ruleId: `git.${string}`; readonly action: string; readonly risk: "write" | "high-risk"; readonly reusable: boolean; readonly context: GitStaticContext }
function gitGlobalOptions(words: readonly string[]): readonly string[] {
  const values = new Set(["-C", "-c", "--config-env", "--exec-path", "--git-dir", "--namespace", "--super-prefix", "--work-tree"]), options: string[] = [];
  for (let index = 1; index < words.length; index += 1) { const word = words[index]!; if (values.has(word)) { options.push(word, words[index + 1] ?? ""); index += 1; } else if (word.startsWith("--git-dir=") || word.startsWith("--work-tree=") || /^-[Cc].+/u.test(word)) options.push(word); else if (!word.startsWith("-")) break; }
  return options;
}
export function evaluateGitCommand(input: string, dialect: ShellDialect): readonly GitCommandAction[] {
  const dynamic = shellCommandHasDynamicSyntax(input, dialect);
  const result: GitCommandAction[] = [], seen = new Set<string>();
  for (const segment of parseShellCommand(input, dialect)) {
    const item = evaluateSegment(segment, dialect, CLI_COMMAND_SPECS);
    if (item === undefined || item.risk === "read" || item.risk === "unknown") continue;
    const start = commandStart(segment.words, dialect);
    const unwrapped = unwrapEnv(segment.words.slice(start), dialect);
    const action = `${item.path.join(".")}${item.id === item.path.at(-1) ? "" : `.${item.id}`}`;
    const context: GitStaticContext = {
      executable: item.executable,
      globalOptions: gitGlobalOptions(unwrapped.words),
      environment: [...segment.words.slice(0, start), ...unwrapped.environment],
    };
    const value: GitCommandAction = { ruleId: `git.${action}`, action, risk: item.risk, reusable: !dynamic && !segmentHasRedirection(segment), context };
    const key = JSON.stringify(value); if (!seen.has(key)) { seen.add(key); result.push(value); }
  }
  return Object.freeze(result);
}
export function classifyKnownGitWrite(input: string, dialect: ShellDialect): string | undefined {
  const first = evaluateGitCommand(input, dialect)[0]; if (first === undefined) return undefined;
  if (first.action === "reset.hard") return "reset --hard";
  const [name, action] = first.action.split(".");
  return name === "stash" ? `stash ${action}` : name === "notes" ? `notes ${action}` : name;
}

export type ShellDialectViolation = "powershell-export" | "powershell-source" | "powershell-dev-null" | "posix-powershell-env";
export function classifyShellDialectViolation(input: string, dialect: ShellDialect): ShellDialectViolation | undefined {
  for (const segment of parseShellCommand(input, dialect)) {
    const command = segment.words.find((_, index) => index === 0);
    if (dialect === "powershell" && command !== undefined) { if (lower(command) === "export") return "powershell-export"; if (lower(command) === "source") return "powershell-source"; }
    if (dialect === "powershell" && segment.tokens.some((token, index) => token.kind === "operator" && redirection(token.value) && segment.tokens[index + 1]?.kind === "word" && (segment.tokens[index + 1] as { value: string }).value === "/dev/null")) return "powershell-dev-null";
    if (dialect === "posix" && command !== undefined && /^\$env:/iu.test(command)) return "posix-powershell-env";
  }
  return undefined;
}
