import { symbols } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { ownsOperatorPeer } from "./operator-peer.js";
import type { HostConnectionHandle } from "@deepseek-ai/dsh-client-connection";
import type {} from "@deepseek-ai/dsh-typert-registry";
import { parseProfileErrorInfo } from "./profile-remote.js";
import { assertLocalSettingsOperator } from "./profile-rpc.js";
import { DsmmProfileError, profileErrorInfo } from "./profiles.js";
import { nativeIsOwnedBy, nativeRoots } from "./native-ownership.js";
import type { DshAgent, DshAgentsRegistry } from "./dsh-types.js";
import type { DsmmSettings } from "./settings.js";
import { SUBAGENT_ROUTING_HOST } from "./subagent-routing-remote.js";
import type { DsmmSubagentRoutingRuntime } from "./subagent-routing-runtime.js";
import type {
  SubagentRoutingProfileDeleteRequest,
  SubagentRoutingProfileReadResult,
  SubagentRoutingProfileSaveRequest,
  SubagentRoutingProfileSelectRequest,
  SubagentRoutingProfileSnapshot,
  SubagentRoutingSessionSnapshot,
  SubagentRoutingSessionUpdateRequest,
} from "./subagent-routing-types.js";

export class DsmmSubagentRoutingHost extends TypertRemoteService {
  private readonly lifetime = new AbortController();

  constructor(
    ctx: Context,
    private readonly runtime: DsmmSubagentRoutingRuntime,
    private readonly getSettings?: (agent?: DshAgent) => DsmmSettings,
  ) {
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

  private async invokeSession<T>(
    sessionId: string,
    operation: (agent: DshAgent, assertAuthority: () => void) => Promise<T>,
    readOnly = false,
  ): Promise<T> {
    return this.invoke(async () => {
      const invocation = this.ctx.invocation!;
      const connection = this.ctx.get("connection") as HostConnectionHandle | undefined;
      if (!ownsOperatorPeer(this.ctx, connection, invocation.peer)) {
        throw new DsmmProfileError("not-owned", "The native Host operator must own this session routing operation.");
      }
      const connectionOwner: unknown = Reflect.get(connection, symbols.original) ?? connection;
      const signal = AbortSignal.any([invocation.signal, invocation.peer.signal, this.lifetime.signal]);
      const checkAuthority = (): DshAgentsRegistry => {
        if (signal.aborted) throw new DsmmProfileError("cancelled", "The session routing operation was cancelled.");
        if (!readOnly) assertLocalSettingsOperator(this.ctx);
        const currentConnection = this.ctx.get("connection") as HostConnectionHandle | undefined;
        const currentOwner: unknown = currentConnection === undefined ? undefined : Reflect.get(currentConnection, symbols.original) ?? currentConnection;
        if (currentOwner !== connectionOwner || !ownsOperatorPeer(this.ctx, currentConnection, invocation.peer)) {
          throw new DsmmProfileError("not-owned", "The native Host operator connection is no longer active.");
        }
        const agents = this.ctx.get("agents") as DshAgentsRegistry | undefined;
        if (agents === undefined || typeof agents.get !== "function" || typeof agents.list !== "function") {
          throw new DsmmProfileError("unavailable", "Native session authority is unavailable.");
        }
        return agents;
      };
      const agents = checkAuthority();
      const agent = agents.get(sessionId);
      if (agent === undefined) throw new DsmmProfileError("unavailable", "Session admission is unknown; configuration queries never resume history.", "sessionId");
      const checkCaptured = (): void => {
        const current = checkAuthority();
        if (agent.id !== sessionId || agent.session.id !== sessionId || current.get(sessionId) !== agent
          || agent.session.header?.origin === "subagent" || !nativeRoots(current).includes(agent)
          || current.list().some(owner => owner !== agent && nativeIsOwnedBy(current, sessionId, owner))) {
          throw new DsmmProfileError("not-owned", "Only an exact live ordinary root session can change routing configuration.", "sessionId");
        }
      };
      checkCaptured();
      const result = await operation(agent, checkCaptured);
      if (readOnly) checkCaptured();
      return result;
    });
  }

  private settings(agent: DshAgent): DsmmSettings {
    if (this.getSettings === undefined) throw new DsmmProfileError("unavailable", "Session routing settings are unavailable.");
    return this.getSettings(agent);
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

  @Remote
  describeSession(sessionId: string): Promise<SubagentRoutingSessionSnapshot> {
    return this.invokeSession(sessionId, agent => {
      const connection = this.ctx.get("connection") as HostConnectionHandle | undefined;
      const webServer = this.ctx.get("webServer") as { host?: string } | undefined;
      const settings = this.ctx.get("settings") as { writable?: boolean } | undefined;
      const canModify = ownsOperatorPeer(this.ctx, connection, this.ctx.invocation?.peer)
        && webServer?.host === "127.0.0.1" && settings?.writable === true;
      return this.runtime.describeSession(agent, this.settings(agent), canModify);
    }, true);
  }

  @Remote
  updateSession(sessionId: string, request: SubagentRoutingSessionUpdateRequest): Promise<SubagentRoutingSessionSnapshot> {
    if (request.sessionId !== sessionId) {
      return this.invoke(async () => { throw new DsmmProfileError("validation", "The requested session identities must match.", "sessionId"); });
    }
    return this.invokeSession(sessionId, (agent, assertAuthority) =>
      this.runtime.updateSession(agent, request, this.settings(agent), assertAuthority));
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    dsmmSubagentRouting: DsmmSubagentRoutingHost;
  }
}

export function registerSubagentRoutingRpc(
  ctx: Context,
  runtime: DsmmSubagentRoutingRuntime,
  getSettings?: (agent?: DshAgent) => DsmmSettings,
): DsmmSubagentRoutingHost {
  const host = new DsmmSubagentRoutingHost(ctx, runtime, getSettings);
  ctx.typert.register(SUBAGENT_ROUTING_HOST);
  return host;
}
