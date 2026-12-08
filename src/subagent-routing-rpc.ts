import { symbols } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import type { HostConnectionHandle } from "@deepseek-ai/dsh-client-connection";
import type {} from "@deepseek-ai/dsh-typert-registry";
import { parseProfileErrorInfo } from "./profile-remote.js";
import { assertLocalSettingsOperator } from "./profile-rpc.js";
import { DsmmProfileError, profileErrorInfo } from "./profiles.js";
import { SUBAGENT_ROUTING_HOST } from "./subagent-routing-remote.js";
import type { DsmmSubagentRoutingRuntime } from "./subagent-routing-runtime.js";
import type {
  SubagentRoutingProfileDeleteRequest,
  SubagentRoutingProfileReadResult,
  SubagentRoutingProfileSaveRequest,
  SubagentRoutingProfileSelectRequest,
  SubagentRoutingProfileSnapshot,
} from "./subagent-routing-types.js";

export class DsmmSubagentRoutingHost extends TypertRemoteService {
  private readonly lifetime = new AbortController();

  constructor(ctx: Context, private readonly runtime: DsmmSubagentRoutingRuntime) {
    super(ctx, "dsmmSubagentRouting");
    ctx.effect(() => () => this.lifetime.abort(), "dsmmSubagentRouting: cancel scoped operations");
  }

  private async invoke<T>(operation: () => Promise<T>): Promise<T> {
    const invocation = this.ctx.invocation;
    if (invocation === undefined || invocation.peer === undefined) {
      throw new RemoteError("dsmm-profiles/peer-required", "Use Subagent Routing Profiles through the native Host connection.", {});
    }
    invocation.signal.throwIfAborted();
    invocation.peer.signal.throwIfAborted();
    try { return await operation(); }
    catch (error) { throw new RemoteError("dsmm-profiles/refused", "The Host refused the subagent routing profile operation.", parseProfileErrorInfo(profileErrorInfo(error))); }
  }

  private captureAuthority(): () => void {
    assertLocalSettingsOperator(this.ctx);
    const invocation = this.ctx.invocation!;
    const connection = this.ctx.get("connection") as HostConnectionHandle;
    const owner: unknown = Reflect.get(connection, symbols.original) ?? connection;
    const signal = AbortSignal.any([invocation.signal, invocation.peer.signal, this.lifetime.signal]);
    return (): void => {
      if (signal.aborted) throw new DsmmProfileError("cancelled", "The subagent routing profile operation was cancelled before commit.");
      assertLocalSettingsOperator(this.ctx);
      const current = this.ctx.get("connection") as HostConnectionHandle;
      if ((Reflect.get(current, symbols.original) ?? current) !== owner) {
        throw new DsmmProfileError("not-owned", "The operator connection changed before commit.");
      }
    };
  }

  @Remote
  describe(): Promise<SubagentRoutingProfileSnapshot> {
    return this.invoke(() => this.runtime.describe());
  }

  @Remote
  read(id: string): Promise<SubagentRoutingProfileReadResult> {
    return this.invoke(() => this.runtime.read(id));
  }

  @Remote
  save(request: SubagentRoutingProfileSaveRequest): Promise<SubagentRoutingProfileReadResult> {
    return this.invoke(() => this.runtime.save(request, this.captureAuthority()));
  }

  @Remote
  select(request: SubagentRoutingProfileSelectRequest): Promise<SubagentRoutingProfileSnapshot> {
    return this.invoke(() => this.runtime.select(request, this.captureAuthority()));
  }

  @Remote
  delete(request: SubagentRoutingProfileDeleteRequest): Promise<SubagentRoutingProfileSnapshot> {
    return this.invoke(() => this.runtime.delete(request, this.captureAuthority()));
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    dsmmSubagentRouting: DsmmSubagentRoutingHost;
  }
}

export function registerSubagentRoutingRpc(ctx: Context, runtime: DsmmSubagentRoutingRuntime): DsmmSubagentRoutingHost {
  const host = new DsmmSubagentRoutingHost(ctx, runtime);
  ctx.typert.register(SUBAGENT_ROUTING_HOST);
  return host;
}
