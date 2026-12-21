import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import {
  Button,
  IconBranchOutlineRegular,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconRefreshOutlineRegular,
  Menu,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type { MenuEntry, MenuItem } from "@deepseek-ai/dsh-client-ui-primitives";
import type { HostObservable, InjectFace, PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type { ProfilesActions, ProfilesController, ProfilesIssue, ProfilesViewSnapshot } from "./controller.js";
import type { RoleCallObservationState } from "./role-call-observations.js";
import type { SubagentRoutingViewSnapshot } from "./subagent-routing-controller.js";
import type { SubagentRoutingSessionProfileScope } from "../subagent-routing-types.js";
import { sessionFallback, sessionProfileLabels } from "./session-labels.js";
import { IssueDetails, ProfileWarnings, profileWarnings } from "./diagnostics.js";
import { RoleAvailability } from "./RoleAvailability.js";
import { parseSubagentRuntimeAdmissionView } from "../profile-remote.js";
import { isSafeDiagnosticField } from "../profile-diagnostics.js";
import { isConfigRevision } from "../config-revision.js";
import { sourceRelationship, writableSelectionVersion } from "./configuration-display.js";
import type { SessionActionUnavailableReason } from "../profile-types.js";
import type { DsmmProfileScope } from "../settings.js";

type Injected = ProfilesActions & { hooks: { profiles: ProfilesController["store"] }; readProfileView: ProfilesController["store"]["getSnapshot"] };
type RoutingInjected = InjectFace<{
  hooks: { routing: HostObservable<SubagentRoutingViewSnapshot | null> };
  readRoutingView: () => SubagentRoutingViewSnapshot | null;
  setRoutingEnabled: (enabled: boolean | null) => Promise<void>;
  setRoutingProfile: (scope: SubagentRoutingSessionProfileScope, profileId?: string | null) => Promise<void>;
  refreshRouting: () => Promise<void>;
}>;
type ToolbarMountInjected = InjectFace<{
  hooks: { inputToolbarMounted: HostObservable<boolean> };
  acquireInputToolbarMount: () => () => void;
}>;
export type SessionProfilesProps = InjectFace<Injected>
  & Partial<RoutingInjected>
  & Partial<ToolbarMountInjected>
  & PropsLocale<"settings.dsmm-profiles">
  & {
    sessionId?: string;
    placement?: "input" | "header";
    observeRoleCalls?: (sessionId: string) => HostObservable<RoleCallObservationState>;
  };

function findMenuItem(entries: readonly MenuEntry[], id: string): MenuItem | undefined {
  for (const entry of entries) {
    if ("type" in entry) continue;
    if (entry.submenu !== undefined) {
      const found = findMenuItem(entry.submenu, id);
      if (found !== undefined) return found;
      continue;
    }
    if (entry.id === id) return entry;
  }
  return undefined;
}

function submenuRow(main: ReactNode, options?: { selected?: boolean; trailing?: ReactNode }): ReactNode {
  const selected = options?.selected === true;
  return (
    <span className="dsmm-menu-row" data-dsmm-submenu-item="" data-dsmm-selected={selected ? "true" : undefined}>
      <span className="dsmm-menu-row-main">{main}</span>
      {options?.trailing}
      {selected && (
        <span className="dsmm-menu-check" aria-hidden="true">
          <IconCheckOutlineRegular size={14} />
        </span>
      )}
    </span>
  );
}

function scopeText(scope: DsmmProfileScope, t: PropsLocale<"settings.dsmm-profiles">["t"]): string {
  if (scope === "session-override") return t("headerScopeSessionOverride");
  if (scope === "global-default") return t("headerScopeGlobalDefault");
  return t("headerScopeBaseline");
}

function useRoleCallsWhenOpen(
  open: boolean,
  sessionId: string | null,
  observeRoleCalls?: (sessionId: string) => HostObservable<RoleCallObservationState>,
): RoleCallObservationState | null {
  const [snapshot, setSnapshot] = useState<RoleCallObservationState | null>(null);
  useEffect(() => {
    if (!open || sessionId === null || observeRoleCalls === undefined) {
      setSnapshot(null);
      return;
    }
    const source = observeRoleCalls(sessionId);
    setSnapshot(source.getSnapshot());
    const stop = source.subscribe(() => {
      setSnapshot(source.getSnapshot());
    });
    return () => {
      stop();
      setSnapshot(null);
    };
  }, [open, sessionId, observeRoleCalls]);
  return open && sessionId !== null && observeRoleCalls !== undefined ? snapshot : null;
}

const MENU_ISSUE_CODES = new Set(["validation", "conflict", "not-found", "lock-timeout", "unsafe-path", "io", "activation", "corrupt-selection", "limit", "busy", "maintenance", "disposed", "not-owned", "unavailable", "cancelled", "module-off", "runtime-unavailable", "new-session-required", "model-unconfigured", "model-choice-changed", "model-service-unavailable", "model-observation-unavailable", "model-selection-failed"]);
function capabilityReason(reason: SessionActionUnavailableReason | undefined, t: PropsLocale<"settings.dsmm-profiles">["t"]): string {
  switch (reason) {
    case "busy": return t("headerBusy");
    case "maintenance": return t("headerMaintenanceRefused");
    case "module-off": return t("sessionModuleOff");
    case "runtime-unavailable": return t("headerRuntimeUnavailable");
    case "model-unconfigured": return t("headerNoProfileModel");
    case "model-service-unavailable": return t("headerModelUnconfirmed");
    case "new-session-required": return t("sessionNewRequired");
    default: return t("headerActionUnavailable");
  }
}
function menuIssue(issue: ProfilesIssue): { code: string; field?: string } {
  const code = MENU_ISSUE_CODES.has(issue.code) ? issue.code : issue.kind === "transport" ? "transport" : "unavailable";
  const field = issue.field;
  // Only closed configuration grammar is displayable; never echo messages,
  // arbitrary wire fields, provider identifiers, credentials or file paths.
  return { code, ...(isSafeDiagnosticField(field) ? { field } : {}) };
}

export function SessionScopeFeedback({ state, t }: PropsLocale<"settings.dsmm-profiles"> & { state: ProfilesViewSnapshot }) {
  if (state.childSession) return null;
  const session = state.session;
  const fallback = session && sessionFallback(session, t);
  const status = state.sessionNotice === null ? "" : t(state.sessionNotice === "mode-on" ? "headerModeOn" : state.sessionNotice === "mode-off" ? "headerModeOff" : state.sessionNotice === "applied-with-model" ? "sessionAppliedWithModel" : state.sessionNotice === "applied" ? "sessionApplied" : "sessionResetDone");
  return <div data-dsmm-session-feedback>
    {fallback && <p className="dsmm-hint" role="status">{fallback}</p>}
    {session?.warnings?.length ? <div><p>{t("admissionWarnings")}</p><ProfileWarnings warnings={session.warnings} t={t} /></div> : null}
    {state.dirty && <p className="dsmm-hint">{t("sessionDirty")}</p>}
    {(session?.refreshRequired || session?.selection.refreshRequired) && <p role="status">{t("sessionCommittedRefresh")}</p>}
    {state.sessionUnconfirmed && <p role="status">{t(state.sessionIssue?.code === "blank-identity-unconfirmed" ? "sessionPreparationUnknown" : "sessionUnconfirmedRefresh")}</p>}
    {state.sessionReadinessPending && <p role="status">{t("sessionWaitingReady")}</p>}
    {state.sessionIssue !== null && !state.sessionReadinessPending && <><p role="alert">{state.sessionIssue.source === "profile-model" ? t(state.sessionIssue.code === "model-unconfigured" ? "headerNoProfileModel" : state.sessionIssue.code === "model-choice-changed" ? "headerModelChoiceChanged" : "headerModelUnconfirmed")
      : state.sessionIssue.code === "conflict" ? t("sessionConflict")
      : ["busy", "maintenance", "disposed", "not-owned"].includes(state.sessionIssue.code) ? t("sessionBusy", { reason: state.sessionIssue.code })
        : t(state.sessionIssue.code === "validation" ? "validation" : "sessionUnavailable")}</p><IssueDetails issue={state.sessionIssue} t={t} /></>}
    <p className="dsmm-status" role="status" aria-live="polite" aria-atomic="true">{state.sessionBusy === "read" ? t("reading") : status}</p>
  </div>;
}

export function SessionScope({ state, actions, t, compact = false, showFeedback = true }: PropsLocale<"settings.dsmm-profiles"> & {
  state: ProfilesViewSnapshot; actions: ProfilesActions; compact?: boolean; showFeedback?: boolean;
}) {
  const prefix = useId();
  if (state.childSession) return null;
  const session = state.session;
  const labels = session === null ? null : sessionProfileLabels(session, t);
  const selected = state.snapshot?.profiles.find((profile) => profile.id === state.sessionChoice);
  const disabled = state.busy !== null || state.pendingEditor !== null || state.sessionBusy !== null || state.dirty || state.invalidFields.length > 0;
  const current = () => { const live = actions.readProfileView(); return live.currentSessionId === state.currentSessionId && live.sessionViewEpoch === state.sessionViewEpoch && live.session === session; };
  const ready = session !== null && !state.sessionUnconfirmed && !session.refreshRequired && !session.selection.refreshRequired && writableSelectionVersion(session.selection.selectionRevision);
  const allowed = ready && session.canApplyOverlay === true && session.applyOverlayUnavailableReason !== "new-session-required";
  const modelAllowed = ready && session.canSelectModel === true && session.profileModel !== undefined;
  let binding = session?.subagentRuntime;
  try { if (binding !== undefined) binding = parseSubagentRuntimeAdmissionView(binding); } catch { binding = undefined; }
  return <div className="dsmm-session-scope" aria-busy={state.sessionBusy !== null} data-dsmm-session-scope>
    {!compact && <h3>{t("sessionScope")}</h3>}
    {state.currentSessionId === null ? <>
      <p className="dsmm-hint">{t(state.sessionPreparationAvailable ? "sessionChooseWorkspace" : "sessionPreparationUnavailable")}</p>
      <div className="dsmm-field"><label htmlFor={`${prefix}-workspace`}>{t("sessionWorkspace")}</label>
        <select id={`${prefix}-workspace`} value={state.sessionWorkspaceId ?? ""} disabled={!state.sessionPreparationAvailable || disabled} onChange={event => { if (current()) void actions.chooseSessionWorkspace(event.currentTarget.value); }}>
          <option value="">{t("sessionWorkspacePlaceholder")}</option>
          {state.sessionWorkspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.label}</option>)}
        </select>
      </div>
      {state.sessionWorkspaces.length === 0 && <p className="dsmm-hint">{t("sessionNoWorkspaces")}</p>}
      <div className="dsmm-field"><label htmlFor={`${prefix}-choice`}>{t("sessionSelect")}</label>
        <select id={`${prefix}-choice`} value={state.sessionChoice ?? ""} disabled={!state.sessionPreparationAvailable || disabled || state.sessionUnconfirmed} onChange={event => { if (current()) actions.chooseSessionProfile(event.currentTarget.value || null); }}>
          <option value="">{t("sessionBaseline")}</option>
          {state.snapshot?.profiles.map(profile => <option key={profile.id} value={profile.id} disabled={!isConfigRevision(profile.revision) || profile.error !== undefined}>{profile.label?.trim() || profile.id}</option>)}
        </select>
      </div>
      <div className="dsmm-actions"><Button type="button" variant="outline" disabled={!state.sessionPreparationAvailable || disabled || state.sessionUnconfirmed || state.snapshot === null} onClick={() => { if (current()) void actions.applySession(); }}>{t("sessionPrepare")}</Button>
        <Button type="button" variant="outline" disabled={state.sessionBusy !== null || state.busy !== null || state.pendingEditor !== null} onClick={() => { if (current()) void actions.refreshSession(); }}>{t("sessionRefresh")}</Button></div>
    </> : <>
      {labels !== null && <p data-dsmm-session-state>{labels.admitted}</p>}
      {labels !== null && !compact && <p className="dsmm-hint" data-dsmm-session-future-default>{labels.futureDefault}</p>}
      {session === null && <p className="dsmm-hint" id={`${prefix}-overlay-reason`}>{t(state.sessionReadinessPending ? "sessionWaitingReady" : "sessionUnavailable")}</p>}
      {session !== null && !allowed && <p className="dsmm-hint" id={`${prefix}-overlay-reason`}>{capabilityReason(session.applyOverlayUnavailableReason, t)}</p>}
      <div className="dsmm-field"><label htmlFor={`${prefix}-choice`}>{t("sessionSelect")}</label>
        <select id={`${prefix}-choice`} value={state.sessionChoice ?? ""} disabled={disabled || !allowed} aria-describedby={!allowed ? `${prefix}-overlay-reason` : undefined} onChange={(event) => { if (current()) actions.chooseSessionProfile(event.currentTarget.value || null); }}>
          <option value="">{t("sessionBaseline")}</option>
          {state.sessionChoice !== null && selected === undefined && <option value={state.sessionChoice}>{state.sessionChoice}</option>}
          {state.snapshot?.profiles.map((profile) => <option key={profile.id} value={profile.id} disabled={!isConfigRevision(profile.revision) || profile.error !== undefined}>{profile.label?.trim() || profile.id}{profileWarnings(profile.warnings).length ? ` — ${t("warningProfile")}` : ""}</option>)}
        </select>
      </div>
      {!compact && <><p className="dsmm-hint" id={`${prefix}-model-hint`}>{t("useSessionProfileModelDesc")}</p>
        <Button type="button" variant="outline" disabled={disabled || !modelAllowed} aria-describedby={`${prefix}-model-hint${!modelAllowed ? ` ${prefix}-model-reason` : ""}`} onClick={() => { if (current()) void actions.useSessionProfileModel(); }}>{t("headerUseCurrentModel")}</Button>
        {!modelAllowed && <p className="dsmm-hint" id={`${prefix}-model-reason`}>{capabilityReason(session?.selectModelUnavailableReason, t)}</p>}
        {session !== null && <details><summary>{t("technicalDetails")}</summary><div className="dsmm-availability">
          <p>{binding === undefined ? t("bindingUnknown") : t("bindingState", { binding: binding.binding, ready: t(binding.deliveryFenceReady ? "enabled" : "disabled"), restart: t(binding.restartRequired ? "enabled" : "disabled") })}</p>
          {binding?.reason !== undefined && <p>{t("bindingReason", { reason: binding.reason })}</p>}
        </div>
        {session.roles !== undefined && <details><summary>{t("admittedRoles")}</summary>{session.roles.map(role => <div className="dsmm-availability" key={role.id}><p>{role.id}</p><RoleAvailability value={role} t={t} /></div>)}</details>}
        {session.rolePolicy !== undefined && <p data-dsmm-session-policy>{t("roleState", { route: session.rolePolicy.route === undefined ? t("inheritRoute") : `${session.rolePolicy.route.provider}/${session.rolePolicy.route.model}${session.rolePolicy.route.reasoningEffort === undefined ? "" : ` (${session.rolePolicy.route.reasoningEffort})`}`, strategy: session.rolePolicy.strategy, retries: session.rolePolicy.retries, failures: session.rolePolicy.rateLimitFailures, switches: session.rolePolicy.switches, delay: session.rolePolicy.totalDelayMs })}</p>}
        </details>}
      </>}
      <div className="dsmm-actions"><Button type="button" variant="outline" disabled={disabled || !allowed || (state.sessionChoice !== null && !isConfigRevision(selected?.revision))} aria-describedby={!allowed ? `${prefix}-overlay-reason` : undefined} onClick={() => { if (current()) void actions.applySession(); }}>{t(state.sessionBusy === "apply" ? "sessionApplying" : "sessionApply")}</Button>
        {!compact && <Button type="button" variant="outline" disabled={disabled || !allowed} aria-describedby={!allowed ? `${prefix}-overlay-reason` : undefined} onClick={() => { if (current()) void actions.resetSession(); }}>{t(state.sessionBusy === "reset" ? "sessionResetting" : "sessionReset")}</Button>}
        <Button type="button" variant="outline" disabled={state.sessionBusy !== null || state.busy !== null || state.pendingEditor !== null} onClick={() => { if (current()) void actions.refreshSession(); }}>{t("sessionRefresh")}</Button>
      </div>
    </>}
    {showFeedback && <SessionScopeFeedback state={state} t={t} />}
  </div>;
}

/** Native session control dropdown (composer toolbar primary, header leading fallback). */
export function SessionProfiles(props: SessionProfilesProps) {
  const prefix = useId();
  const state = props.useProfiles((snapshot: ProfilesViewSnapshot) => snapshot);
  const routingState = props.useRouting ? props.useRouting((snapshot: SubagentRoutingViewSnapshot | null) => snapshot) : null;
  const inputToolbarMounted = props.useInputToolbarMounted ? props.useInputToolbarMounted((mounted: boolean) => mounted) : false;
  const id = state.currentSessionId;
  const placement = props.placement ?? "header";
  const [openFor, setOpenFor] = useState<string | null | undefined>(undefined);
  useEffect(() => { setOpenFor(undefined); }, [id]);
  const hiddenForScope = state.childSession === true || props.sessionId !== undefined && props.sessionId !== id;
  const suppressedByInput = placement === "header" && id !== null && inputToolbarMounted;
  const shouldRegisterInput = placement === "input" && !hiddenForScope;
  useEffect(() => {
    if (!shouldRegisterInput || props.acquireInputToolbarMount === undefined) return;
    return props.acquireInputToolbarMount();
  }, [shouldRegisterInput, props.acquireInputToolbarMount]);
  const open = !hiddenForScope && !suppressedByInput && openFor === id;
  const roleCalls = useRoleCallsWhenOpen(open, id, props.observeRoleCalls);
  if (hiddenForScope || suppressedByInput) return null;
  const { t } = props;
  const session = state.session;
  const admission = session?.admittedSelection;
  const unknownCaptured = session !== null && admission === undefined;
  const current = session === null ? "__dsmm_session_unavailable__" : unknownCaptured ? "__dsmm_captured_default__" : admission?.selectedId ?? "";
  const profiles = state.snapshot?.profiles ?? [];
  const currentSaved = profiles.find((profile) => profile.id === current);
  const committing = state.sessionBusy !== null;
  const unavailable = id === null || committing || state.busy !== null || state.sessionUnconfirmed || session === null || session.refreshRequired === true || session.selection.refreshRequired === true;
  const profileDisabled = unavailable || state.pendingEditor !== null || state.dirty || state.invalidFields.length > 0
    || session === null || !writableSelectionVersion(session.selection.selectionRevision);
  const sessionlessDisabled = !state.sessionPreparationAvailable || committing || state.busy !== null || state.sessionUnconfirmed || state.pendingEditor !== null || state.dirty || state.invalidFields.length > 0 || state.snapshot === null;
  const disabled = id === null ? sessionlessDisabled : profileDisabled || session?.canApplyOverlay !== true || session?.applyOverlayUnavailableReason === "new-session-required" || state.snapshot === null;
  let feedback = "";
  if (state.sessionUnconfirmed) feedback = t(state.sessionIssue?.code === "blank-identity-unconfirmed" ? "sessionPreparationUnknown" : "sessionUnconfirmedRefresh");
  else if (session?.refreshRequired || session?.selection.refreshRequired) feedback = t("sessionCommittedRefresh");
  else if (state.sessionReadinessPending) feedback = t("sessionWaitingReady");
  else if (state.sessionIssue !== null) feedback = t(state.sessionIssue.source === "profile-model" ? state.sessionIssue.code === "model-unconfigured" ? "headerNoProfileModel" : state.sessionIssue.code === "model-choice-changed" ? "headerModelChoiceChanged" : "headerModelUnconfirmed"
    : state.sessionIssue.code === "conflict" ? "headerConflict" : state.sessionIssue.code === "activation" ? "headerActivationRefused"
    : state.sessionIssue.code === "maintenance" ? "headerMaintenanceRefused" : state.sessionIssue.code === "busy" ? "headerBusyRefused"
    : state.sessionIssue.code === "cancelled" ? "headerCancelledRefused" : state.sessionIssue.code === "unavailable" || state.sessionIssue.kind === "assembly" ? "headerUnavailableRefused" : "headerSelectionRefused");
  else if (committing || state.busy !== null) feedback = t(state.sessionBusy === "apply" || state.sessionBusy === "reset" ? "headerApplying" : "headerLoading");
  else if (state.dirty || state.invalidFields.length > 0 || state.pendingEditor !== null) feedback = t("headerDraft");
  else if (id === null) feedback = t(!state.sessionPreparationAvailable ? "sessionPreparationUnavailable" : state.sessionWorkspaceId === null ? "sessionChooseWorkspace" : "sessionPrepareHint");
  else if (session === null || state.snapshot === null) feedback = t("headerUnavailable");
  else if (state.sessionNotice !== null) feedback = t(state.sessionNotice === "mode-on" ? "headerModeOn" : state.sessionNotice === "mode-off" ? "headerModeOff" : state.sessionNotice === "applied-with-model" ? "headerAppliedWithModel" : "headerApplied");
  const profileName = unknownCaptured ? t("headerCaptured") : admission !== undefined && sourceRelationship(admission, currentSaved?.revision) === "current" && currentSaved?.label?.trim() ? currentSaved.label : admission?.selectedId ?? t("sessionBaseline");
  const profilePill = session === null ? t(state.sessionReadinessPending ? "sessionWaitingReady" : "headerPillUnavailable") : profileName;
  const currentLabel = t("headerCurrentProfile", { profile: session === null ? t(state.sessionReadinessPending ? "sessionWaitingReady" : "headerUnavailable") : profileName });
  const fallback = session && sessionFallback(session, t);
  const activeWarnings = profileWarnings(session?.warnings);
  const diagnostic = state.sessionIssue === null || state.sessionReadinessPending ? null : menuIssue(state.sessionIssue);
  const diagnosticText = diagnostic === null ? "" : t("headerIssueCode", { code: diagnostic.code }) + (diagnostic.field === undefined ? "" : ` ${t("headerIssueField", { field: diagnostic.field })}`);
  const retryHint = t(state.sessionUnconfirmed ? "sessionUnconfirmedRefresh" : diagnostic?.code === "maintenance" || diagnostic?.code === "busy" ? "headerWaitRetryHint" : "headerRetryHint");

  const entries: MenuEntry[] = [{ type: "label", id: "@current", text: currentLabel }];
  if (feedback !== "" && (state.sessionNotice === null || state.sessionIssue !== null || state.sessionUnconfirmed || session?.refreshRequired || session?.selection.refreshRequired)) {
    entries.push({ type: "label", id: "@status", text: feedback });
  }
  const mode = session?.deepwork;
  const modeText = t(mode === undefined ? "headerModeUnavailable" : mode.locked ? "headerModePreset" : mode.active ? "headerModeDisable" : "headerModeEnable");
  entries.push({
    id: "@mode",
    label: (
      <span className="dsmm-menu-row">
        <span className="dsmm-menu-row-main">{modeText}</span>
        {mode !== undefined && (
          <span className={`dsmm-menu-pill${mode.active ? " is-active" : ""}`}>
            {mode.locked ? t("headerPillLocked") : mode.active ? t("headerPillOn") : t("headerPillOff")}
          </span>
        )}
      </span>
    ),
    disabled: unavailable || session?.canToggleMode !== true || mode === undefined || mode.locked,
  });
  if (session !== null && session.canToggleMode !== true) entries.push({ type: "label", id: "@mode-reason", text: capabilityReason(session.toggleModeUnavailableReason, t) });

  // Submenu 1: Profiles (sessionless workspace preparation, baseline/named profiles, apply profile model)
  const profileEntries: MenuEntry[] = [];
  if ((id === null || session?.canApplyOverlay === true) && state.snapshot !== null) {
    profileEntries.push({
      type: "label",
      id: "@future",
      text: t("sessionFutureDefault", {
        profile: state.snapshot.profiles.find((profile) => profile.id === state.snapshot!.selectedId)?.label?.trim()
          || state.snapshot.selectedId || t("sessionBaseline"),
      }),
    });
  }
  if (id === null) {
    if (profileEntries.length > 0) profileEntries.push({ type: "separator", id: "@workspace-separator" });
    profileEntries.push({
      type: "label",
      id: "@workspace-heading",
      text: state.sessionPreparationPending
        ? t("sessionPendingProfile", { profile: profiles.find(profile => profile.id === state.sessionChoice)?.label?.trim() || state.sessionChoice || t("sessionBaseline") })
        : t("sessionWorkspace"),
    });
    for (const workspace of state.sessionWorkspaces) {
      profileEntries.push({
        id: `@workspace:${workspace.id}`,
        label: submenuRow(workspace.label, { selected: workspace.id === state.sessionWorkspaceId }),
        disabled: !state.sessionPreparationAvailable || state.dirty || state.invalidFields.length > 0 || state.pendingEditor !== null || state.busy !== null,
      });
    }
    if (state.sessionWorkspaces.length === 0) profileEntries.push({ type: "label", id: "@no-workspaces", text: t("sessionNoWorkspaces") });
  }
  if (profileEntries.length > 0) profileEntries.push({ type: "separator", id: "@keep-separator" });
  profileEntries.push({ type: "label", id: "@keep-heading", text: t("headerCompactProfiles") });
  if (admission?.selectedId != null && currentSaved === undefined) {
    profileEntries.push({
      id: admission.selectedId,
      label: submenuRow(`${admission.selectedId} — ${t("headerSavedUnavailable")}`, { selected: current === admission.selectedId }),
      disabled: true,
    });
  }
  if (unknownCaptured) {
    profileEntries.push({
      id: "__dsmm_captured_default__",
      label: submenuRow(t("headerCaptured"), { selected: true }),
      disabled: true,
    });
  }
  profileEntries.push({
    id: "",
    label: submenuRow(t("sessionBaseline"), { selected: current === "" }),
    disabled,
  });
  if (session !== null && (session.canApplyOverlay !== true || session.applyOverlayUnavailableReason === "new-session-required")) {
    profileEntries.push({ type: "label", id: "@overlay-reason", text: capabilityReason(session.applyOverlayUnavailableReason, t) });
  }
  for (const profile of profiles) {
    const labelText = (profile.label?.trim() ? profile.label : profile.id)
      + (profile.error === undefined && isConfigRevision(profile.revision) ? "" : ` — ${t("headerSavedUnavailable")}`)
      + (profileWarnings(profile.warnings).length ? ` — ${t("warningProfile")}` : "");
    profileEntries.push({
      id: profile.id,
      label: submenuRow(labelText, { selected: current === profile.id }),
      disabled: disabled || !isConfigRevision(profile.revision) || profile.error !== undefined,
    });
  }
  profileEntries.push(
    { type: "separator", id: "@model-separator" },
    {
      id: "@use-model",
      label: submenuRow(t("headerUseCurrentModel")),
      disabled: profileDisabled || session?.canSelectModel !== true || session?.profileModel === undefined,
    },
  );
  if (session !== null && session.canSelectModel !== true) {
    profileEntries.push({ type: "label", id: "@model-reason", text: capabilityReason(session.selectModelUnavailableReason, t) });
  }

  entries.push(
    { type: "separator", id: "@controls-separator" },
    {
      id: "@submenu-profiles",
      label: (
        <span className="dsmm-menu-row">
          <span className="dsmm-menu-row-main">{t("headerSubmenuProfiles")}</span>
          <span className="dsmm-menu-pill is-muted">{profilePill}</span>
        </span>
      ),
      submenu: profileEntries,
    },
  );

  // Submenu 2: Non-role native subagent routing (root session only)
  const routingSession = id !== null && routingState !== null && routingState.currentSessionId === id ? routingState.session : null;
  if (id !== null && routingState !== null) {
    const routingProfiles = (routingState.snapshot?.profiles ?? []).filter(
      profile => profile.error === undefined && typeof profile.revision === "string" && profile.revision.length > 0,
    );
    const routingBusy = routingState.sessionBusy !== null || routingState.busy !== null;
    const routingCanModify = routingSession !== null && routingSession.canModify && !routingBusy;
    const routingStatus = routingSession === null ? null : routingSession.enabled ? t("headerPillOn") : t("headerPillOff");
    const routingEntries: MenuEntry[] = [
      { type: "label", id: "@routing-heading", text: routingStatus === null ? t("headerRoutingHeadingIdle") : t("headerRoutingHeading", { status: routingStatus }) },
      {
        id: "@routing-toggle",
        label: submenuRow(
          <>
            <span>{t("headerRoutingToggle")}</span>
            {routingSession !== null && routingSession.enabledOverride !== null && (
              <span className="dsmm-menu-row-sub">{t("headerRoutingOverrideTag")}</span>
            )}
          </>,
          {
            trailing: (
              <span className={`dsmm-menu-pill${routingSession?.enabled ? " is-active" : ""}`}>
                {routingStatus ?? t("headerPillUnavailable")}
              </span>
            ),
          },
        ),
        disabled: !routingCanModify,
      },
    ];
    if (routingSession !== null && routingSession.enabledOverride !== null) {
      routingEntries.push({
        id: "@routing-toggle-inherit",
        label: submenuRow(t("headerRoutingUseGlobalToggle"), {
          trailing: (
            <span className="dsmm-menu-pill is-muted">
              {routingSession.defaultEnabled ? t("headerPillOn") : t("headerPillOff")}
            </span>
          ),
        }),
        disabled: !routingCanModify,
      });
    }
    if (routingSession !== null) {
      const defaultRoutingName = routingSession.defaultProfileId === null
        ? t("headerRoutingNoneShort")
        : routingProfiles.find(profile => profile.id === routingSession.defaultProfileId)?.label?.trim() || routingSession.defaultProfileId;
      const routingSelectedId = routingSession.profileScope === "inherit"
        ? "@routing-profile:inherit"
        : routingSession.profileScope === "none"
          ? "@routing-profile:none"
          : routingSession.profileId !== null
            ? `@routing-profile:${routingSession.profileId}`
            : undefined;
      routingEntries.push(
        { type: "separator", id: "@routing-profiles-separator" },
        {
          id: "@routing-profile:inherit",
          label: submenuRow(t("headerRoutingProfileInherit"), {
            selected: routingSelectedId === "@routing-profile:inherit",
            trailing: <span className="dsmm-menu-pill is-muted">{defaultRoutingName}</span>,
          }),
          disabled: !routingCanModify,
        },
        {
          id: "@routing-profile:none",
          label: submenuRow(t("headerRoutingProfileNone"), {
            selected: routingSelectedId === "@routing-profile:none",
          }),
          disabled: !routingCanModify,
        },
      );
      for (const profile of routingProfiles) {
        const entryId = `@routing-profile:${profile.id}`;
        routingEntries.push({
          id: entryId,
          label: submenuRow(profile.label?.trim() || profile.id, {
            selected: routingSelectedId === entryId,
          }),
          disabled: !routingCanModify,
        });
      }
      if (routingSession.profileScope === "selected" && routingSession.profileId !== null
        && !routingProfiles.some(profile => profile.id === routingSession.profileId)) {
        const entryId = `@routing-profile:${routingSession.profileId}`;
        routingEntries.push({
          id: entryId,
          label: submenuRow(`${routingSession.profileLabel?.trim() || routingSession.profileId} — ${t("headerSavedUnavailable")}`, {
            selected: routingSelectedId === entryId,
          }),
          disabled: true,
        });
      }
    }
    const routingReason = routingState.sessionBusy === "update"
      ? t("headerRoutingUpdating")
      : routingState.sessionBusy === "read"
        ? t("headerRoutingLoading")
        : routingState.sessionIssue !== null
          ? t(routingState.sessionIssue.code === "conflict" ? "headerRoutingConflict" : routingState.sessionIssue.code === "busy" ? "headerBusy" : "headerRoutingUnavailable")
          : routingSession !== null && !routingSession.canModify
            ? t(routingSession.unavailableReason === "busy" ? "headerBusy" : routingSession.unavailableReason === "not-owned" ? "headerRoutingNotOwned" : "headerRoutingUnavailable")
            : "";
    if (routingReason !== "") routingEntries.push({ type: "label", id: "@routing-reason", text: routingReason });
    entries.push({
      id: "@submenu-routing",
      label: (
        <span className="dsmm-menu-row">
          <span className="dsmm-menu-row-main">{t("headerSubmenuRouting")}</span>
          <span className={`dsmm-menu-pill${routingSession?.enabled ? " is-active" : ""}`}>
            {routingStatus ?? t("headerPillUnavailable")}
          </span>
        </span>
      ),
      submenu: routingEntries,
    });
  }

  // Submenu 3: Read-only session status overview (pure MenuLabel rows + bottom refresh action)
  let binding = session?.subagentRuntime;
  try { if (binding !== undefined) binding = parseSubagentRuntimeAdmissionView(binding); } catch { binding = undefined; }
  const restartFields = session?.configuration?.restartRequired ?? [];
  const hasAttention = (state.sessionIssue !== null && !state.sessionReadinessPending)
    || state.sessionUnconfirmed
    || session?.refreshRequired === true
    || session?.selection.refreshRequired === true
    || activeWarnings.length > 0
    || Boolean(fallback)
    || binding?.restartRequired === true
    || restartFields.length > 0;
  const observedCalls = roleCalls?.status === "live" ? [...roleCalls.calls.values()] : [];
  const activeCallCount = observedCalls.filter(call => call.phase !== "settled").length;
  const settledCallCount = observedCalls.length - activeCallCount;
  const statusEntries: MenuEntry[] = [
    { type: "label", id: "@status-profile", text: currentLabel },
  ];
  if (session !== null) {
    statusEntries.push({ type: "label", id: "@status-scope", text: t("headerStatusScopeLabel", { scope: scopeText(session.scope, t) }) });
  }
  if (session !== null && (session.modules?.length || binding !== undefined || restartFields.length > 0)) {
    statusEntries.push(
      { type: "separator", id: "@status-modules-separator" },
      { type: "label", id: "@status-modules-heading", text: t("headerStatusModulesHeading") },
    );
    for (const mod of session.modules ?? []) {
      const active = mod.admitted ?? mod.desired.enabled;
      statusEntries.push({
        type: "label",
        id: `@status-module:${mod.descriptor.id}`,
        text: t("headerStatusModuleLine", { name: mod.descriptor.label, state: t(active ? "enabled" : "disabled") }),
      });
    }
    if (binding !== undefined) {
      statusEntries.push({
        type: "label",
        id: "@status-runtime",
        text: t("headerStatusRuntimeLine", {
          ready: t(binding.deliveryFenceReady ? "enabled" : "disabled"),
          restart: t(binding.restartRequired ? "enabled" : "disabled"),
        }),
      });
      if (binding.reason !== undefined) {
        statusEntries.push({ type: "label", id: "@status-runtime-reason", text: t("bindingReason", { reason: binding.reason }) });
      }
    }
    if (restartFields.length > 0) {
      statusEntries.push({ type: "label", id: "@status-restart-fields", text: t("headerStatusRestartFields", { fields: restartFields.slice(0, 4).join(", ") }) });
    }
  }
  if (session !== null) {
    const roles = session.roles ?? [];
    const admittedRoles = roles.filter(role => role.admitted);
    statusEntries.push(
      { type: "separator", id: "@status-roles-separator" },
      { type: "label", id: "@status-roles-heading", text: t("headerStatusRolesHeading", { admitted: String(admittedRoles.length), total: String(roles.length) }) },
    );
    if (roles.length === 0) {
      statusEntries.push({ type: "label", id: "@status-roles-empty", text: t("headerStatusRolesNone") });
    } else {
      const shown = admittedRoles.slice(0, 6);
      for (const role of shown) {
        statusEntries.push({ type: "label", id: `@status-role:${role.id}`, text: role.id });
      }
      if (admittedRoles.length > shown.length) {
        statusEntries.push({ type: "label", id: "@status-roles-more", text: t("headerStatusRolesMore", { count: String(admittedRoles.length - shown.length) }) });
      }
    }
  }
  if (session?.rolePolicy !== undefined) {
    const policy = session.rolePolicy;
    const routeText = policy.route === undefined
      ? t("inheritRoute")
      : `${policy.route.provider}/${policy.route.model}${policy.route.reasoningEffort === undefined ? "" : ` (${policy.route.reasoningEffort})`}`;
    statusEntries.push(
      { type: "separator", id: "@status-policy-separator" },
      { type: "label", id: "@status-policy-heading", text: t("headerStatusPolicyHeading") },
      {
        type: "label",
        id: "@status-policy",
        text: t("roleState", {
          route: routeText,
          strategy: policy.strategy,
          retries: String(policy.retries),
          failures: String(policy.rateLimitFailures),
          switches: String(policy.switches),
          delay: String(policy.totalDelayMs),
        }),
      },
    );
  }
  if (id !== null && props.observeRoleCalls !== undefined) {
    statusEntries.push(
      { type: "separator", id: "@status-agents-separator" },
      { type: "label", id: "@status-agents-heading", text: t("headerStatusAgentsHeading") },
    );
    if (roleCalls === null || roleCalls.status === "connecting") {
      statusEntries.push({ type: "label", id: "@status-agents-state", text: t("headerStatusAgentsLoading") });
    } else if (roleCalls.status === "stale") {
      statusEntries.push({ type: "label", id: "@status-agents-state", text: t("headerStatusAgentsStale") });
    } else if (roleCalls.status === "unavailable") {
      statusEntries.push({ type: "label", id: "@status-agents-state", text: t("headerStatusAgentsUnavailable") });
    } else if (observedCalls.length === 0) {
      statusEntries.push({ type: "label", id: "@status-agents-empty", text: t("headerStatusAgentsEmpty") });
    } else {
      statusEntries.push({
        type: "label",
        id: "@status-agents-summary",
        text: t("headerStatusAgentsSummary", { active: String(activeCallCount), settled: String(settledCallCount) }),
      });
      const ordered = [...observedCalls].sort((a, b) => (a.phase === "settled" ? 1 : 0) - (b.phase === "settled" ? 1 : 0));
      const shown = ordered.slice(0, 6);
      for (const call of shown) {
        const phase = t(call.phase === "settled" ? "headerStatusAgentPhaseSettled" : call.phase === "reserved" ? "headerStatusAgentPhaseReserved" : "headerStatusAgentPhaseActive");
        const subject = call.kind === "native"
          ? (call.nativeName ?? call.toolName)
          : call.level === "normal" ? call.role : `${call.role} (${call.level})`;
        const routeDetail = call.actualRoute.status === "known" ? ` · ${call.actualRoute.route.model}` : "";
        statusEntries.push({ type: "label", id: `@status-agent:${call.callId}`, text: `${subject} · ${phase}${routeDetail}` });
      }
      if (ordered.length > shown.length) {
        statusEntries.push({ type: "label", id: "@status-agents-more", text: t("headerStatusAgentsMore", { count: String(ordered.length - shown.length) }) });
      }
    }
  }
  statusEntries.push(
    { type: "separator", id: "@status-diagnostics-separator" },
    { type: "label", id: "@status-diagnostics-heading", text: t("headerStatusDiagnosticsHeading") },
  );
  let hasDiagnosticRow = false;
  if (fallback) {
    hasDiagnosticRow = true;
    statusEntries.push({ type: "label", id: "@fallback", text: fallback });
  }
  for (const warning of activeWarnings) {
    hasDiagnosticRow = true;
    statusEntries.push({ type: "label", id: `@warning:${warning.code}`, text: t("warningMarker", { code: warning.code, field: warning.field }) });
  }
  if (diagnostic !== null) {
    hasDiagnosticRow = true;
    statusEntries.push({ type: "label", id: "@diagnostic", text: diagnosticText }, { type: "label", id: "@retry", text: retryHint });
  }
  if (!hasDiagnosticRow) {
    statusEntries.push({ type: "label", id: "@status-diagnostics-empty", text: t("headerStatusDiagnosticsNone") });
  }
  statusEntries.push(
    { type: "separator", id: "@status-refresh-separator" },
    {
      id: "@status-refresh",
      icon: <IconRefreshOutlineRegular size={14} />,
      label: submenuRow(t("headerCompactRefresh")),
      disabled: committing || state.busy !== null,
    },
  );
  entries.push({
    id: "@submenu-status",
    label: (
      <span className="dsmm-menu-row">
        <span className="dsmm-menu-row-main">{t("headerSubmenuStatus")}</span>
        {hasAttention ? (
          <span className="dsmm-menu-pill is-warn">{t("headerPillWarn")}</span>
        ) : activeCallCount > 0 ? (
          <span className="dsmm-menu-pill is-active">{t("headerStatusAgentsRunningBadge", { count: String(activeCallCount) })}</span>
        ) : (
          <span className="dsmm-menu-pill is-muted">{t("headerPillOk")}</span>
        )}
      </span>
    ),
    submenu: statusEntries,
  });

  const activeDot = mode?.active === true || routingSession?.enabled === true;
  const dotState = hasAttention ? "warn" : activeDot ? "true" : undefined;
  const handleTriggerClick = () => {
    if (!open && id !== null) {
      if (!committing && state.sessionIssue?.code !== "conflict" && (session?.applyOverlayUnavailableReason === "busy" || session?.applyOverlayUnavailableReason === "maintenance"
        || session?.toggleModeUnavailableReason === "busy" || session?.toggleModeUnavailableReason === "maintenance")) void props.refreshSession();
      if (routingState !== null && routingState.sessionBusy === null) void props.refreshRouting?.();
    }
    setOpenFor(open ? undefined : id);
  };
  const anchor = placement === "input"
    ? (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="dsmm-profile-trigger dsmm-input-trigger"
        data-active-dot={dotState}
        aria-label={t("headerProfileLabel")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-describedby={`${prefix}-feedback`}
        onClick={handleTriggerClick}
      >
        <IconBranchOutlineRegular size={14} />
        <span className="dsmm-trigger-label">{t("headerTriggerShort")}</span>
        <span className="dsmm-trigger-chevron" aria-hidden="true">
          <IconChevronDownOutlineRegular size={12} />
        </span>
      </Button>
    )
    : (
      <Button
        type="button"
        size="sm"
        variant="toolbar"
        className="dsmm-profile-trigger"
        data-active-dot={dotState}
        icon={<IconBranchOutlineRegular />}
        aria-label={t("headerProfileLabel")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-describedby={`${prefix}-feedback`}
        onClick={handleTriggerClick}
      />
    );
  return <div className="dsmm-header-profiles" data-dsmm-header-profile data-dsmm-placement={placement} aria-busy={committing}>
    <Menu
      open={open}
      autoFocus
      portal
      side={placement === "input" ? "top" : "bottom"}
      align="start"
      submenuBackLabel={t("headerMenuBack")}
      className="dsmm-profile-anchor"
      listClassName="dsmm-profile-menu"
      items={entries}
      footer={[{ id: "@refresh", icon: <IconRefreshOutlineRegular size={14} />, label: t("headerCompactRefresh"), disabled: committing || state.busy !== null }]}
      anchor={anchor}
      onClose={() => setOpenFor(undefined)} onSelect={(value) => {
        const live = props.readProfileView();
        if (live.currentSessionId !== id || live.sessionViewEpoch !== state.sessionViewEpoch || live.session !== session) return;
        if (value === "@refresh" || value === "@status-refresh") {
          if (committing || state.busy !== null) return;
          void props.refresh();
          void props.refreshRouting?.();
        } else {
          const row = findMenuItem(entries, value);
          if (row === undefined || row.disabled === true) return;
          if (value === "@routing-toggle" || value === "@routing-toggle-inherit" || value.startsWith("@routing-profile:")) {
            const liveRouting = props.readRoutingView ? props.readRoutingView() : routingState;
            if (liveRouting === null || liveRouting.currentSessionId !== id || liveRouting.sessionViewEpoch !== routingState?.sessionViewEpoch || liveRouting.session !== routingSession) return;
            if (value === "@routing-toggle") {
              if (routingSession !== null) void props.setRoutingEnabled?.(!routingSession.enabled);
            } else if (value === "@routing-toggle-inherit") {
              void props.setRoutingEnabled?.(null);
            } else if (value === "@routing-profile:inherit") {
              void props.setRoutingProfile?.("inherit");
            } else if (value === "@routing-profile:none") {
              void props.setRoutingProfile?.("none");
            } else {
              void props.setRoutingProfile?.("selected", value.slice("@routing-profile:".length));
            }
          } else if (value.startsWith("@workspace:")) {
            void props.chooseSessionWorkspace(value.slice("@workspace:".length));
            return;
          } else if (value === "@mode") {
            if (mode !== undefined) void props.setDeepwork(!mode.active);
          } else if (value === "@use-model") {
            void props.useSessionProfileModel();
          } else {
            props.chooseSessionProfile(value || null);
            void props.applySession();
            if (id === null && state.sessionWorkspaceId === null) return;
          }
        }
        setOpenFor(undefined);
      }} />
    <span className="dsmm-profile-announcement" id={`${prefix}-feedback`} role={state.sessionIssue === null || state.sessionReadinessPending ? "status" : "alert"} aria-live="polite" aria-atomic="true">{feedback || currentLabel}{diagnostic === null ? "" : ` ${diagnosticText} ${retryHint}`}</span>
  </div>;
}
