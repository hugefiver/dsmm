import { symbols, type Context } from "@deepseek-ai/cordis";
import type { HostConnectionHandle } from "@deepseek-ai/dsh-client-connection";
import type { PeerScope } from "@deepseek-ai/dsh-typert-protocol";
import { scopeOf } from "./native-scope.js";

/** Desktop owns a separate Peer outside the Web login registry. */
function desktopOperator(connection: HostConnectionHandle, peer: PeerScope): boolean {
  const creator = peer.ctx.fiber.parent.fiber;
  if (creator.runtime?.name !== "host-authentication-desktop" || scopeOf(peer.ctx) !== peer) return false;
  const current = creator.ctx.get("connection");
  if (!current || (Reflect.get(current, symbols.original) ?? current) !== (Reflect.get(connection, symbols.original) ?? connection)) return false;
  return true;
}

export function ownsOperatorPeer(ctx: Context, connection: HostConnectionHandle | undefined, peer: PeerScope | undefined): connection is HostConnectionHandle {
  if (!connection || !peer || peer.signal.aborted || peer.principal.kind !== "owner" || peer.interactions !== "answer") return false;
  if (peer === connection.browserPeer || desktopOperator(connection, peer)) return true;
  const hub = ctx.get("deviceHub") as { lookup(peer: PeerScope): unknown } | undefined;
  return connection.allowsRemoteAuthorities === false && hub?.lookup(peer) !== undefined;
}
