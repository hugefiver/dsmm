import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-api-gateway/client";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-settings/client";
import type {} from "@deepseek-ai/dsh-api-session-controller/client";
import type {} from "@deepseek-ai/dsh-api-session-controller/remote";
import type {} from "@deepseek-ai/dsh-api-settings-controller/remote";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-model-selection/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type { ISessions } from "@deepseek-ai/dsh-api-session-controller/client";
import type { HostObservable } from "@deepseek-ai/dsh-client-ui-slots/client";
import { TYPERT_REMOTE } from "../profile-remote.js";
import { ProfilesController } from "./controller.js";
import { NS, en, zh } from "./locales.js";
import { ProfilesSection } from "./ProfilesSection.js";
import { PROFILE_STYLES } from "./styles.js";
import { SessionProfiles } from "./SessionProfiles.js";
import type {} from "./plugins-contract.js";
import { DeploymentController } from "./deployment-controller.js";
import { DeploymentPage } from "./DeploymentPage.js";
import { deploymentWorkspace } from "./deployment-workspace.js";
import { DEPLOYMENT_NS, deploymentEn, deploymentZh } from "./deployment-locales.js";
import type { ConnectionHandle } from "@deepseek-ai/dsh-client-connection/client";
import { ROLE_CONTROL_REMOTE } from "../role-control-remote.js";
import { SUBAGENT_ROUTING_REMOTE } from "../subagent-routing-remote.js";
import { SubagentRoutingController } from "./subagent-routing-controller.js";
import type { SubagentRoutingViewSnapshot } from "./subagent-routing-controller.js";
import type { SubagentRoutingSessionProfileScope } from "../subagent-routing-types.js";
import { SubagentRoutingSection } from "./SubagentRoutingSection.js";
import { SUBAGENT_ROUTING_NS, subagentRoutingEn, subagentRoutingZh } from "./subagent-routing-locales.js";
import { PERMISSION_REMOTE } from "../permission-remote.js";
import { permissionClient } from "./permission-client.js";
import { bindPermissionSession } from "./permission-session.js";
import { PermissionController } from "./permission-controller.js";
import { PERMISSIONS_NS, permissionEn, permissionZh } from "./permission-locales.js";
import { registerRoleToolViews } from "./RoleToolView.js";
import { RoleCallObservationController } from "./role-call-observations.js";
import { profileBlankNative } from "./profile-blank.js";
import type { ProfileBlankServices } from "./profile-blank.js";

export { ProfilesController, NEW_PROFILE_CONTENT } from "./controller.js";
export type { ProfilesActions, ProfilesViewSnapshot, ProfilesIssue, SessionApplyOptions, ProfileModelSelectorRemote } from "./controller.js";
export { ProfilesSection } from "./ProfilesSection.js";
export type { ProfilesSectionProps, ProfilesInjected } from "./ProfilesSection.js";
export { NS, en, zh } from "./locales.js";
export { TYPERT_REMOTE } from "../profile-remote.js";
export { SessionProfiles } from "./SessionProfiles.js";
export type { SessionProfilesProps } from "./SessionProfiles.js";
export { structuredDocument, editStructuredPath, moveFallback } from "./structured.js";
export { ROLE_CONTROL_REMOTE } from "../role-control-remote.js";
export { SUBAGENT_ROUTING_REMOTE } from "../subagent-routing-remote.js";
export { SubagentRoutingController, createStarterRoutingJsonc } from "./subagent-routing-controller.js";
export type { SubagentRoutingActions, SubagentRoutingViewSnapshot, SubagentRoutingIssue, SubagentRoutingNotice, DifficultyOverrideMode } from "./subagent-routing-controller.js";
export { SubagentRoutingSection } from "./SubagentRoutingSection.js";
export type { SubagentRoutingSectionProps, SubagentRoutingInjected } from "./SubagentRoutingSection.js";
export { SUBAGENT_ROUTING_NS, subagentRoutingEn, subagentRoutingZh } from "./subagent-routing-locales.js";
export {
  parseStructuredRoutingDocument,
  editRoutingPath,
  moveRoutingChainItem,
  editRoutingRouteModel,
  editRoutingRouteAlias,
  editRoutingAlias,
  removeRoutingAlias,
  isDirectRouteEntry,
  isAliasRouteEntry,
} from "./subagent-routing-structured.js";

/** No self-dependency on a namespace that this contribution has not mounted. */
export const inject = ["slots", "locale", "remote"] as const;

export async function apply(ctx: Context): Promise<void> {
  const roleCalls = new RoleCallObservationController();
  registerRoleToolViews(ctx, roleCalls);
  ctx.effect(() => () => roleCalls.dispose(), "dsmm: role call observations");
  await ctx.remote.$mount(TYPERT_REMOTE);
  await ctx.remote.$mount(ROLE_CONTROL_REMOTE);
  await ctx.remote.$mount(SUBAGENT_ROUTING_REMOTE);
  await ctx.remote.$mount(PERMISSION_REMOTE);
  const permissions = new PermissionController();
  ctx.effect(() => () => permissions.dispose(), "dsmm: permission controls");
  ctx.effect(() => ctx.locale.register(PERMISSIONS_NS, { en: permissionEn, zh: permissionZh }), "dsmm: permission locale");
  void ctx.inject(["connection"], connectionCtx => {
    const handle = connectionCtx.connection as unknown as ConnectionHandle, invoke = permissionClient(handle);
    const update = () => { const generation = handle.generation.getSnapshot(); permissions.bindConnection(generation === undefined ? null : invoke, generation); };
    update(); connectionCtx.effect(() => handle.generation.subscribe(update));
    connectionCtx.effect(() => () => permissions.bindConnection(null), "dsmm: permission connection withdrawal");
  });
  void ctx.inject(["connection", "remote.dsmmChildren"], connectionCtx => {
    const handle = connectionCtx.connection as unknown as ConnectionHandle;
    let active = true, observedGeneration: ReturnType<typeof handle.generation.getSnapshot>;
    let unbindRoleCalls: (() => void) | undefined, stopReady: (() => void) | undefined;
    const update = () => {
      if (!active) return;
      const generation = handle.generation.getSnapshot();
      if (generation === observedGeneration) return;
      stopReady?.(); unbindRoleCalls?.();
      stopReady = undefined; unbindRoleCalls = undefined; observedGeneration = generation;
      if (generation === undefined) return;
      unbindRoleCalls = roleCalls.bindConnection(connectionCtx.remote, (sessionId, signal) => connectionCtx.remote.dsmmChildren.observe(sessionId, signal));
      stopReady = connectionCtx.remote.$on("api-session/added", summary => {
        if (!active || observedGeneration !== generation || handle.generation.getSnapshot() !== generation) return;
        roleCalls.observeSessionAvailability(summary.sessionId, summary.agentAvailable);
      });
    };
    update(); connectionCtx.effect(() => handle.generation.subscribe(update));
    connectionCtx.effect(() => () => {
      active = false; stopReady?.(); unbindRoleCalls?.();
    }, "dsmm: role call connection withdrawal");
  });
  void ctx.inject(["uiSession", "sessions"], sessionCtx => {
    const source = sessionCtx.uiSession.adapter.current, sessions = sessionCtx.sessions as unknown as ISessions;
    sessionCtx.effect(() => bindPermissionSession(source, sessions, permissions), "dsmm: permission native session withdrawal");
  });
  let deployment: DeploymentController | null = null;
  let profiles: ProfilesController | null = null;
  let routingController: SubagentRoutingController | null = null;
  let stopRoutingBridge: (() => void) | null = null;
  const routingBridgeListeners = new Set<() => void>();
  const notifyRoutingBridge = () => {
    for (const listener of routingBridgeListeners) listener();
  };
  const attachRoutingBridge = (next: SubagentRoutingController | null) => {
    stopRoutingBridge?.();
    stopRoutingBridge = null;
    routingController = next;
    if (next !== null) stopRoutingBridge = next.store.subscribe(notifyRoutingBridge);
    notifyRoutingBridge();
  };
  const routingBridgeStore: HostObservable<SubagentRoutingViewSnapshot | null> = {
    getSnapshot: () => routingController?.store.getSnapshot() ?? null,
    subscribe: (listener) => {
      routingBridgeListeners.add(listener);
      return () => { routingBridgeListeners.delete(listener); };
    },
  };
  ctx.effect(() => () => { attachRoutingBridge(null); routingBridgeListeners.clear(); }, "dsmm: routing header bridge");
  // This core-owned graph must not depend on DW, named profiles or a session.
  await ctx.inject(["remote.dsmmConfig"], (coreCtx) => {
    const core = new DeploymentController(coreCtx.remote.dsmmConfig, "global");
    const workspace = deploymentWorkspace(core, permissions);
    void coreCtx.inject(["connection"], connectionCtx => {
      core.bindConnection((connectionCtx.connection as unknown as ConnectionHandle).generation);
      void core.refresh();
    });
    deployment = core;
    if (profiles !== null) core.setSession(profiles.store.getSnapshot().session);
    coreCtx.effect(() => () => { deployment = null; workspace.dispose(); core.dispose(); }, "dsmm: core settings editor");
    coreCtx.effect(() => coreCtx.locale.register(DEPLOYMENT_NS, { en: deploymentEn, zh: deploymentZh }), "dsmm: core locale");
    coreCtx.effect(() => {
      const style = document.createElement("style"); style.dataset.dsmmSettings = ""; style.textContent = PROFILE_STYLES;
      document.head.append(style); return () => style.remove();
    }, "dsmm: core styles");
    const t = coreCtx.locale.bind(DEPLOYMENT_NS);
    const inject = () => ({ core, remote: coreCtx.remote.dsmmConfig, workspace, permissionsT: coreCtx.locale.bind(PERMISSIONS_NS) });
    coreCtx.slots.inject("plugins.bundle.config", () => coreCtx.slots.register({ name: "plugins.bundle.config", key: "@dsmm/dsmm", locale: DEPLOYMENT_NS, inject }, DeploymentPage));
    coreCtx.slots.inject("settings.section", () => coreCtx.slots.register({
      name: "settings.section", id: "dsmm-deployment", order: 29,
      label: () => t("settingsSection"), locale: DEPLOYMENT_NS,
      inject: () => ({ ...inject(), view: "page" as const }),
    }, DeploymentPage));
    // The canonical bundle owner passes only view. Namespace comes from the authenticated snapshot.
    void coreCtx.inject(["configForms"], formCtx => {
      workspace.bindForms(formCtx.configForms);
      formCtx.effect(() => () => workspace.bindForms(null));
    });
    void core.refresh();
  });
  await ctx.inject(["remote.dsmmProfiles"], (profileCtx) => {
    const controller = new ProfilesController(profileCtx.remote.dsmmProfiles);
    void profileCtx.inject(["connection"], connectionCtx => {
      controller.bindConnection((connectionCtx.connection as unknown as ConnectionHandle).generation);
      void controller.refresh();
      connectionCtx.effect(() => () => controller.bindConnection(null), "dsmm: profile connection withdrawal");
    });
    profiles = controller;
    profileCtx.effect(() => controller.store.subscribe(() => { deployment?.setSession(controller.store.getSnapshot().session); }));
    profileCtx.effect(() => () => { profiles = null; deployment?.setSession(null); });
    profileCtx.effect(() => () => controller.dispose(), "dsmm: profile editor");
    profileCtx.effect(() => profileCtx.locale.register(NS, { en, zh }), "dsmm: profile locale");
    profileCtx.effect(() => {
      const style = document.createElement("style");
      style.dataset.dsmmProfiles = "";
      style.textContent = PROFILE_STYLES;
      document.head.append(style);
      return () => style.remove();
    }, "dsmm: profile styles");
    const t = profileCtx.locale.bind(NS);
    void profileCtx.inject(["conversation"], conversationCtx => {
      controller.attachComposerBlocks(conversationCtx.conversation.blocks, () => t("sessionSelectionBlock"));
      conversationCtx.effect(() => () => controller.attachComposerBlocks(null), "dsmm: profile composer block lifetime");
    });
    void profileCtx.inject(["uiWorkspace", "workspaces", "layout", "sessions", "uiSession"], blankCtx => {
      controller.attachBlankNative(profileBlankNative(blankCtx as unknown as ProfileBlankServices));
      blankCtx.effect(() => () => controller.attachBlankNative(null), "dsmm: native blank preparation lifetime");
    });
    profileCtx.slots.inject("settings.section", () => profileCtx.slots.register({
      name: "settings.section", id: "dsmm-profiles", order: 30,
      label: () => t("title"), locale: NS,
      inject: () => ({ hooks: { profiles: controller.store }, ...controller.actions }),
    }, ProfilesSection));
    let inputToolbarMountCount = 0;
    const inputToolbarListeners = new Set<() => void>();
    const notifyInputToolbarMounted = () => {
      for (const listener of inputToolbarListeners) listener();
    };
    const inputToolbarMounted: HostObservable<boolean> = {
      getSnapshot: () => inputToolbarMountCount > 0,
      subscribe: (listener) => {
        inputToolbarListeners.add(listener);
        return () => { inputToolbarListeners.delete(listener); };
      },
    };
    const acquireInputToolbarMount = (): (() => void) => {
      let active = true;
      const wasMounted = inputToolbarMountCount > 0;
      inputToolbarMountCount += 1;
      if (!wasMounted) notifyInputToolbarMounted();
      return () => {
        if (!active) return;
        active = false;
        inputToolbarMountCount = Math.max(0, inputToolbarMountCount - 1);
        if (inputToolbarMountCount === 0) notifyInputToolbarMounted();
      };
    };
    profileCtx.effect(() => () => {
      inputToolbarMountCount = 0;
      inputToolbarListeners.clear();
    }, "dsmm: input toolbar mount state");
    const sessionMenuInject = (placement: "input" | "header") => ({
      placement,
      hooks: { profiles: controller.store, routing: routingBridgeStore, inputToolbarMounted },
      ...controller.actions,
      readRoutingView: () => routingBridgeStore.getSnapshot(),
      setRoutingEnabled: (enabled: boolean | null) => routingController?.setSessionEnabled(enabled) ?? Promise.resolve(),
      setRoutingProfile: (scope: SubagentRoutingSessionProfileScope, profileId?: string | null) => routingController?.setSessionProfile(scope, profileId) ?? Promise.resolve(),
      refreshRouting: () => routingController?.refresh() ?? Promise.resolve(),
      observeRoleCalls: (sessionId: string) => roleCalls.source(sessionId),
      ...(placement === "input" ? { acquireInputToolbarMount } : {}),
    });
    // Primary native Desktop/Web session dropdown in the composer toolbar.
    profileCtx.slots.inject("conversation.input.left", () => profileCtx.slots.register({
      name: "conversation.input.left", id: "dsmm-session-controls", order: 20, locale: NS,
      inject: () => sessionMenuInject("input"),
    }, SessionProfiles));
    // Lowest numeric priority wins in native SlotCore. This root-scoped
    // fallback never replaces ordinary native/plugin leading navigation.
    profileCtx.slots.inject("conversation.header.leading", () => profileCtx.slots.register({
      name: "conversation.header.leading", priority: Number.MAX_SAFE_INTEGER, locale: NS,
      inject: () => sessionMenuInject("header"),
    }, SessionProfiles));
    // Optional native services have their own lifetime. Do not await them or
    // make sessionless Settings depend on a Conversation/session provider.
    void profileCtx.inject(["remote.models"], (catalogCtx) => {
      controller.attachCatalog(catalogCtx.remote.models);
      catalogCtx.effect(() => () => controller.attachCatalog(null), "dsmm: native catalog lifetime");
    });
    void profileCtx.inject(["remote.session"], (selectorCtx) => {
      controller.attachModelSelector(selectorCtx.remote.session);
      selectorCtx.effect(() => () => controller.attachModelSelector(null), "dsmm: native selector lifetime");
    });
    void profileCtx.inject(["uiSession", "sessions", "connection"], (sessionCtx) => {
      const source = sessionCtx.uiSession.adapter.current;
      // This adapter compiles with both Host and Client Cordis declarations;
      // the injected browser service has the public Client Sessions face.
      const nativeSessions = sessionCtx.sessions as unknown as ISessions;
      const connection = (sessionCtx.connection as unknown as ConnectionHandle).generation;
      let attached: ReturnType<ISessions["binding"]>;
      sessionCtx.effect(() => {
        let stopReady: (() => void) | undefined;
        const subscribe = () => {
          stopReady?.();
          const generation = connection.getSnapshot();
          stopReady = generation === undefined ? undefined : sessionCtx.remote.$on("api-session/added", summary => {
            const binding = source.getSnapshot();
            if (connection.getSnapshot() !== generation || binding.key !== summary.sessionId || attached === undefined || nativeSessions.binding(summary.sessionId) !== attached) return;
            controller.observeSessionAvailability(summary.sessionId, attached.session, summary.agentAvailable);
          });
        };
        subscribe();
        const stopConnection = connection.subscribe(subscribe);
        return () => { stopConnection(); stopReady?.(); };
      }, "dsmm: native Agent readiness");
      const update = () => {
        const binding = source.getSnapshot();
        const nativeBinding = binding.key === undefined ? undefined : nativeSessions.binding(binding.key as SessionId);
        attached = nativeBinding;
        const child = binding.key !== undefined && nativeSessions.list.getSnapshot().byId[binding.key as SessionId]?.origin === "subagent";
        controller.attachSessionSource(binding.key ?? null, nativeBinding?.session ?? null, nativeBinding ?? null, child);
        controller.setSession(binding.key ?? null);
        controller.attachModelSelectionSource(binding.key ?? null, binding.key === undefined ? null : binding.keyedHooks.projection?.("modelSelection") ?? null);
        controller.attachModelEventSource(binding.key ?? null, nativeBinding?.eventSource ?? null);
      };
      sessionCtx.effect(() => source.subscribe(update), "dsmm: current native session");
      sessionCtx.effect(() => nativeSessions.list.subscribe(update), "dsmm: native profile session origin");
      update();
      sessionCtx.effect(() => () => { controller.attachModelSelectionSource(null, null); controller.attachModelEventSource(null, null); controller.attachModelInteractionSource(null, null); controller.setSession(null); controller.attachSessionSource(null, null); }, "dsmm: native session withdrawal");
      void sessionCtx.inject(["modelDirectories", "remote.session"], (modelCtx) => {
        const updateInteraction = () => {
          const id = source.getSnapshot().key;
          if (id === undefined || nativeSessions.binding(id as SessionId) === undefined) { controller.attachModelInteractionSource(null, null); return; }
          try { controller.attachModelInteractionSource(id, modelCtx.modelDirectories.directoryFor(id as SessionId).store); }
          catch { controller.attachModelInteractionSource(null, null); } // An ended native scope fails closed for the optional model stage.
        };
        updateInteraction();
        modelCtx.effect(() => source.subscribe(updateInteraction), "dsmm: native model interaction binding");
        modelCtx.effect(() => () => controller.attachModelInteractionSource(null, null), "dsmm: native model interaction withdrawal");
      });
    });
  });
  // Independent non-role subagent model routing profiles (isolated from Deepwork Profiles).
  void ctx.inject(["remote.dsmmSubagentRouting"], (routingCtx) => {
    const controller = new SubagentRoutingController(routingCtx.remote.dsmmSubagentRouting);
    attachRoutingBridge(controller);
    void routingCtx.inject(["connection"], connectionCtx => {
      const generation = (connectionCtx.connection as unknown as ConnectionHandle).generation;
      controller.bindConnection(generation);
      if (generation.getSnapshot() !== undefined) void controller.refresh();
      connectionCtx.effect(() => () => controller.bindConnection(null), "dsmm: subagent routing connection withdrawal");
    });
    void routingCtx.inject(["uiSession", "sessions"], (sessionCtx) => {
      const source = sessionCtx.uiSession.adapter.current;
      const nativeSessions = sessionCtx.sessions as unknown as ISessions;
      let stopRunningWatch: (() => void) | null = null;
      let lastRunning = false;
      const syncSession = () => {
        stopRunningWatch?.();
        stopRunningWatch = null;
        lastRunning = false;
        const key = source.getSnapshot().key ?? null;
        const binding = key === null ? undefined : nativeSessions.binding(key as SessionId);
        if (binding === undefined) { controller.setSession(null); return; }
        const update = () => {
          const { subagent, running } = binding.session.getSnapshot();
          const child = subagent != null || nativeSessions.list.getSnapshot().byId[binding.sessionId]?.origin === "subagent";
          controller.setSession(child ? null : key);
          if (!child && lastRunning && !running && controller.store.getSnapshot().session?.unavailableReason === "busy") {
            void controller.refreshSession();
          }
          lastRunning = running;
        };
        stopRunningWatch = binding.session.subscribe(update);
        update();
      };
      sessionCtx.effect(() => source.subscribe(syncSession), "dsmm: subagent routing current session");
      sessionCtx.effect(() => nativeSessions.list.subscribe(syncSession), "dsmm: native routing session origin");
      syncSession();
      sessionCtx.effect(() => () => { stopRunningWatch?.(); stopRunningWatch = null; controller.setSession(null); }, "dsmm: subagent routing session withdrawal");
    });
    routingCtx.effect(() => () => {
      if (routingController === controller) attachRoutingBridge(null);
      controller.dispose();
    }, "dsmm: subagent routing editor");
    routingCtx.effect(() => routingCtx.locale.register(SUBAGENT_ROUTING_NS, { en: subagentRoutingEn, zh: subagentRoutingZh }), "dsmm: subagent routing locale");
    routingCtx.effect(() => {
      const style = document.createElement("style");
      style.dataset.dsmmSubagentRouting = "";
      style.textContent = PROFILE_STYLES;
      document.head.append(style);
      return () => style.remove();
    }, "dsmm: subagent routing styles");
    const t = routingCtx.locale.bind(SUBAGENT_ROUTING_NS);
    routingCtx.slots.inject("settings.section", () => routingCtx.slots.register({
      name: "settings.section", id: "dsmm-subagent-routing-profiles", order: 31,
      label: () => t("title"), locale: SUBAGENT_ROUTING_NS,
      inject: () => ({ hooks: { routing: controller.store }, ...controller.actions }),
    }, SubagentRoutingSection));
    void routingCtx.inject(["remote.models"], (catalogCtx) => {
      controller.attachCatalog(catalogCtx.remote.models);
      catalogCtx.effect(() => () => controller.attachCatalog(null), "dsmm: subagent routing catalog lifetime");
    });
  });
}
