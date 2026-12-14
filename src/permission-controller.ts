import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-user-approval";
import { HarnessError } from "@deepseek-ai/dsh-llm";
import { TOOL_ABORTED } from "@deepseek-ai/dsh-tools";
import type { ToolDefinition, ToolExecution, ToolRunContext, ToolRuntime } from "@deepseek-ai/dsh-tools";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { isSandboxWidening, PermissionControl, PermissionRefusal, permissionApprovalAdapter, permissionOriginal } from "./permission-control.js";
import type { PermissionControlCollaborators, PermissionRegistration } from "./permission-control.js";
import { classifyPermissionShell } from "./permission-shell.js";
import { stockWrappers } from "./ptc-roots.js";
import { nativeCommandMatches, simpleCommandMatch, simpleCommandWordsMatch, simpleShellCommand, simpleShellDialect } from "./permission-native-command.js";
import { parseLinearScript } from "./permission-linear-script.js";
import type { CommandApprovals, CommandRuleContribution } from "./command-approval.js";
import type { PermissionShellIdentity } from "./permission-shell.js";
import { evaluateNativeShellRules, NATIVE_PERMISSION_CAPABILITIES, registerNativePermissionRules } from "./permission-native-rules.js";
import type { NativePermissionCapabilityView, NativePermissionFileSystem, NativePermissionToolIdentity, NativeShellRuleEvaluation } from "./permission-native-rules.js";
import type { PermissionRulesRuntimeSync } from "./permission-rules.js";
import { captureExecutionTarget, commandDirectory, ensureExecutionDirectory, executionDirectory, nativeStandingFullAccess } from "./permission-native-access.js";
import type { NativePermissionAccess } from "./permission-native-access.js";

export type ManagedPermissionShell = "bash" | "pwsh";
export type ManagedPermissionTool = "fs" | "fs-search" | "web";
type NativeToolKind = Exclude<NativePermissionToolIdentity["kind"], "shell">;
export const PERMISSION_CONTROLLER_INJECT = ["tools", "agents"] as const;
export interface PermissionControllerOptions {
  readonly commandApprovals?: CommandApprovals;
  /** The existing live Core owner/admission/Root/realm/run facts, not serialized settings or a ready boolean. */
  readonly authority: PermissionControlCollaborators;
  readonly rules: PermissionRulesRuntimeSync;
  /** Provided by the guard owner using this Agent's effective settings and live scope. */
  shellGuardConstraint?(execution: Readonly<ToolExecution>, command: string, dialect: PermissionShellIdentity["dialect"]): boolean;
  /** Native registration identity; only an explicit capability proves Shell read semantics. */
  shellIdentity(scope: Context, kind: ManagedPermissionShell): PermissionShellIdentity;
  coLocated?(scope: Context, execution: Readonly<ToolExecution>, fs: NativePermissionFileSystem): boolean;
}
interface ManagedRegistration {
  readonly kind: ManagedPermissionShell;
  readonly scope: Context;
  readonly registration: PermissionRegistration;
  readonly shell: PermissionShellIdentity;
  dispose(): void;
}
/** Minimal projection of the public Shell seam; all other spec/handle fields pass through. */
interface NativeShell {
  readonly sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  resolve(request: Record<string, unknown>): Record<string, unknown>;
  execute(spec: Record<string, unknown> & { sandboxPolicy?: { readonly mode: string } }): Promise<unknown>;
}
export interface ManagedPermissionShellCoverage {
  readonly name: string;
  readonly kind: ManagedPermissionShell;
  readonly boundary: "cooperative-body";
  readonly approval: "native-once";
}
export interface ManagedPermissionToolCoverage {
  readonly name: string;
  readonly kind: NativeToolKind;
  readonly boundary: "tool-call-boundary";
  readonly approval: "native-once";
  readonly pathEvidence: "native-fs" | "requires-colocation" | "not-applicable";
}
interface ManagedToolRegistration {
  readonly scope: Context;
  readonly definition: ToolDefinition;
  readonly kind: NativeToolKind;
  readonly signal: AbortSignal;
  unchanged(): boolean;
  dispose(): void;
}
interface StockRegistration { readonly registration: PermissionRegistration; dispose(): void }

/** Bind methods to the original scoped receiver, preserving filters and registry layers. */
function toolsFacade(tools: ToolRuntime, register: ToolRuntime["register"], include: ToolRuntime["include"]): ToolRuntime {
  const methods = new Map<PropertyKey, { original: unknown; bound: unknown }>();
  return new Proxy(tools, { get: (_target, key) => {
    if (key === "register") return register;
    if (key === "include") return include;
    const value: unknown = Reflect.get(tools, key, tools);
    if (typeof value !== "function") return value;
    const previous = methods.get(key);
    if (previous?.original === value) return previous.bound;
    const bound = value.bind(tools); methods.set(key, { original: value, bound }); return bound;
  } });
}

function nativeToolKind(module: ManagedPermissionTool, name: string): NativeToolKind | undefined {
  if (module === "fs") return name === "read" ? "read" : undefined;
  if (module === "fs-search") return name === "glob" || name === "grep" ? name : undefined;
  return name === "web_search" ? "webSearch" : name === "web_fetch" ? "webFetch" : undefined;
}

function unchangedFields(value: object, previous: PropertyDescriptorMap): boolean {
  const current = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(value);
  return keys.length === Reflect.ownKeys(previous).length && keys.every(key => {
    const a = Reflect.get(current, key) as PropertyDescriptor | undefined, b = Reflect.get(previous, key) as PropertyDescriptor | undefined;
    return a !== undefined && b !== undefined && a.value === b.value && a.get === b.get && a.set === b.set
      && a.enumerable === b.enumerable && a.configurable === b.configurable && a.writable === b.writable;
  });
}

/** Ordinary module owner. Only registrations captured by native module façades are managed. */
export class DsmmPermissionController extends Service {
  readonly permissions: PermissionControl;
  readonly rules: PermissionRulesRuntimeSync;
  private readonly registrations = new Map<ToolDefinition, ManagedRegistration>();
  private readonly toolRegistrations = new Map<ToolDefinition, ManagedToolRegistration>();
  private readonly stockRegistrations = new Map<ToolDefinition, StockRegistration>();
  private readonly lifetime = new AbortController();
  constructor(ctx: Context, private readonly options: PermissionControllerOptions) {
    super(ctx, "dsmmPermissionController");
    this.rules = options.rules;
    const authority: PermissionControlCollaborators = {
      rootCurrent: options.authority.rootCurrent === undefined ? undefined : (root, exec) => options.authority.rootCurrent!(root, exec),
      captureIntegrity: options.authority.captureIntegrity === undefined ? undefined : exec => options.authority.captureIntegrity!(exec),
      current: exec => options.authority.current(exec),
      assertCurrent: (current, exec) => {
        options.authority.assertCurrent(current, exec);
        if (current.agent !== exec.agent || this.lifetime.signal.aborted) throw new PermissionRefusal("stale");
      },
    };
    this.permissions = new PermissionControl(ctx, authority, options.commandApprovals);
    if (this.rules.status().mounted) {
      registerNativePermissionRules(ctx, {
        runtime: this.rules,
        simpleCommandAllowed: exec => this.simpleCommandAllowed(exec),
        captureIntegrity: options.authority.captureIntegrity === undefined ? undefined : exec => options.authority.captureIntegrity!(exec),
        identify: definition => {
          const managed = this.registrations.get(definition);
          if (managed === undefined) {
            const tool = this.managedTool(definition);
            if (tool === undefined) return undefined;
            const assertCurrent = () => {
              if (tool.signal.aborted || !tool.unchanged() || this.managedTool(definition) !== tool) throw new PermissionRefusal("stale");
            };
            return { kind: tool.kind, context: tool.scope, signal: tool.signal,
              assertCurrent, assertIntegrity: assertCurrent,
              coLocated: (exec, fs) => options.coLocated?.(tool.scope, exec, fs) === true };
          }
          return this.shellRuleIdentity(managed);
        },
        captureAuthority: exec => {
          const current = options.authority.current(exec);
          return { signal: current.signal, assertCurrent: () => options.authority.assertCurrent(current, exec) };
        },
        assertCurrent: exec => authority.assertCurrent(authority.current(exec), exec),
        managedShellDecision: async (exec, action, downstream, snapshot, asks) => {
          const definition = exec.definition, managed = definition === undefined ? undefined : this.registrations.get(definition);
          if (managed === undefined) throw new PermissionRefusal("stale");
          const directory = executionDirectory(exec);
          const full = nativeStandingFullAccess(ctx, exec.agent);
          if (full) return this.permissions.compose(exec, managed.registration, undefined, "inherit", downstream,
            commandDirectory(directory, (exec.arguments as Record<string, unknown>).workdir));
          const source = snapshot ?? this.rules.getPolicy(), policy = source.policy;
          const entries = exec.host === undefined ? nativeCommandMatches(policy.nativeCommands, managed.kind, managed.shell, exec.arguments, directory) : [];
          if (entries === "ambiguous") managed.scope.logger.warn("Ambiguous native command sandbox modes; retaining native execution policy.");
          const entry = entries === "ambiguous" ? undefined : entries.find(entry => entry.mode === "ask") ?? entries[0];
          if (entry !== undefined && (managed.scope.get("shell") as NativeShell | undefined)?.sandboxMode === undefined) return { kind: "deny", reason: "Native command sandbox enhancement is unavailable in this executor." };
          const operation = classifyPermissionShell(managed.shell, exec.arguments, directory, exec);
          const contributions: CommandRuleContribution[] = [
            ...asks.map(rule => ({ kind: "shell" as const, semantics: rule })),
            ...entries === "ambiguous" ? [] : entries.filter(entry => entry.mode === "ask").map(entry => ({ kind: "native-command" as const, semantics: entry })),
          ];
          return this.permissions.compose(exec, managed.registration, entry, action, downstream, operation.workingDirectory, false, contributions,
            { source, sourceCurrent: () => this.rules.getPolicy() });
        },
      });
      ctx.on("tools/pre-execute", async (exec, next) => {
        if (!await this.simpleCommandAllowed(exec)) return next();
        const definition = exec.definition;
        const registration = definition === undefined ? undefined : this.registrations.get(definition)?.registration ?? this.stockRegistrations.get(definition)?.registration;
        if (registration === undefined) throw new PermissionRefusal("stale");
        return this.permissions.compose(exec, registration, undefined, "allow", next, executionDirectory(exec), true);
      }, { global: true, prepend: true });
      ctx.tools.guard(exec => this.permissions.guard(exec));
      ctx.on("tools/execute", async (exec, next) => {
        const denied = this.permissions.guard(exec); if (denied !== undefined) throw new PermissionRefusal("stale"); return next();
      }, { global: true });
      ctx.on("approval/request", permissionApprovalAdapter(ctx, (request, next) => this.permissions.answerer(request, next)), { prepend: true, global: true });
      ctx.on("tools/result", exec => {
        this.permissions.finish(exec);
        for (const stock of this.stockRegistrations.values()) if (!stock.registration.active) stock.dispose();
      }, { global: true });
      ctx.on("agent/disposed", ({ agent }) => { this.permissions.revokeAgent(agent); }, { global: true });
    }
    ctx.effect(() => () => this.retire());
  }

  private shellRuleIdentity(managed: ManagedRegistration): NativePermissionToolIdentity {
    return { kind: "shell", context: managed.scope, shell: managed.shell, signal: managed.registration.signal,
      assertIntegrity: () => { if (!managed.registration.active || !managed.registration.unchanged()) throw new PermissionRefusal("stale"); },
      assertCurrent: exec => managed.registration.assertCurrent?.(exec),
      coLocated: (exec, fs) => this.options.coLocated?.(managed.scope, exec, fs) === true };
  }

  /** Admit a whole literal match or completely covered linear script through the same per-call binding. */
  async simpleCommandAllowed(exec: Readonly<ToolExecution>): Promise<boolean> {
    if (this.permissions.isSimple(exec)) return true;
    if (!this.rules.status().mounted || this.lifetime.signal.aborted || exec.agent === undefined || exec.host !== undefined) return false;
    const agent = exec.agent, realm = agent.ctx;
    const resolveTools = (): ToolRuntime | undefined => agent.ctx.get("agentPresets")?.serviceFor(agent, "tools") ?? agent.ctx.get("tools");
    const tools = resolveTools(), definition = exec.definition;
    if (tools === undefined || definition === undefined) return false;
    const managed = this.registrations.get(definition);
    const dialect = managed?.shell.dialect ?? simpleShellDialect(exec.name);
    const command = managed === undefined ? simpleShellCommand(exec.arguments) : Reflect.get(exec.arguments as object, managed.shell.commandField) as unknown;
    if (dialect === undefined || typeof command !== "string") return false;
    const body = definition.execute, args = exec.arguments, name = exec.name, callId = exec.callId, signal = exec.signal, token = exec.token;
    const registry = agent.ctx.get("agents"), workspace = agent.session.header.cwd;
    const checkCall = (): void => {
      checkTarget();
      if (signal.aborted || exec.signal !== signal || this.lifetime.signal.aborted) throw new PermissionRefusal("cancelled");
      const liveTools = resolveTools(), liveRegistry = agent.ctx.get("agents");
      const stock = this.stockRegistrations.get(definition)?.registration;
      const sameBody = definition.execute === body || stock?.active === true && stock.body === body
        && definition.execute === stock.wrapper && stock.unchanged();
      if (exec.agent !== agent || agent.ctx !== realm || registry === undefined || liveRegistry === undefined
        || permissionOriginal(liveRegistry) !== permissionOriginal(registry) || liveRegistry.get(agent.id) !== agent
        || exec.arguments !== args || exec.token !== token || exec.name !== name || exec.callId !== callId || agent.session.header.cwd !== workspace
        || liveTools === undefined || permissionOriginal(liveTools) !== permissionOriginal(tools)
        || exec.definition !== definition || !sameBody) throw new PermissionRefusal("stale");
    };
    // Capture before refresh, but do not impose new gates on calls which never use simple.
    let authority: ReturnType<PermissionControlCollaborators["current"]> | undefined, failure: unknown;
    try {
      authority = this.options.authority.current(exec);
      this.options.authority.assertCurrent(authority, exec);
    } catch (error) { failure = error; }
    let snapshot: Awaited<ReturnType<PermissionRulesRuntimeSync["refresh"]>>;
    try { snapshot = await this.rules.refresh(); } catch { return false; }
    const settings = snapshot.policy.nativeCommands;
    let allowed = simpleCommandMatch(settings, command, dialect);
    const components = !allowed && settings.enabled && this.options.shellGuardConstraint !== undefined ? parseLinearScript(command, dialect) : undefined;
    if (!allowed && components === undefined) return false;
    const directory = await ensureExecutionDirectory(exec);
    const checkTarget = captureExecutionTarget(exec, directory);
    if (components !== undefined) {
      if (failure !== undefined || authority === undefined) { checkCall(); return false; }
      const capturedAuthority = authority;
      const identity = managed === undefined ? undefined : this.shellRuleIdentity(managed);
      let coLocatedFs: NativePermissionFileSystem | undefined;
      const check = (): void => {
        checkCall(); this.options.authority.assertCurrent(capturedAuthority, exec);
        identity?.assertIntegrity?.(exec); identity?.assertCurrent(exec);
        if (coLocatedFs !== undefined && identity?.coLocated?.(exec, coLocatedFs) !== true) throw new PermissionRefusal("stale");
      };
      check();
      const constrained = async (candidate: string, includeGuards: boolean): Promise<boolean> => {
        if (includeGuards && this.options.shellGuardConstraint!(exec, candidate, dialect)) return true;
        // Stock tools have no managed native-rule identity; do not invent one from their name.
        if (managed === undefined || identity === undefined) return false;
        const input = { ...args as Record<string, unknown>, [managed.shell.commandField]: candidate };
        const nativeOnly = nativeStandingFullAccess(identity.context, exec.agent);
        if (!nativeOnly) {
          const entries = nativeCommandMatches(settings, managed.kind, managed.shell, input, directory);
          if (entries === "ambiguous" || entries.some(entry => entry.mode === "ask")) return true;
        }
        const evaluation: NativeShellRuleEvaluation = { identity, snapshot, nativeOnly, directory, workspaceRoot: workspace ?? "",
          signal: AbortSignal.any([signal, ...identity.signal === undefined ? [] : [identity.signal]]),
          fs: identity.context.get("fs") as NativePermissionFileSystem | undefined, asks: [] };
        const action = await evaluateNativeShellRules(exec, evaluation, () => {
          if (evaluation.provenCoLocation) coLocatedFs = evaluation.fs;
          check();
        }, input);
        return action === "ask" || action === "deny";
      };
      try {
        const whole = await constrained(command, false);
        allowed = true;
        for (const component of components) {
          if (!simpleCommandWordsMatch(settings, component.words, dialect) && (whole || await constrained(component.command, true))) { allowed = false; break; }
        }
      } catch { allowed = false; }
      check();
      if (this.rules.getPolicy() !== snapshot) return false;
    }
    if (!allowed) return false;
    if (failure !== undefined) throw failure;
    if (authority === undefined) throw new PermissionRefusal("not-owned");
    checkCall(); this.options.authority.assertCurrent(authority, exec);
    const registration = managed?.registration ?? this.stockRegistration(definition, tools);
    const cwd = commandDirectory(directory, (args as Record<string, unknown>).workdir);
    await this.permissions.compose(exec, registration, undefined, "allow", async () => ({ kind: "allow" }), cwd, true);
    return true;
  }

  private stockRegistration(definition: ToolDefinition, tools: ToolRuntime): PermissionRegistration {
    const previous = this.stockRegistrations.get(definition);
    if (previous?.registration.active && previous.registration.unchanged()) return previous.registration;
    previous?.dispose();
    if (this.stockRegistrations.has(definition)) throw new PermissionRefusal("stale");
    const body = definition.execute, fields = Object.getOwnPropertyDescriptors(definition), outputFields = Object.getOwnPropertyDescriptors(definition.output);
    const parameters = JSON.stringify(definition.parameters), outputSchema = JSON.stringify(definition.output.schema);
    let registration!: PermissionRegistration, stock!: StockRegistration;
    const wrapper: ToolDefinition["execute"] = async (args, exec) => {
      try { return await this.permissions.run(exec, args, registration, async (signal, bodyArgs) => {
        const value = await body.call(definition, bodyArgs, Object.freeze({ ...exec, signal,
          deferContext: exec.deferContext.bind(exec), concludeTurn: exec.concludeTurn.bind(exec) }));
        if (signal.aborted) throw new HarnessError("Permission-controlled tool execution was cancelled.", TOOL_ABORTED);
        return value;
      }); } finally { if (!registration.active) stock.dispose(); }
    };
    Object.defineProperty(definition, "execute", { ...fields.execute, value: wrapper });
    const wrappedFields = Object.getOwnPropertyDescriptors(definition);
    registration = { definition, registered: definition, body, wrapper, identity: Object.freeze({}), active: true, simpleOnly: true,
      signal: this.lifetime.signal, approval: () => this.ctx.get("approval"),
      standingMode: exec => this.ctx.get("sandboxPolicy")?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session }).mode,
      unchanged: () => unchangedFields(definition, wrappedFields) && unchangedFields(definition.output, outputFields)
        && JSON.stringify(definition.parameters) === parameters && JSON.stringify(definition.output.schema) === outputSchema,
      assertIntegrity: exec => {
        const agent = exec.agent;
        const visible = agent?.ctx.get("agentPresets")?.serviceFor(agent, "tools") ?? agent?.ctx.get("tools") ?? tools;
        if (permissionOriginal(visible) !== permissionOriginal(tools) || exec.definition !== definition) throw new PermissionRefusal("stale");
      },
    };
    stock = { registration, dispose: () => {
      stockWrappers.delete(wrapper);
      this.permissions.revokeRegistration(registration);
      if (this.permissions.pending(registration)) return;
      if (definition.execute === wrapper) Object.defineProperty(definition, "execute", fields.execute);
      if (this.stockRegistrations.get(definition) === stock) this.stockRegistrations.delete(definition);
    } };
    this.stockRegistrations.set(definition, stock);
    stockWrappers.set(wrapper, (controller, tool, captured) => permissionOriginal(controller) === permissionOriginal(this)
      && tool === definition && captured === body && registration.active && this.stockRegistrations.get(definition) === stock && registration.unchanged());
    return registration;
  }

  /** Public in-process facts for DSMM consumers; requested/configured modes never grant access. */
  nativeAccess(exec: Readonly<ToolExecution>): NativePermissionAccess {
    const mode = this.permissions.approvedTarget(exec);
    return Object.freeze({ standingFullAccess: nativeStandingFullAccess(this.ctx, exec.agent),
      ...mode === undefined ? {} : { approvedSandboxMode: mode } });
  }

  /** Optional public injection also captures definitions registered before Core publishes this service. */
  static toolScope(scope: Context, kind: ManagedPermissionTool): Context {
    const originalTools = scope.tools;
    const capture = (definitions: readonly ToolDefinition[], unregister: () => void) => {
      const binding = scope.inject(["dsmmPermissionController"], injected => {
        for (const definition of definitions) {
          const mapped = nativeToolKind(kind, definition.name);
          if (mapped) injected.dsmmPermissionController.captureTool(injected, definition, mapped);
        }
      });
      return scope.effect(() => () => { const disposing = binding.dispose(); unregister(); return disposing; });
    };
    return scope.extend({ tools: toolsFacade(originalTools,
      definition => capture([definition], originalTools.register(definition)),
      registry => capture(registry.getAll(), originalTools.include(registry))) });
  }

  toolScope(scope: Context, kind: ManagedPermissionTool): Context {
    return DsmmPermissionController.toolScope(scope, kind);
  }

  private captureTool(scope: Context, definition: ToolDefinition, kind: NativeToolKind): void {
    if (!this.rules.status().mounted) return;
    if (this.lifetime.signal.aborted) throw new PermissionRefusal("unavailable");
    const fields = Object.getOwnPropertyDescriptors(definition), outputFields = Object.getOwnPropertyDescriptors(definition.output);
    const parameters = JSON.stringify(definition.parameters), outputSchema = JSON.stringify(definition.output.schema);
    const lifetime = new AbortController();
    const managed: ManagedToolRegistration = { scope, definition, kind,
      signal: AbortSignal.any([lifetime.signal, this.lifetime.signal]),
      unchanged: () => unchangedFields(definition, fields) && unchangedFields(definition.output, outputFields)
        && JSON.stringify(definition.parameters) === parameters && JSON.stringify(definition.output.schema) === outputSchema,
      dispose: () => { lifetime.abort(); if (this.toolRegistrations.get(definition) === managed) this.toolRegistrations.delete(definition); },
    };
    this.toolRegistrations.set(definition, managed);
    scope.effect(() => managed.dispose);
  }

  /** The receiver is captured before extend: do not register into an Agent's own layer. */
  shellScope(scope: Context, kind: ManagedPermissionShell): Context {
    if (!this.rules.status().mounted) return scope;
    if (this.lifetime.signal.aborted) throw new PermissionRefusal("unavailable");
    const originalTools = scope.tools, originalShell = scope.get("shell") as NativeShell | undefined, methods = new Map<PropertyKey, { original: unknown; bound: unknown }>();
    if (originalShell === undefined) throw new PermissionRefusal("unavailable");
    const register = (definition: ToolDefinition): (() => void) => this.registerShell(scope, originalTools, kind, definition);
    const facade = new Proxy(originalTools, { get: (_target, key) => {
      if (key === "register") return register;
      const value: unknown = Reflect.get(originalTools, key, originalTools);
      if (typeof value !== "function") return value;
      const previous = methods.get(key);
      if (previous?.original === value) return previous.bound;
      const bound = value.bind(originalTools); methods.set(key, { original: value, bound }); return bound;
    } });
    const shell = new Proxy(originalShell, { get: (_target, key) => {
      if (key === "resolve") return (request: Parameters<typeof originalShell.resolve>[0]) => Reflect.apply(originalShell.resolve, originalShell, [request]);
      if (key === "execute") return (spec: Parameters<typeof originalShell.execute>[0]) => {
        const mode = this.permissions.sandboxMode(spec.workdir);
        if (mode !== undefined && spec.sandboxPolicy === undefined) throw new PermissionRefusal("unavailable");
        return Reflect.apply(originalShell.execute, originalShell, [mode === undefined || !isSandboxWidening(mode, spec.sandboxPolicy?.mode) ? spec : { ...spec, sandboxPolicy: { ...spec.sandboxPolicy, mode } }]);
      };
      const value: unknown = Reflect.get(originalShell, key, originalShell);
      return typeof value === "function" ? value.bind(originalShell) : value;
    } });
    // This façade only binds request provenance. The original service still applies never, audit and cancellation.
    const approval = (): Context["approval"] | undefined => {
      const original = scope.get("approval");
      if (original === undefined) return undefined;
      return new Proxy(original, { get: (_target, key) => {
        if (key === "request") return (request: Parameters<typeof original.request>[0]) => this.permissions.nativeApproval(request, original);
        const value: unknown = Reflect.get(original, key, original);
        return typeof value === "function" ? value.bind(original) : value;
      } });
    };
    // Native.apply resolves its optional approver with public Context.get, not the property getter.
    return scope.extend({ tools: facade, shell,
      get: ((...args: Parameters<Context["get"]>) => args[0] === "approval" ? approval() : Reflect.apply(scope.get, scope, args)) as Context["get"],
    });
  }

  private registerShell(scope: Context, originalTools: ToolRuntime, kind: ManagedPermissionShell, definition: ToolDefinition): () => void {
    if (this.lifetime.signal.aborted) throw new PermissionRefusal("unavailable");
    const identity = this.options.shellIdentity(scope, kind);
    if (identity.dialect !== (kind === "bash" ? "posix" : "powershell") || identity.commandField !== "command" || identity.cwdField !== "workdir" || identity.executable.length === 0) throw new PermissionRefusal("validation");
    const capability = identity.readCapability;
    const shell: PermissionShellIdentity = Object.freeze({ ...identity, readCapability: capability === undefined ? undefined : Object.freeze({
      signal: capability.signal, resolveExecutable: capability.resolveExecutable.bind(capability), assertCurrent: capability.assertCurrent.bind(capability),
    }) });
    const fields = Object.getOwnPropertyDescriptors(definition), body = definition.execute, lifetime = new AbortController();
    const parameters = JSON.stringify(definition.parameters), outputSchema = JSON.stringify(definition.output.schema);
    const outputFields = Object.getOwnPropertyDescriptors(definition.output), shellOwner = scope.get("shell"), sandboxPolicy = scope.get("sandboxPolicy");
    if (shellOwner === undefined) throw new PermissionRefusal("unavailable");
    let registration!: PermissionRegistration;
    const wrapper = async (args: unknown, exec: ToolRunContext): Promise<unknown> => {
      return this.permissions.run(exec, args, registration, async (signal, bodyArgs) => {
        const value = await body.call(definition, bodyArgs, Object.freeze({ ...exec, signal,
          deferContext: exec.deferContext.bind(exec), concludeTurn: exec.concludeTurn.bind(exec) }));
        if (signal.aborted) throw new HarnessError("Permission-controlled tool execution was cancelled.", TOOL_ABORTED);
        return value;
      });
    };
    const registered = Object.create(Object.getPrototypeOf(definition), { ...fields, execute: { ...fields.execute, value: wrapper } }) as ToolDefinition;
    const registeredFields = Object.getOwnPropertyDescriptors(registered);
    registration = { definition, registered, body, identity: Object.freeze({}), active: true,
      approval: () => scope.get("approval"),
      standingMode: exec => sandboxPolicy?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session }).mode,
      signal: AbortSignal.any([lifetime.signal, this.lifetime.signal]),
      assertCurrent: exec => {
        shell.readCapability?.assertCurrent(exec);
      },
      unchanged: () => unchangedFields(definition, fields) && unchangedFields(registered, registeredFields)
        && unchangedFields(definition.output, outputFields) && JSON.stringify(definition.parameters) === parameters && JSON.stringify(definition.output.schema) === outputSchema,
    };
    let unregister: (() => void) | undefined, disposed = false;
    const managed: ManagedRegistration = { kind, scope, registration, shell, dispose: () => {
      if (disposed) return; disposed = true;
      this.permissions.revokeRegistration(registration); lifetime.abort(); this.registrations.delete(registered);
      unregister?.();
    } };
    this.registrations.set(registered, managed);
    try { unregister = originalTools.register(registered); }
    catch (error) { this.permissions.revokeRegistration(registration); lifetime.abort(); this.registrations.delete(registered); throw error; }
    if (disposed) { unregister(); return () => {}; }
    return scope.effect(() => managed.dispose);
  }

  coverage(agent?: Agent): readonly ManagedPermissionShellCoverage[] {
    return Object.freeze([...this.registrations.values()].filter(managed => managed.registration.active
      && !managed.registration.signal?.aborted && managed.registration.unchanged()
      && this.ctx.tools.get(managed.registration.registered.name, agent) === managed.registration.registered).map(managed => Object.freeze({
         name: managed.registration.registered.name, kind: managed.kind, boundary: "cooperative-body" as const, approval: "native-once" as const,
      })));
  }
  private managedTool(definition: ToolDefinition | undefined): ManagedToolRegistration | undefined {
    for (let entry = definition; entry; entry = entry.origin) {
      const registration = this.toolRegistrations.get(entry);
      if (registration) return registration;
    }
  }
  /** Actual visible non-Shell registrations, not executor readiness or co-location proof. */
  toolCoverage(agent?: Agent): readonly ManagedPermissionToolCoverage[] {
    if (!this.rules.status().mounted || this.lifetime.signal.aborted) return Object.freeze([]);
    return Object.freeze([...this.toolRegistrations.values()].filter(managed => !managed.signal.aborted && managed.unchanged()
      && this.managedTool(this.ctx.tools.get(managed.definition.name, agent)) === managed).map(managed => Object.freeze({
        name: managed.definition.name, kind: managed.kind, boundary: "tool-call-boundary" as const, approval: "native-once" as const,
        pathEvidence: managed.kind === "read" ? "native-fs" as const : managed.kind === "glob" || managed.kind === "grep" ? "requires-colocation" as const : "not-applicable" as const,
      })));
  }
  capabilities(agent?: Agent): NativePermissionCapabilityView {
    if (this.lifetime.signal.aborted) throw new PermissionRefusal("unavailable");
    return Object.freeze({ limits: NATIVE_PERMISSION_CAPABILITIES, runtime: this.rules.status(), tools: Object.freeze([
      ...this.coverage(agent).map(tool => Object.freeze({ name: tool.name, kind: "shell" as const, approval: tool.approval, scopedMemory: false as const })),
      ...this.toolCoverage(agent).map(tool => Object.freeze({ name: tool.name, kind: tool.kind, approval: tool.approval, scopedMemory: false as const })),
    ]) });
  }
  retire(): void {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort(); this.permissions.retire();
    for (const managed of [...this.registrations.values()]) managed.dispose();
    for (const managed of [...this.toolRegistrations.values()]) managed.dispose();
    for (const stock of [...this.stockRegistrations.values()]) stock.dispose();
  }
}
declare module "@deepseek-ai/cordis" { interface Context { dsmmPermissionController: DsmmPermissionController } }
/** Parent supplies the real existing Core collaborators and A's sole runtime-sync owner. */
export function installPermissionController(ctx: Context, options: PermissionControllerOptions): DsmmPermissionController {
  if (ctx.get("dsmmPermissionController") !== undefined) throw new PermissionRefusal("unavailable");
  return new DsmmPermissionController(ctx, options);
}
