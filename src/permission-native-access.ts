import { AsyncLocalStorage } from "node:async_hooks";
import { isAbsolute, resolve } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-working-directory";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ToolExecution } from "@deepseek-ai/dsh-tools";
import { PermissionRefusal } from "./permission-errors.js";

export function executionDirectory(exec: Readonly<ToolExecution>): string {
  if (exec.host !== undefined) return exec.host.cwd ?? "";
  const agent = exec.agent;
  return agent === undefined ? "" : agent.ctx.get("workingDirectory")?.get(agent.session) ?? agent.session.header.cwd ?? "";
}

export function commandDirectory(base: string, workdir: unknown): string {
  if (typeof workdir !== "string") return base;
  return !base || isAbsolute(workdir) ? workdir : resolve(base, workdir);
}

export async function ensureExecutionDirectory(exec: Readonly<ToolExecution>): Promise<string> {
  const agent = exec.agent;
  const service = exec.host === undefined ? agent?.ctx.get("workingDirectory") : undefined;
  return agent !== undefined && service !== undefined ? service.ensure(agent, exec.signal) : executionDirectory(exec);
}

/** The native body calls ensure again after approval. Recovery must not redirect an admitted call. */
export function directoryDispatch(ctx: Context) {
  const active = new AsyncLocalStorage<{ exec: Readonly<ToolExecution>; check: () => void }>();
  const dispose = ctx.on("working-directory/access", async ({ agent, path }, next) => {
    const current = active.getStore();
    if (path !== null || current?.exec.agent !== agent) return next();
    const directory = await next();
    current.check();
    if (directory !== executionDirectory(current.exec)) throw new PermissionRefusal("stale");
    return directory;
  }, { global: true });
  return { dispose, run<T>(exec: Readonly<ToolExecution>, check: () => void, next: () => Promise<T>): Promise<T> {
    check();
    return exec.host !== undefined || exec.agent === undefined ? next() : active.run({ exec, check }, next);
  } };
}

/** RC1 freezes the execution envelope, but the host and enclosing program are nested objects. */
export function captureExecutionTarget(exec: Readonly<ToolExecution>, directory: string | null = executionDirectory(exec)): () => void {
  const workspace = exec.agent?.session.header.cwd;
  const id = exec.host?.id, cwd = exec.host?.cwd, parentToken = exec.parent?.token;
  const parentId = exec.parent?.host?.id, parentCwd = exec.parent?.host?.cwd;
  return () => {
    if (directory !== null && (exec.agent?.session.header.cwd !== workspace || executionDirectory(exec) !== directory)) throw new PermissionRefusal("stale");
    if (exec.host?.id !== id || exec.host?.cwd !== cwd || exec.parent?.token !== parentToken
      || exec.parent?.host?.id !== parentId || exec.parent?.host?.cwd !== parentCwd) throw new PermissionRefusal("stale");
  };
}

export type NativePermissionMode = "workspace-write" | "danger-full-access";
export interface NativePermissionAccess {
  readonly standingFullAccess: boolean;
  /** An execution-local target authorized by a fulfilled original native request. */
  readonly approvedSandboxMode?: NativePermissionMode;
}

/** Public effective native policy only; requested tool arguments are never authority. */
export function nativeStandingFullAccess(ctx: Context, agent?: Agent): boolean {
  const sandbox = (agent?.ctx ?? ctx).get("sandboxPolicy");
  return sandbox?.resolve(agent === undefined ? {} : { session: agent.session }).mode === "danger-full-access";
}
