import { createRequire } from "node:module";
import { symbols, type Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { ownsOperatorPeer, ownsRelayPeer } from "./operator-peer.js";

interface NativeCommands {
  execute(agent: Agent, line: string, attachments: readonly unknown[], signal: AbortSignal): Promise<unknown>;
}

const operators = new WeakMap<AbortSignal, { agent: Agent; check(): void }>();

export function sessionOperator(agent: Agent, signal?: AbortSignal) {
  const operator = signal && operators.get(signal);
  return operator?.agent === agent ? operator.check : undefined;
}

export async function installGoCommands(ctx: Context) {
  // Older profile patches disabled the stock entry. Keep those installations working.
  if (Reflect.get(ctx.fiber.entry?.options ?? {}, "dsmmGoCommands") === true && !ctx.get("commands")) {
    const sdk = createRequire(import.meta.resolve("@deepseek-ai/dsh-command-compact"));
    await ctx.plugin(sdk("@deepseek-ai/dsh-commands").CommandRuntime).await();
  }
  // Only the gateway's service receiver sees ctx.invocation. The native handler
  // gets the command signal but no peer, so bind the two for this execution only.
  ctx.inject(["commands", "typertGateway"], scope => {
    const commands = Reflect.get(scope.get("commands"), symbols.original);
    scope.accessor("commands:execute", {
      get(receiver: NativeCommands | undefined) {
        if (!receiver) return;
        const original = Reflect.get(receiver, symbols.original) as NativeCommands;
        const { execute } = original;
        const invocation = this.invocation;
        if (original !== commands || invocation?.service !== "commands" || invocation.request.method !== "execute") return execute;
        const { peer, request: { args } } = invocation;
        if (typeof args.line !== "string" || !/^\/dsmm(?:-status)?(?:\s|$)/u.test(args.line) || !peer.ctx) return execute;
        const connection = scope.get("connection");
        const owner = connection && (Reflect.get(connection, symbols.original) ?? connection);
        const authorized = () => {
          const current = scope.get("connection");
          return current && (Reflect.get(current, symbols.original) ?? current) === owner
            && current.allowsRemoteAuthorities === false && scope.get("webServer")?.host === "127.0.0.1" && scope.get("settings")?.writable === true
            && (ownsRelayPeer(scope, peer) || ownsOperatorPeer(scope, current, peer));
        };
        return async (agent: Agent, line: string, submittedAttachments: readonly unknown[], signal: AbortSignal) => {
          if (signal !== invocation.signal || agent.id !== args.agentId || line !== args.line || !authorized()) {
            return execute.call(receiver, agent, line, submittedAttachments, signal);
          }
          const scoped = AbortSignal.any([signal, peer.signal]);
          operators.set(scoped, { agent, check() {
            scoped.throwIfAborted();
            if (!authorized()) throw new Error("Session operator unavailable");
          } });
          try { return await execute.call(receiver, agent, line, submittedAttachments, scoped); }
          finally { operators.delete(scoped); }
        };
      }
    });
  });
}
