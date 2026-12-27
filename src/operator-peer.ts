import { createRequire } from "node:module";
import { Context, symbols } from "@deepseek-ai/cordis";
import type { HostConnectionHandle } from "@deepseek-ai/dsh-client-connection";
import type { PeerScope } from "@deepseek-ai/dsh-typert-protocol";
import { scopeOf } from "./native-scope.js";

/** The relay creates a native Peer under its carrier injection, outside DeviceHub. */
export function ownsRelayPeer(ctx: Context, peer: PeerScope): boolean {
  const entry = peer.ctx?.fiber.entry;
  const loader = ctx.get("loader");
  if (!entry || entry.options.name !== "ds-harness-remote" || !loader || ![...loader.entries()].includes(entry)
    || scopeOf(peer.ctx) !== peer || peer.ctx[Context.root] !== ctx[Context.root]
    || peer.principal.kind !== "owner" || peer.interactions !== "answer" || peer.signal.aborted
    || ctx.get("connection")?.allowsRemoteAuthorities !== false) return false;
  return (["connection", "settings", "typertGateway"] as const).every(key => {
    const service = peer.ctx.get(key), current = ctx.get(key);
    return service && current && (Reflect.get(service, symbols.original) ?? service) === (Reflect.get(current, symbols.original) ?? current);
  });
}

/** Desktop owns a separate Peer outside the Web login registry. */
function desktopOperator(connection: HostConnectionHandle, peer: PeerScope): boolean {
  const creator = peer.ctx.fiber.parent.fiber;
  if (creator.runtime?.name !== "host-authentication-desktop" || scopeOf(peer.ctx) !== peer) return false;
  const current = creator.ctx.get("connection");
  if (!current || (Reflect.get(current, symbols.original) ?? current) !== (Reflect.get(connection, symbols.original) ?? connection)) return false;
  // Plugin names alone do not identify the Desktop verifier.
  const sdk = createRequire(import.meta.resolve("@deepseek-ai/dsh-client-connection"));
  try {
    return creator.runtime.callback === sdk("@deepseek-ai/dsh-host-authentication-desktop").apply;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND") return false;
    throw error;
  }
}

export function ownsOperatorPeer(ctx: Context, connection: HostConnectionHandle | undefined, peer: PeerScope | undefined): connection is HostConnectionHandle {
  if (!connection || !peer || peer.signal.aborted || peer.principal.kind !== "owner" || peer.interactions !== "answer") return false;
  if (peer === connection.browserPeer || desktopOperator(connection, peer)) return true;
  const hub = ctx.get("deviceHub") as { lookup(peer: PeerScope): unknown } | undefined;
  return connection.allowsRemoteAuthorities === false && hub?.lookup(peer) !== undefined;
}
