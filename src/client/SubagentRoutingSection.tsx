import { useId, useState } from "react";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsLocale } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { ModelCatalog } from "@deepseek-ai/dsh-api-settings-controller/types";
import { EditableChoice } from "./EditableChoice.js";
import type {
  DifficultyOverrideMode,
  SubagentRoutingActions,
  SubagentRoutingController,
  SubagentRoutingViewSnapshot,
} from "./subagent-routing-controller.js";
import { parseStructuredRoutingDocument, isAliasRouteEntry, isDirectRouteEntry } from "./subagent-routing-structured.js";
import {
  resolveEncouragementPolicy,
  SUBAGENT_ENCOURAGEMENT_POLICIES,
  SUBAGENT_ROUTING_DIFFICULTIES,
} from "../subagent-routing-types.js";
import type {
  SubagentEncouragementPolicy,
  SubagentRoutingCategory,
  SubagentRoutingDifficulty,
  SubagentRoutingDirectRouteEntry,
  SubagentRoutingRouteEntry,
} from "../subagent-routing-types.js";

export type SubagentRoutingInjected = SubagentRoutingActions & { hooks: { routing: SubagentRoutingController["store"] } };
export type SubagentRoutingSectionProps = InjectFace<SubagentRoutingInjected> & PropsLocale<"settings.dsmm-subagent-routing-profiles">;

type TFunc = SubagentRoutingSectionProps["t"];

function resolveEfforts(
  catalog: ModelCatalog | null,
  route: SubagentRoutingDirectRouteEntry | undefined,
) {
  if (catalog === null || route === undefined) return [];
  const group = catalog.groups.find(candidate => candidate.id === route.provider);
  const model = group?.models.find(candidate => candidate.id === route.model);
  return model?.reasoning?.efforts ?? [];
}

function AliasSelector(props: {
  id: string;
  value: string;
  aliases: Readonly<Record<string, SubagentRoutingDirectRouteEntry>>;
  disabled: boolean;
  t: TFunc;
  onChange: (aliasId: string) => void;
}) {
  const { id, value, aliases, disabled, t, onChange } = props;
  const aliasEntries = Object.entries(aliases);
  if (aliasEntries.length === 0) {
    return (
      <>
        <Input
          id={id}
          className="dsmm-input"
          disabled={disabled}
          value={value}
          placeholder={t("aliasIdPlaceholder")}
          onChange={event => onChange(event.currentTarget.value)}
        />
        <p className="dsmm-hint">{t("noAliasesDefinedHint")}</p>
      </>
    );
  }
  const missingCurrent = value !== "" && !Object.hasOwn(aliases, value);
  return (
    <select
      id={id}
      className="dsmm-input"
      disabled={disabled}
      value={value}
      onChange={event => onChange(event.currentTarget.value)}
    >
      {value === "" && <option value="">{t("chooseAlias")}</option>}
      {missingCurrent && <option value={value}>{`${value} (${t("aliasMissing")})`}</option>}
      {aliasEntries.map(([aliasId, target]) => (
        <option key={aliasId} value={aliasId}>
          {`${aliasId} -> ${target.provider}/${target.model}`}
        </option>
      ))}
    </select>
  );
}

function RouteRow(props: {
  idPrefix: string;
  route: SubagentRoutingRouteEntry;
  aliases: Readonly<Record<string, SubagentRoutingDirectRouteEntry>>;
  catalog: ModelCatalog | null;
  disabled: boolean;
  t: TFunc;
  onChangeMode?: (mode: "direct" | "alias") => void;
  onChangeRoute: (provider: string, model: string) => void;
  onChangeAlias?: (aliasId: string) => void;
  onChangeEffort: (effort: string | undefined) => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onRemove?: () => void;
}) {
  const {
    idPrefix,
    route,
    aliases,
    catalog,
    disabled,
    t,
    onChangeMode,
    onChangeRoute,
    onChangeAlias,
    onChangeEffort,
    onMoveUp,
    onMoveDown,
    onRemove,
  } = props;
  const providers = catalog?.groups ?? [];
  const isAlias = isAliasRouteEntry(route);
  const directTarget = isAlias ? aliases[route.alias] : route;
  const group = isAlias ? undefined : providers.find(candidate => candidate.id === route.provider);
  const efforts = resolveEfforts(catalog, directTarget);

  return (
    <div className="dsmm-route-fields">
      {onChangeMode && (
        <div className="dsmm-field dsmm-route-mode-field">
          <label htmlFor={`${idPrefix}-mode`}>{t("routeMode")}</label>
          <select
            id={`${idPrefix}-mode`}
            className="dsmm-input"
            disabled={disabled}
            value={isAlias ? "alias" : "direct"}
            onChange={event => onChangeMode(event.currentTarget.value as "direct" | "alias")}
          >
            <option value="direct">{t("routeModeDirect")}</option>
            <option value="alias">{t("routeModeAlias")}</option>
          </select>
        </div>
      )}
      {isAlias ? (
        <div className="dsmm-field">
          <label htmlFor={`${idPrefix}-alias`}>{t("aliasSelect")}</label>
          <AliasSelector
            id={`${idPrefix}-alias`}
            value={route.alias}
            aliases={aliases}
            disabled={disabled}
            t={t}
            onChange={aliasId => onChangeAlias?.(aliasId)}
          />
        </div>
      ) : (
        <>
          <div className="dsmm-field">
            <label htmlFor={`${idPrefix}-provider`}>{t("provider")}</label>
            <EditableChoice
              id={`${idPrefix}-provider`}
              label={t("provider")}
              value={route.provider}
              options={providers}
              disabled={disabled}
              onChange={provider => onChangeRoute(provider, route.model)}
              onSelect={provider => onChangeRoute(provider, "")}
            />
          </div>
          <div className="dsmm-field">
            <label htmlFor={`${idPrefix}-model`}>{t("model")}</label>
            <EditableChoice
              id={`${idPrefix}-model`}
              label={t("model")}
              value={route.model}
              options={group?.models ?? []}
              disabled={disabled}
              onChange={modelId => onChangeRoute(route.provider, modelId)}
            />
          </div>
        </>
      )}
      <div className="dsmm-field">
        <label htmlFor={`${idPrefix}-effort`}>{t("reasoningEffort")}</label>
        <EditableChoice
          id={`${idPrefix}-effort`}
          label={t("reasoningEffort")}
          value={route.reasoningEffort ?? ""}
          options={efforts}
          disabled={disabled}
          placeholder={t("effortDefault")}
          onChange={effort => onChangeEffort(effort || undefined)}
        />
      </div>
      {(onMoveUp || onMoveDown || onRemove) && (
        <div className="dsmm-actions">
          {onMoveUp && <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onMoveUp}>{t("moveUp")}</Button>}
          {onMoveDown && <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onMoveDown}>{t("moveDown")}</Button>}
          {onRemove && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onRemove}>{t("removeRoute")}</Button>}
        </div>
      )}
    </div>
  );
}

function difficultyLabel(t: TFunc, level: SubagentRoutingDifficulty): string {
  if (level === "low") return t("difficultyLow");
  if (level === "medium") return t("difficultyMedium");
  return t("difficultyHigh");
}

function policyLabel(t: TFunc, policy: SubagentEncouragementPolicy): string {
  if (policy === "all") return t("policyAll");
  if (policy === "starred-only") return t("policyStarredOnly");
  return t("policyStandard");
}

function CategoryCard(props: {
  prefix: string;
  categoryId: string;
  category: SubagentRoutingCategory;
  aliases: Readonly<Record<string, SubagentRoutingDirectRouteEntry>>;
  canRemove: boolean;
  catalog: ModelCatalog | null;
  disabled: boolean;
  actions: SubagentRoutingActions;
  t: TFunc;
}) {
  const { prefix, categoryId, category, aliases, canRemove, catalog, disabled, actions, t } = props;
  const catPrefix = `${prefix}-cat-${categoryId}`;
  const firstRoute = category.chain[0];
  const resolvedFirst = firstRoute === undefined
    ? undefined
    : isAliasRouteEntry(firstRoute)
      ? aliases[firstRoute.alias]
      : firstRoute;
  const defaultEfforts = resolveEfforts(catalog, resolvedFirst);
  const starred = category.starred === true;

  return (
    <fieldset
      data-dsmm-routing-category={categoryId}
      className={starred ? "dsmm-category-card is-starred" : "dsmm-category-card"}
    >
      <legend className="dsmm-category-legend">
        <button
          type="button"
          className={`dsmm-star-toggle${starred ? " is-starred" : ""}`}
          disabled={disabled}
          aria-pressed={starred}
          aria-label={t(starred ? "unstarCategory" : "starCategory", { id: categoryId })}
          title={t(starred ? "unstarCategory" : "starCategory", { id: categoryId })}
          onClick={() => actions.toggleCategoryStarred(categoryId)}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path
              d="M8 1.5l1.95 3.95 4.36.63-3.15 3.07.74 4.35L8 11.45 4.1 13.5l.74-4.35L1.69 6.08l4.36-.63L8 1.5z"
              fill={starred ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <code>{categoryId}</code>
        {category.label?.trim() ? <span>{` · ${category.label.trim()}`}</span> : null}
        {starred && <span className="dsmm-starred-badge">{t("categoryStarredTag")}</span>}
      </legend>

      <div className="dsmm-route-fields">
        <div className="dsmm-field">
          <label htmlFor={`${catPrefix}-label`}>{t("categoryLabel")}</label>
          <Input
            id={`${catPrefix}-label`}
            className="dsmm-input"
            disabled={disabled}
            value={category.label ?? ""}
            placeholder={categoryId}
            onChange={event => {
              const next = event.currentTarget.value;
              actions.editPath(["categories", categoryId, "label"], next === "" ? undefined : next);
            }}
          />
        </div>
        <div className="dsmm-field">
          <label htmlFor={`${catPrefix}-desc`}>{t("categoryDescription")}</label>
          <Input
            id={`${catPrefix}-desc`}
            className="dsmm-input"
            disabled={disabled}
            value={category.description}
            onChange={event => actions.editPath(["categories", categoryId, "description"], event.currentTarget.value)}
          />
        </div>
      </div>

      <div className="dsmm-field">
        <h3>{t("chainHeading")}</h3>
        {category.chain.length === 0 ? (
          <p className="dsmm-hint">{t("chainEmpty")}</p>
        ) : (
          category.chain.map((route, idx) => (
            <RouteRow
              key={`${catPrefix}-chain-${idx}`}
              idPrefix={`${catPrefix}-chain-${idx}`}
              route={route}
              aliases={aliases}
              catalog={catalog}
              disabled={disabled}
              t={t}
              onChangeMode={mode => actions.setChainRouteMode(categoryId, idx, mode)}
              onChangeRoute={(provider, model) => actions.editChainRoute(categoryId, idx, provider, model)}
              onChangeAlias={aliasId => actions.editChainRouteAlias(categoryId, idx, aliasId)}
              onChangeEffort={effort => actions.editPath(["categories", categoryId, "chain", idx, "reasoningEffort"], effort)}
              onMoveUp={idx > 0 ? () => actions.moveChainRoute(categoryId, idx, idx - 1) : undefined}
              onMoveDown={idx + 1 < category.chain.length ? () => actions.moveChainRoute(categoryId, idx, idx + 1) : undefined}
              onRemove={() => actions.removeChainRoute(categoryId, idx)}
            />
          ))
        )}
        <div className="dsmm-actions">
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => actions.addChainRoute(categoryId)}>
            {t("addRoute")}
          </Button>
          {canRemove && (
            <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => actions.removeCategory(categoryId)}>
              {t("removeCategory")}
            </Button>
          )}
        </div>
      </div>

      <details className="dsmm-advanced">
        <summary>{t("difficultiesHeading")}</summary>
        <div className="dsmm-structured">
          {SUBAGENT_ROUTING_DIFFICULTIES.map(level => {
            const override = category.difficulties?.[level];
            const mode: DifficultyOverrideMode = override === undefined
              ? "unset"
              : isAliasRouteEntry(override)
                ? "alias"
                : isDirectRouteEntry(override)
                  ? "route"
                  : "effort";
            const diffPrefix = `${catPrefix}-diff-${level}`;
            return (
              <div key={level} className="dsmm-field">
                <label htmlFor={`${diffPrefix}-mode`}>{difficultyLabel(t, level)}</label>
                <select
                  id={`${diffPrefix}-mode`}
                  className="dsmm-input"
                  disabled={disabled}
                  value={mode}
                  onChange={event => actions.setDifficultyMode(categoryId, level, event.currentTarget.value as DifficultyOverrideMode)}
                >
                  <option value="unset">{t("difficultyModeUnset")}</option>
                  <option value="effort">{t("difficultyModeEffort")}</option>
                  <option value="route">{t("difficultyModeRoute")}</option>
                  <option value="alias">{t("difficultyModeAlias")}</option>
                </select>
                {mode === "effort" && override !== undefined && (
                  <EditableChoice
                    id={`${diffPrefix}-effort`}
                    label={`${difficultyLabel(t, level)} ${t("reasoningEffort")}`}
                    value={override.reasoningEffort ?? ""}
                    options={defaultEfforts}
                    disabled={disabled}
                    placeholder={t("effortDefault")}
                    onChange={effort => actions.editPath(["categories", categoryId, "difficulties", level, "reasoningEffort"], effort)}
                  />
                )}
                {mode === "route" && override !== undefined && isDirectRouteEntry(override) && (
                  <RouteRow
                    idPrefix={diffPrefix}
                    route={override}
                    aliases={aliases}
                    catalog={catalog}
                    disabled={disabled}
                    t={t}
                    onChangeRoute={(provider, model) => actions.editDifficultyRoute(categoryId, level, provider, model)}
                    onChangeEffort={effort => actions.editPath(["categories", categoryId, "difficulties", level, "reasoningEffort"], effort)}
                  />
                )}
                {mode === "alias" && override !== undefined && isAliasRouteEntry(override) && (
                  <RouteRow
                    idPrefix={diffPrefix}
                    route={override}
                    aliases={aliases}
                    catalog={catalog}
                    disabled={disabled}
                    t={t}
                    onChangeRoute={(provider, model) => actions.editDifficultyRoute(categoryId, level, provider, model)}
                    onChangeAlias={aliasId => actions.editDifficultyAlias(categoryId, level, aliasId)}
                    onChangeEffort={effort => actions.editPath(["categories", categoryId, "difficulties", level, "reasoningEffort"], effort)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </details>
    </fieldset>
  );
}

export function SubagentRoutingSection(props: SubagentRoutingSectionProps) {
  const { t } = props;
  const state: SubagentRoutingViewSnapshot = props.useRouting(snapshot => snapshot);
  const prefix = useId();
  const [newCatId, setNewCatId] = useState("");
  const [newCatLabel, setNewCatLabel] = useState("");
  const [newCatDesc, setNewCatDesc] = useState("");
  const [catError, setCatError] = useState(false);
  const [newAliasId, setNewAliasId] = useState("");
  const [aliasError, setAliasError] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const snapshot = state.snapshot;
  const editor = state.editor;
  const disabled = state.busy !== null || state.pendingEditor !== null;
  const readOnly = snapshot?.readOnly === true;
  const editorDisabled = disabled || readOnly || editor?.refreshRequired === true;
  const doc = editor === null ? null : parseStructuredRoutingDocument(editor.content);
  const rawInvalid = editor !== null && doc === null;
  const canSave = !editorDisabled && state.dirty && !rawInvalid && editor !== null;
  const isSelected = editor !== null && editor.revision !== null && snapshot?.selectedId === editor.id;
  const canApply = !editorDisabled && !state.dirty && editor !== null && editor.revision !== null && !isSelected;
  const canDelete = !editorDisabled && editor !== null && editor.revision !== null && !isSelected;

  const issueMessage = state.issue === null
    ? null
    : state.issue.kind === "transport"
      ? t("errorTransport")
      : state.issue.code === "conflict"
        ? t("errorConflict")
        : state.issue.message
          ? t("errorValidation", { message: state.issue.message })
          : t("errorGeneric");

  const noticeMessage = state.notice === null
    ? null
    : state.notice.key === "saved"
      ? t("noticeSaved", { id: state.notice.id ?? "" })
      : state.notice.key === "applied"
        ? t("noticeApplied", { id: state.notice.id ?? "" })
        : state.notice.key === "deleted"
          ? t("noticeDeleted", { id: state.notice.id ?? "" })
          : t("noticeCleared");

  const handleAddCategory = () => {
    const ok = props.addCategory(newCatId, newCatLabel, newCatDesc);
    if (ok) {
      setNewCatId("");
      setNewCatLabel("");
      setNewCatDesc("");
      setCatError(false);
    } else {
      setCatError(true);
    }
  };

  const handleAddAlias = () => {
    const firstGroup = state.catalog?.groups.find(group => group.models.length > 0);
    const ok = props.addAlias(newAliasId, firstGroup?.id ?? "", firstGroup?.models[0]?.id ?? "");
    if (ok) {
      setNewAliasId("");
      setAliasError(false);
    } else {
      setAliasError(true);
    }
  };

  const aliases = doc?.aliases ?? {};
  const aliasEntries = Object.entries(aliases);
  const categoryEntries = doc ? Object.entries(doc.categories) : [];
  const inheritedPolicy: SubagentEncouragementPolicy | undefined = snapshot !== null
    && (snapshot.encouragementPolicy !== undefined || snapshot.encourageSubagent !== undefined)
    ? resolveEncouragementPolicy(snapshot, null)
    : undefined;
  const explicitPolicy: SubagentEncouragementPolicy | undefined = doc === null
    ? undefined
    : doc.encouragementPolicy !== undefined
      ? doc.encouragementPolicy
      : doc.encourageSubagent !== undefined
        ? (doc.encourageSubagent ? "all" : "standard")
        : undefined;
  const effectivePolicy: SubagentEncouragementPolicy = doc === null
    ? (inheritedPolicy ?? "standard")
    : resolveEncouragementPolicy(snapshot ?? {}, doc);
  const hasStarredCategory = categoryEntries.some(([, category]) => category.starred === true);

  return (
    <section className="dsmm-profiles dsmm-named-profiles" aria-labelledby={`${prefix}-heading`}>
      <h2 id={`${prefix}-heading`}>{t("title")}</h2>
      <p className="dsmm-hint">{t("description")}</p>

      <div className="dsmm-effective-summary">
        <div className="dsmm-summary-row">
          <span className="dsmm-summary-label">{t("defaultSummary")}</span>
          <span className="dsmm-summary-val">
            {snapshot?.selectedId ? t("activeDefault", { id: snapshot.selectedId }) : t("noDefault")}
          </span>
        </div>
        {snapshot?.routingEnabled !== undefined && (
          <div className="dsmm-summary-row">
            <span className="dsmm-summary-label">{t("routingStatusLabel")}</span>
            <span className="dsmm-summary-val">
              {snapshot.routingEnabled ? t("routingStatusOn") : t("routingStatusOff")}
            </span>
          </div>
        )}
        {snapshot?.orchestratorEnabled !== undefined && (
          <div className="dsmm-summary-row">
            <span className="dsmm-summary-label">{t("orchestratorStatusLabel")}</span>
            <span className="dsmm-summary-val">
              {snapshot.orchestratorEnabled ? t("orchestratorStatusOn") : t("orchestratorStatusOff")}
            </span>
          </div>
        )}
        {inheritedPolicy !== undefined && (
          <div className="dsmm-summary-row">
            <span className="dsmm-summary-label">{t("policyStatusLabel")}</span>
            <span className="dsmm-summary-val">{policyLabel(t, inheritedPolicy)}</span>
          </div>
        )}
        <p className="dsmm-hint">{t("newSessionsHint")}</p>
      </div>

      {issueMessage && <p role="alert">{issueMessage}</p>}
      {noticeMessage && <p role="status">{noticeMessage}</p>}

      {state.pendingEditor !== null && (
        <div role="alertdialog" className="dsmm-effective-summary">
          <p>{t("discardPrompt")}</p>
          <div className="dsmm-actions">
            <Button type="button" size="sm" variant="primary" onClick={() => void props.discardAndOpen()}>{t("discard")}</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => props.cancelDiscard()}>{t("cancel")}</Button>
          </div>
        </div>
      )}

      {confirmDeleteId !== null && (
        <div role="alertdialog" className="dsmm-effective-summary">
          <p>{t("deleteConfirm", { id: confirmDeleteId })}</p>
          <div className="dsmm-actions">
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={disabled}
              onClick={() => {
                const target = confirmDeleteId;
                setConfirmDeleteId(null);
                void props.remove(target);
              }}
            >
              {t("confirm")}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirmDeleteId(null)}>{t("cancel")}</Button>
          </div>
        </div>
      )}

      <div className="dsmm-browse-row">
        <label htmlFor={`${prefix}-select`}>{t("selectProfile")}</label>
        <select
          id={`${prefix}-select`}
          className="dsmm-input"
          disabled={disabled || !snapshot}
          value={editor === null ? "" : editor.revision === null ? "__new__" : editor.id}
          onChange={event => {
            const val = event.currentTarget.value;
            if (val && val !== "__new__") void props.open(val);
          }}
        >
          <option value="">{t("chooseProfile")}</option>
          {editor !== null && editor.revision === null && <option value="__new__">{t("newDraftLabel")}</option>}
          {(snapshot?.profiles ?? []).map(item => (
            <option key={item.id} value={item.id}>
              {item.label ? `${item.label} (${item.id})` : item.id}
            </option>
          ))}
        </select>
        <Button type="button" size="sm" variant="outline" disabled={disabled || readOnly} onClick={() => void props.create()}>
          {t("newProfile")}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void props.refresh()}>
          {state.busy === "refresh" ? t("refreshing") : t("refresh")}
        </Button>
        {snapshot?.selectedId !== null && snapshot?.selectedId !== undefined && (
          <Button type="button" size="sm" variant="ghost" disabled={disabled || readOnly} onClick={() => void props.clearDefault()}>
            {state.busy === "clear" ? t("clearing") : t("clearDefault")}
          </Button>
        )}
      </div>

      {snapshot !== null && snapshot.profiles.length === 0 && editor === null && (
        <p className="dsmm-hint">{t("empty")}</p>
      )}

      {editor !== null && (
        <div className="dsmm-structured">
          <div className="dsmm-save-bar">
            <div className="dsmm-actions">
              <Button type="button" size="sm" variant="primary" disabled={!canSave} onClick={() => void props.save()}>
                {state.busy === "save" ? t("saving") : t("save")}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={!canApply} onClick={() => void props.apply()}>
                {state.busy === "apply" ? t("applying") : t("apply")}
              </Button>
              {state.dirty && (
                <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => props.discard()}>
                  {t("discard")}
                </Button>
              )}
              {editor.revision !== null && (
                <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => void props.reload()}>
                  {t("reload")}
                </Button>
              )}
              {editor.revision !== null && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!canDelete}
                  title={isSelected ? t("deleteBlockedSelected") : undefined}
                  onClick={() => setConfirmDeleteId(editor.id)}
                >
                  {state.busy === "delete" ? t("deleting") : t("deleteProfile")}
                </Button>
              )}
            </div>
            <p className="dsmm-hint">
              {state.dirty ? t("dirty") : isSelected ? t("savedApplied") : t("savedNotApplied")}
            </p>
          </div>

          <div className="dsmm-basic-settings">
            <div className="dsmm-field">
              <label htmlFor={`${prefix}-id`}>{t("profileId")}</label>
              <Input
                id={`${prefix}-id`}
                className="dsmm-input"
                disabled={editorDisabled || editor.revision !== null}
                value={editor.id}
                onChange={event => props.editId(event.currentTarget.value)}
              />
              <p className="dsmm-hint">{t("profileIdHint")}</p>
            </div>

            {doc !== null && (
              <>
                <div className="dsmm-field">
                  <label htmlFor={`${prefix}-label`}>{t("profileLabel")}</label>
                  <Input
                    id={`${prefix}-label`}
                    className="dsmm-input"
                    disabled={editorDisabled}
                    value={doc.label ?? ""}
                    placeholder={t("profileLabelPlaceholder")}
                    onChange={event => {
                      const val = event.currentTarget.value;
                      props.editPath(["label"], val === "" ? undefined : val);
                    }}
                  />
                </div>
                <div className="dsmm-field">
                  <label htmlFor={`${prefix}-notes`}>{t("profileNotes")}</label>
                  <Input
                    id={`${prefix}-notes`}
                    className="dsmm-input"
                    disabled={editorDisabled}
                    value={doc.notes ?? ""}
                    placeholder={t("profileNotesPlaceholder")}
                    onChange={event => {
                      const val = event.currentTarget.value;
                      props.editPath(["notes"], val === "" ? undefined : val);
                    }}
                  />
                </div>
                <div className="dsmm-field">
                  <label htmlFor={`${prefix}-policy`}>{t("policyLabel")}</label>
                  <select
                    id={`${prefix}-policy`}
                    className="dsmm-input"
                    disabled={editorDisabled}
                    value={explicitPolicy ?? "inherit"}
                    onChange={event => {
                      const val = event.currentTarget.value;
                      props.setEncouragementPolicy(val === "inherit" ? undefined : val as SubagentEncouragementPolicy);
                    }}
                  >
                    <option value="inherit">
                      {inheritedPolicy === undefined
                        ? t("policyModeInherit")
                        : t("policyModeInheritWith", { policy: policyLabel(t, inheritedPolicy) })}
                    </option>
                    {SUBAGENT_ENCOURAGEMENT_POLICIES.map(policy => (
                      <option key={policy} value={policy}>{policyLabel(t, policy)}</option>
                    ))}
                  </select>
                  <p className="dsmm-hint">{t("policyHint")}</p>
                  {effectivePolicy === "starred-only" && !hasStarredCategory && (
                    <p className="dsmm-hint" data-dsmm-starred-empty-hint="">{t("starredOnlyNoStarredHint")}</p>
                  )}
                </div>
              </>
            )}
          </div>

          {state.catalogUnavailable && <p className="dsmm-hint">{t("catalogUnavailable")}</p>}

          {rawInvalid ? (
            <p role="alert">{t("rawInvalidNotice")}</p>
          ) : (
            <div className="dsmm-structured">
              <fieldset className="dsmm-routing-aliases" data-dsmm-routing-aliases>
                <legend>{t("aliasesHeading")}</legend>
                <p className="dsmm-hint">{t("aliasesHint")}</p>
                {aliasEntries.length === 0 ? (
                  <p className="dsmm-hint">{t("aliasesEmpty")}</p>
                ) : (
                  aliasEntries.map(([aliasId, entry]) => (
                    <div key={aliasId} className="dsmm-alias-row" data-dsmm-routing-alias={aliasId}>
                      <div className="dsmm-alias-header">
                        <code>{aliasId}</code>
                      </div>
                      <RouteRow
                        idPrefix={`${prefix}-alias-${aliasId}`}
                        route={entry}
                        aliases={aliases}
                        catalog={state.catalog}
                        disabled={editorDisabled}
                        t={t}
                        onChangeRoute={(provider, model) => props.editAlias(aliasId, provider, model)}
                        onChangeEffort={effort => props.editAliasEffort(aliasId, effort)}
                        onRemove={() => props.removeAlias(aliasId)}
                      />
                    </div>
                  ))
                )}
                <div className="dsmm-alias-add-row">
                  <div className="dsmm-field">
                    <label htmlFor={`${prefix}-new-alias-id`}>{t("newAliasId")}</label>
                    <Input
                      id={`${prefix}-new-alias-id`}
                      className="dsmm-input"
                      disabled={editorDisabled}
                      value={newAliasId}
                      placeholder={t("newAliasIdPlaceholder")}
                      onChange={event => { setNewAliasId(event.currentTarget.value); setAliasError(false); }}
                    />
                  </div>
                  <Button type="button" size="sm" variant="outline" disabled={editorDisabled} onClick={handleAddAlias}>
                    {t("addAlias")}
                  </Button>
                </div>
                {aliasError && <p role="alert">{t("invalidAliasId")}</p>}
              </fieldset>

              <h3>{t("categoriesHeading")}</h3>
              <p className="dsmm-hint">{t("categoriesHint")}</p>

              {categoryEntries.map(([catId, category]) => (
                <CategoryCard
                  key={catId}
                  prefix={prefix}
                  categoryId={catId}
                  category={category}
                  aliases={aliases}
                  canRemove={categoryEntries.length > 1}
                  catalog={state.catalog}
                  disabled={editorDisabled}
                  actions={props}
                  t={t}
                />
              ))}

              <fieldset>
                <legend>{t("addCategoryTitle")}</legend>
                <div className="dsmm-route-fields">
                  <div className="dsmm-field">
                    <label htmlFor={`${prefix}-new-cat-id`}>{t("newCategoryId")}</label>
                    <Input
                      id={`${prefix}-new-cat-id`}
                      className="dsmm-input"
                      disabled={editorDisabled}
                      value={newCatId}
                      placeholder={t("newCategoryIdPlaceholder")}
                      onChange={event => { setNewCatId(event.currentTarget.value); setCatError(false); }}
                    />
                  </div>
                  <div className="dsmm-field">
                    <label htmlFor={`${prefix}-new-cat-label`}>{t("newCategoryLabel")}</label>
                    <Input
                      id={`${prefix}-new-cat-label`}
                      className="dsmm-input"
                      disabled={editorDisabled}
                      value={newCatLabel}
                      placeholder={t("newCategoryLabelPlaceholder")}
                      onChange={event => setNewCatLabel(event.currentTarget.value)}
                    />
                  </div>
                  <div className="dsmm-field">
                    <label htmlFor={`${prefix}-new-cat-desc`}>{t("newCategoryDescription")}</label>
                    <Input
                      id={`${prefix}-new-cat-desc`}
                      className="dsmm-input"
                      disabled={editorDisabled}
                      value={newCatDesc}
                      placeholder={t("newCategoryDescriptionPlaceholder")}
                      onChange={event => setNewCatDesc(event.currentTarget.value)}
                    />
                  </div>
                </div>
                {catError && <p role="alert">{t("invalidCategoryId")}</p>}
                <div className="dsmm-actions">
                  <Button type="button" size="sm" variant="outline" disabled={editorDisabled} onClick={handleAddCategory}>
                    {t("addCategory")}
                  </Button>
                </div>
              </fieldset>
            </div>
          )}

          <details className="dsmm-advanced" open={rawInvalid || undefined}>
            <summary>{t("jsoncSection")}</summary>
            <div className="dsmm-field">
              <p className="dsmm-hint">{t("jsoncHint")}</p>
              <textarea
                id={`${prefix}-jsonc`}
                className="dsmm-input"
                rows={16}
                disabled={editorDisabled}
                value={editor.content}
                onChange={event => props.editContent(event.currentTarget.value)}
              />
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
