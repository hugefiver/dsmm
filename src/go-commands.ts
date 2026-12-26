import { createRequire } from "node:module";
import { symbols, type Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { ownsOperatorPeer, ownsRelayPeer } from "./operator-peer.js";

interface NativeCommands {
  ctx: Context;
  execute(agent: Agent, line: string, attachments: readonly unknown[], signal: AbortSignal): Promise<unknown>;
}

const operators = new WeakMap<AbortSignal, { agent: Agent; check(): void }>();

export function sessionOperator(agent: Agent, signal?: AbortSignal) {
  const operator = signal && operators.get(signal);
  return operator?.agent === agent ? operator.check : undefined;
}

export async function installGoCommands(ctx: Context) {
  const sdk = createRequire(import.meta.resolve("@deepseek-ai/dsh-command-compact"));
  const { CommandRuntime }: { CommandRuntime: new (ctx: Context) => NativeCommands } = sdk("@deepseek-ai/dsh-commands");
  class GoCommands extends CommandRuntime {
    // Typert source-mode dispatch uses these parameter names as wire keys.
    override async execute(agent: Agent, line: string, submittedAttachments: readonly unknown[], signal: AbortSignal) {
      const invocation = this.ctx.invocation;
      if (!invocation || !/^\/dsmm(?:-status)?(?:\s|$)/u.test(line)) return super.execute(agent, line, submittedAttachments, signal);
      const { peer } = invocation;
      const connection = this.ctx.get("connection");
      const owner = connection && (Reflect.get(connection, symbols.original) ?? connection);
      // Gateway cancellation signals may be shared. Only this command gets this signal.
      const scoped = AbortSignal.any([signal, peer.signal]);
      const authorized = () => {
        const current = this.ctx.get("connection");
        return current && (Reflect.get(current, symbols.original) ?? current) === owner
          && this.ctx.get("webServer")?.host === "127.0.0.1" && this.ctx.get("settings")?.writable === true
          && (ownsRelayPeer(this.ctx, peer) || ownsOperatorPeer(this.ctx, current, peer));
      };
      if (!peer.ctx || !authorized()) return super.execute(agent, line, submittedAttachments, signal);
      const check = () => {
        scoped.throwIfAborted();
        if (!authorized()) throw new Error("Session operator unavailable");
      };
      operators.set(scoped, { agent, check });
      try { return await super.execute(agent, line, submittedAttachments, scoped); }
      finally { operators.delete(scoped); }
    }
  }
  await ctx.plugin(GoCommands).await();
}
