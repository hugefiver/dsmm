import { useEffect, useId, useState } from "react";
import { Button, IconBranchOutlineRegular, Menu } from "@deepseek-ai/dsh-client-ui-primitives";
import type { MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives";
import type { HostObservable, InjectFace, PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import type { ProfilesActions, ProfilesController, ProfilesIssue, ProfilesViewSnapshot } from "./controller.js";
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

type Injected = ProfilesActions & { hooks: { profiles: ProfilesController["store"] }; readProfileView: ProfilesController["store"]["getSnapshot"] };
type RoutingInjected = InjectFace<{
  hooks: { routing: HostObservable<SubagentRoutingViewSnapshot | null> };
  readRoutingView: () => SubagentRoutingViewSnapshot | null;
  setRoutingEnabled: (enabled: boolean | null) => Promise<void>;
  setRoutingProfile: (scope: SubagentRoutingSessionProfileScope, profileId?: string | null) => Promise<void>;
  refreshRouting: () => Promise<void>;
}>;
export type SessionProfilesProps = InjectFace<Injected> & Partial<RoutingInjected> & PropsLocale<"settings.dsmm-profiles"> & { sessionId?: string };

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

/** Root-scoped native menu; an explicitly scoped foreign occurrence still refuses. */
export function SessionProfiles(props: SessionProfilesProps) {
  const prefix = useId();
  const state = props.useProfiles((snapshot: ProfilesViewSnapshot) => snapshot);
  const routingState = props.useRouting ? props.useRouting((snapshot: SubagentRoutingViewSnapshot | null) => snapshot) : null;
  const id = state.currentSessionId;
  const [openFor, setOpenFor] = useState<string | null | undefined>(undefined);
  useEffect(() => { setOpenFor(undefined); }, [id]);
  if (state.childSession || props.sessionId !== undefined && props.sessionId !== id) return null;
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
   const currentLabel = t("headerCurrentProfile", { profile: session === null ? t(state.sessionReadinessPending ? "sessionWaitingReady" : "headerUnavailable") : profileName });
  const entries: MenuEntry[] = [{ type: "label", id: "@current", text: currentLabel }];
  const fallback = session && sessionFallback(session, t);
  if (fallback) entries.push({ type: "label", id: "@fallback", text: fallback });
  for (const warning of profileWarnings(session?.warnings)) entries.push({ type: "label", id: `@warning:${warning.code}`, text: t("warningMarker", { code: warning.code, field: warning.field }) });
  if ((id === null || session?.canApplyOverlay === true) && state.snapshot !== null) entries.push({ type: "label", id: "@future", text: t("sessionFutureDefault", { profile: state.snapshot.profiles.find((profile) => profile.id === state.snapshot!.selectedId)?.label?.trim() || state.snapshot.selectedId || t("sessionBaseline") }) });
  if (feedback !== "" && (state.sessionNotice === null || state.sessionIssue !== null || state.sessionUnconfirmed || session?.refreshRequired || session?.selection.refreshRequired)) entries.push({ type: "label", id: "@status", text: feedback });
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
   const diagnostic = state.sessionIssue === null || state.sessionReadinessPending ? null : menuIssue(state.sessionIssue);
  const diagnosticText = diagnostic === null ? "" : t("headerIssueCode", { code: diagnostic.code }) + (diagnostic.field === undefined ? "" : ` ${t("headerIssueField", { field: diagnostic.field })}`);
  const retryHint = t(state.sessionUnconfirmed ? "sessionUnconfirmedRefresh" : diagnostic?.code === "maintenance" || diagnostic?.code === "busy" ? "headerWaitRetryHint" : "headerRetryHint");
  if (diagnostic !== null) entries.push({ type: "label", id: "@diagnostic", text: diagnosticText }, { type: "label", id: "@retry", text: retryHint });
  if (admission?.selectedId != null && currentSaved === undefined) entries.push({ id: admission.selectedId, label: `${admission.selectedId} — ${t("headerSavedUnavailable")}`, disabled: true });
   if (unknownCaptured) entries.push({ id: "__dsmm_captured_default__", label: t("headerCaptured"), disabled: true });
   if (id === null) {
     entries.push({ type: "separator", id: "@workspace-separator" }, { type: "label", id: "@workspace-heading", text: state.sessionPreparationPending ? t("sessionPendingProfile", { profile: profiles.find(profile => profile.id === state.sessionChoice)?.label?.trim() || state.sessionChoice || t("sessionBaseline") }) : t("sessionWorkspace") });
     for (const workspace of state.sessionWorkspaces) entries.push({ id: `@workspace:${workspace.id}`, label: `${workspace.id === state.sessionWorkspaceId ? "✓ " : ""}${workspace.label}`, disabled: !state.sessionPreparationAvailable || state.dirty || state.invalidFields.length > 0 || state.pendingEditor !== null || state.busy !== null });
     if (state.sessionWorkspaces.length === 0) entries.push({ type: "label", id: "@no-workspaces", text: t("sessionNoWorkspaces") });
   }
  entries.push({ type: "separator", id: "@keep-separator" }, { type: "label", id: "@keep-heading", text: t("headerCompactProfiles") }, { id: "", label: t("sessionBaseline"), disabled });
  if (session !== null && (session.canApplyOverlay !== true || session.applyOverlayUnavailableReason === "new-session-required")) entries.push({ type: "label", id: "@overlay-reason", text: capabilityReason(session.applyOverlayUnavailableReason, t) });
   for (const profile of profiles) entries.push({ id: profile.id, label: (profile.label?.trim() ? profile.label : profile.id) + (profile.error === undefined && isConfigRevision(profile.revision) ? "" : ` — ${t("headerSavedUnavailable")}`) + (profileWarnings(profile.warnings).length ? ` — ${t("warningProfile")}` : ""), disabled: disabled || !isConfigRevision(profile.revision) || profile.error !== undefined });
  entries.push({ type: "separator", id: "@model-separator" }, { id: "@use-model", label: t("headerUseCurrentModel"), disabled: profileDisabled || session?.canSelectModel !== true || session?.profileModel === undefined });
  if (session !== null && session.canSelectModel !== true) entries.push({ type: "label", id: "@model-reason", text: capabilityReason(session.selectModelUnavailableReason, t) });

  const routingSession = id !== null && routingState !== null && routingState.currentSessionId === id ? routingState.session : null;
  let routingSelectedId: string | undefined;
  if (id !== null && routingState !== null) {
    const routingProfiles = (routingState.snapshot?.profiles ?? []).filter(
      profile => profile.error === undefined && typeof profile.revision === "string" && profile.revision.length > 0,
    );
    const routingBusy = routingState.sessionBusy !== null || routingState.busy !== null;
    const routingCanModify = routingSession !== null && routingSession.canModify && !routingBusy;
    const routingStatus = routingSession === null ? null : routingSession.enabled ? t("headerPillOn") : t("headerPillOff");
    entries.push(
      { type: "separator", id: "@routing-separator" },
      { type: "label", id: "@routing-heading", text: routingStatus === null ? t("headerRoutingHeadingIdle") : t("headerRoutingHeading", { status: routingStatus }) },
      {
        id: "@routing-toggle",
        label: (
          <span className="dsmm-menu-row">
            <span className="dsmm-menu-row-main">
              <span>{t("headerRoutingToggle")}</span>
              {routingSession !== null && routingSession.enabledOverride !== null && (
                <span className="dsmm-menu-row-sub">{t("headerRoutingOverrideTag")}</span>
              )}
            </span>
            <span className={`dsmm-menu-pill${routingSession?.enabled ? " is-active" : ""}`}>
              {routingStatus ?? t("headerPillUnavailable")}
            </span>
          </span>
        ),
        disabled: !routingCanModify,
      },
    );
    if (routingSession !== null && routingSession.enabledOverride !== null) {
      entries.push({
        id: "@routing-toggle-inherit",
        label: (
          <span className="dsmm-menu-row">
            <span className="dsmm-menu-row-main">{t("headerRoutingUseGlobalToggle")}</span>
            <span className="dsmm-menu-pill is-muted">
              {routingSession.defaultEnabled ? t("headerPillOn") : t("headerPillOff")}
            </span>
          </span>
        ),
        disabled: !routingCanModify,
      });
    }
    if (routingSession !== null) {
      const defaultRoutingName = routingSession.defaultProfileId === null
        ? t("headerRoutingNoneShort")
        : routingProfiles.find(profile => profile.id === routingSession.defaultProfileId)?.label?.trim() || routingSession.defaultProfileId;
      entries.push(
        {
          id: "@routing-profile:inherit",
          label: (
            <span className="dsmm-menu-row">
              <span className="dsmm-menu-row-main">{t("headerRoutingProfileInherit")}</span>
              <span className="dsmm-menu-pill is-muted">{defaultRoutingName}</span>
            </span>
          ),
          disabled: !routingCanModify,
        },
        {
          id: "@routing-profile:none",
          label: t("headerRoutingProfileNone"),
          disabled: !routingCanModify,
        },
      );
      for (const profile of routingProfiles) {
        entries.push({
          id: `@routing-profile:${profile.id}`,
          label: profile.label?.trim() || profile.id,
          disabled: !routingCanModify,
        });
      }
      if (routingSession.profileScope === "selected" && routingSession.profileId !== null
        && !routingProfiles.some(profile => profile.id === routingSession.profileId)) {
        entries.push({
          id: `@routing-profile:${routingSession.profileId}`,
          label: `${routingSession.profileLabel?.trim() || routingSession.profileId} — ${t("headerSavedUnavailable")}`,
          disabled: true,
        });
      }
      routingSelectedId = routingSession.profileScope === "inherit"
        ? "@routing-profile:inherit"
        : routingSession.profileScope === "none"
          ? "@routing-profile:none"
          : routingSession.profileId !== null
            ? `@routing-profile:${routingSession.profileId}`
            : undefined;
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
    if (routingReason !== "") entries.push({ type: "label", id: "@routing-reason", text: routingReason });
  }

  const activeDot = mode?.active === true || routingSession?.enabled === true;
  const open = openFor === id;
  return <div className="dsmm-header-profiles" data-dsmm-header-profile aria-busy={committing}>
    <Menu open={open} autoFocus portal align="start" className="dsmm-profile-anchor" listClassName="dsmm-profile-menu" items={entries} selectedId={current} selectedIds={routingSelectedId === undefined ? undefined : [routingSelectedId]}
      footer={[{ id: "@refresh", label: t("headerCompactRefresh"), disabled: committing || state.busy !== null }]}
      anchor={<Button type="button" size="sm" variant="toolbar" className="dsmm-profile-trigger" data-active-dot={activeDot ? "true" : undefined} icon={<IconBranchOutlineRegular />} aria-label={t("headerProfileLabel")} aria-haspopup="menu" aria-expanded={open} aria-describedby={`${prefix}-feedback`} onClick={() => {
        if (!open && id !== null) {
          if (!committing && state.sessionIssue?.code !== "conflict" && (session?.applyOverlayUnavailableReason === "busy" || session?.applyOverlayUnavailableReason === "maintenance"
            || session?.toggleModeUnavailableReason === "busy" || session?.toggleModeUnavailableReason === "maintenance")) void props.refreshSession();
          if (routingState !== null && routingState.sessionBusy === null) void props.refreshRouting?.();
        }
        setOpenFor(open ? undefined : id);
      }} />}
      onClose={() => setOpenFor(undefined)} onSelect={(value) => {
         const live = props.readProfileView();
         if (live.currentSessionId !== id || live.sessionViewEpoch !== state.sessionViewEpoch || live.session !== session) return;
        if (value === "@refresh") {
          if (committing || state.busy !== null) return;
          void props.refresh();
          void props.refreshRouting?.();
        } else {
          const row = entries.find((entry) => entry.id === value && !("type" in entry));
          if (row === undefined || !("disabled" in row) || row.disabled) return;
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
