import type { Context } from "@deepseek-ai/cordis";
import type { HostConnectionHandle } from "@deepseek-ai/dsh-client-connection";
import type { PeerScope } from "@deepseek-ai/dsh-typert-protocol";

/** RC1 reserves browserPeer for in-process calls. DeviceHub binds each Web login by exact Peer identity. */
export function ownsOperatorPeer(ctx: Context, connection: HostConnectionHandle | undefined, peer: PeerScope | undefined): connection is HostConnectionHandle {
  if (!connection || !peer || peer.principal.kind !== "owner" || peer.interactions !== "answer") return false;
  if (peer === connection.browserPeer) return true;
  const hub = ctx.get("deviceHub") as { lookup(peer: PeerScope): unknown } | undefined;
  return connection.allowsRemoteAuthorities === false && hub?.lookup(peer) !== undefined;
}
