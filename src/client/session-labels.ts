import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type { SessionProfileSnapshot } from "../profile-types.js";
import type {} from "./locales.js";
import { configurationVersionState } from "./configuration-display.js";

export function displayRoleLabel(label: string): string {
  return label.replace(/^DW\s+/u, "");
}

export function sessionFallback(session: SessionProfileSnapshot, t: PropsLocale<"settings.dsmm-profiles">["t"]): string | null {
  const { selection, admittedSelection } = session;
  if (session.scope !== "session-override" || selection.selectedId === null || admittedSelection === undefined || selection.selectedId === admittedSelection.selectedId) return null;
  return t("sessionFallback", { requested: selection.selectedId, actual: admittedSelection.selectedId ?? t("sessionBaseline") });
}

/** Presentation only: admitted identity never substitutes for sidecar CAS. */
export function sessionProfileLabels(session: SessionProfileSnapshot, t: PropsLocale<"settings.dsmm-profiles">["t"]): { admitted: string; futureDefault: string } {
  const admitted = session.admittedSelection;
  const profile = admitted === undefined ? t("sessionGlobalCaptured")
    : admitted.selectedId === null ? t("sessionBaseline")
    : t("sessionAdmittedProfile", { id: admitted.selectedId, revision: t(configurationVersionState(admitted.sourceRevision)) });
  const future = session.globalDefault;
  return {
    admitted: t("sessionState", { profile, scope: session.scope }),
    futureDefault: t("sessionFutureDefault", {
      profile: !future || future.selectedId === null ? t("sessionBaseline")
        : t("sessionAdmittedProfile", { id: future.selectedId, revision: t(configurationVersionState(future.sourceRevision)) }),
    }),
  };
}
