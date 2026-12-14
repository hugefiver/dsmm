import type { Context } from "@deepseek-ai/cordis";
import { PtcToolRegistry, type Config } from "@deepseek-ai/dsh-tool-registry-ptc";
import { RUN_CODE_NAME } from "@deepseek-ai/dsh-tools";
import { ptcRoots } from "./ptc-roots.js";

export { Config, inject } from "@deepseek-ai/dsh-tool-registry-ptc";
export const name = "dsmm-ptc";

export function apply(ctx: Context, config: Config): void {
  const registry = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, config, host: "bound" });
  const entry = registry.get(RUN_CODE_NAME)!;
  ctx.effect(function* () {
    ptcRoots.set(entry, registry);
    yield () => { ptcRoots.delete(entry); };
    yield registry.mountRoot();
  }, "dsmm-ptc.root");
}
