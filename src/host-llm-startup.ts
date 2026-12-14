import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Context, Service, symbols } from "@deepseek-ai/cordis";
import { AgentLoop } from "@deepseek-ai/dsh-agent-loop";
import type { Config as AgentLoopConfig } from "@deepseek-ai/dsh-agent-loop";
import type {} from "./runtime-integration.js";
import { DsmmAwareLlmRuntime } from "./host-llm.js";
import type { DsmmLlmHostOwner } from "./host-llm.js";
import type { DsmmPiAiOwnerOptions, DsmmPiAiProviderOwner } from "./native-pi-ai-wire.js";
import { createDsmmRoleLlmOwner } from "./role-llm-runtime.js";

export interface DsmmLlmColdStartupOptions {
  /** Validated loop settings. Create and resume Agents through ctx.agents after startup. */
  readonly agentLoop: AgentLoopConfig;
  readonly provider: DsmmPiAiOwnerOptions;
  /** Install routing/admission guards and return their exact live request owner before constructing the loop. */
  readonly establish?: (ctx: Context, providers: DsmmPiAiProviderOwner) => Promise<DsmmLlmHostOwner>;
}

export interface DsmmLlmColdStartup {
  /** Save this patch list as a profileContext.overlayPaths file before readProfilePatches so Settings recomposes the same layer. */
  readonly patches: readonly [{ readonly id: "agent-loop"; readonly disabled: true }, { readonly insert: readonly [{ readonly id: string; readonly name: string; readonly config: DsmmPiAiOwnerOptions["config"] }] }];
  /** Pass to the public dsh-app-boot prepare callback, before the standard profile entries mount. */
  prepare(ctx: Context): Promise<void>;
  /** Call after boot settlement. Missing dependencies are a startup refusal, never an implicit stock fallback. */
  assertReady(): { readonly loop: AgentLoop; readonly llm: DsmmAwareLlmRuntime; readonly provider: DsmmPiAiProviderOwner };
}

/**
 * Host-only cold composition. The profile must disable its original agent-loop
 * row and remove only this owner's routes from llm-pi-ai before mounting entries.
 * The standard MAIN, registries, persistence and other provider owners remain mounted.
 */
export function createDsmmLlmColdStartup(options: DsmmLlmColdStartupOptions): DsmmLlmColdStartup {
  let host: Context | undefined;
  let failure: unknown;
  let mounted: ReturnType<DsmmLlmColdStartup["assertReady"]> | undefined;
  let provider: DsmmPiAiProviderOwner | undefined;
  const dependencies = [...AgentLoop.inject, "dsmmProfileRuntime", "dsmmNativeAdmission", "sessionPersistence", "dsmmLlmProviderOwner"];
  const builtin = "dsmm-llm-provider-owner";
  return {
    patches: [{ id: "agent-loop", disabled: true }, { insert: [{ id: options.provider.settingsNamespace, name: `cordis:${builtin}`, config: options.provider.config }] }],
    async prepare(ctx) {
      const loader = ctx.get("loader");
      if (host !== undefined || ctx.get("agentLoop") !== undefined || loader === undefined || ctx.fiber.entry !== undefined || [...ctx.loader.entries()].length > 0) throw new Error("DSMM LLM composition must be installed exactly once before the Loader tree mounts");
      const profile = ctx.get("profileContext") as { installAnchor: string; overlayPaths: string[] } | undefined;
      if (!profile?.installAnchor || !profile.overlayPaths?.length) throw new Error("DSMM LLM startup requires a Host profile with overlay paths");
      host = ctx;
      const boot = await import(pathToFileURL(createRequire(profile.installAnchor).resolve("@deepseek-ai/dsh-app-boot")).href);
      const patches = profile.overlayPaths.flatMap(path => boot.loadOverlayPatches("dsmm", path)) as {
        id?: string; disabled?: boolean; insert?: { id: string; name: string }[];
      }[];
      if (!patches.some(patch => patch.id === "agent-loop" && patch.disabled === true)
        || !patches.some(patch => patch.insert?.some(entry => entry.id === options.provider.settingsNamespace && entry.name === `cordis:${builtin}`))) {
        throw new Error("DSMM LLM startup patches must be included in profileContext.overlayPaths before readProfilePatches");
      }
      const { createDsmmPiAiProviderPlugin } = await import("./native-pi-ai-wire.js");
      ctx.loader.builtins[builtin] = { default: createDsmmPiAiProviderPlugin(options.provider, owner => { provider = owner; }) };
      ctx.inject(dependencies, async scope => {
        try {
          if (scope.get("agentLoop") !== undefined || provider === undefined) throw new Error("DSMM LLM cold ownership was not established before AgentLoop");
          const admission = scope.get("dsmmNativeAdmission");
          if (admission === undefined || admission.lifetime.signal.aborted) throw new Error("DSMM admission guards are not ready");
          const original = scope.llm;
          const stock: typeof original = Reflect.get(original, symbols.original) ?? original;
          const isolated = scope.isolate("llm");
          const owner = await (options.establish ?? createDsmmRoleLlmOwner)(isolated, provider);
          const llm = new DsmmAwareLlmRuntime(isolated, stock, owner);
          // The isolated LLM is not visible to child plugins until this owning fiber settles.
          class OwnedLoop extends AgentLoop {
            static async start() {
              const loop = new OwnedLoop(isolated, options.agentLoop);
              await loop[Service.init]();
              return loop;
            }
          }
          const loop = await OwnedLoop.start();
          mounted = Object.freeze({ loop, llm, provider });
          scope.effect(() => () => { mounted = undefined; });
        } catch (error) { failure = error; throw error; }
      });
    },
    assertReady() {
      if (failure !== undefined) throw failure;
      if (mounted === undefined) {
        const missing = dependencies.filter(key => host?.get(key) === undefined);
        throw new Error(`DSMM LLM cold startup is not ready; missing dependencies: ${missing.join(", ") || "provider or admission establishment"}`);
      }
      return mounted;
    },
  };
}
