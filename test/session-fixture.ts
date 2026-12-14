import { Context } from "@deepseek-ai/cordis";
import { buildSessionHeader, checkSessionLog } from "@deepseek-ai/dsh-session";
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionMessageProjection } from "@deepseek-ai/dsh-session";
import { ArraySessionData, SessionDataService } from "@deepseek-ai/dsh-session-data";
import type { SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions } from "@deepseek-ai/dsh-session-data";
import { Session, SessionStore } from "@deepseek-ai/dsh-session-store";
import { TypertRegistry } from "@deepseek-ai/dsh-typert-registry";

class MemorySessionData extends SessionDataService {
  protected createData(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData> {
    const log = checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, "snapshot");
    return Promise.resolve(new ArraySessionData(log, this));
  }

  open(_id: SessionId, _options: SessionDataWriteOptions | SessionDataReadOptions): Promise<never> {
    return Promise.reject(new Error("the synchronous session fixture has no stored sessions"));
  }
}

// Array data is synchronous; the real Store registers RC1's derived Session states on its provider.
const context = new Context();
await context.plugin(TypertRegistry).await();
await context.plugin(MemorySessionData).await();
await context.plugin(SessionStore).await();
const sessionData = context.get("sessionData")!;

export function createSession(
  id: SessionId,
  seed?: readonly SessionEvent[],
  header?: SessionHeader,
  inheritedEventCount?: SessionLogOffset,
  projections?: readonly SessionMessageProjection[],
): Session {
  const data = new ArraySessionData(checkSessionLog(id, header ?? buildSessionHeader(id), seed, inheritedEventCount, "snapshot"), sessionData);
  return Session.fromData(data, { mode: "create", ...(projections === undefined ? {} : { projections }) });
}
