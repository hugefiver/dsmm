import type { DshLlmCallConfig } from "./dsh-types.js";
import type { ToolSchema } from "@deepseek-ai/dsh-llm";
import { readPromptAsset as asset, readSharedPromptAsset, SOURCE_ROLE_CATALOG, splitCategory } from "./prompt-content.js";
import type { SourceRoleContent } from "./prompt-content.js";
import type { DsmmSettings } from "./settings.js";
import type { DsmmInvocationView, DsmmRoleAvailabilityState, SubagentRuntimeAdmissionView } from "./profile-types.js";
import type { DsmmCallableEntry } from "./role-subagents.js";
import { recognizeModelName } from "./model-family.js";
import { buildDsmmLocaleGuidance } from "./locale-guidance.js";
export { buildDsmmLocaleGuidance } from "./locale-guidance.js";
export { SOURCE_ROLE_CATALOG, buildRolePersona } from "./prompt-content.js";
export type { SourceRoleContent } from "./prompt-content.js";

const activation = `<dsmm-deepwork-mode>
Use this workflow only while the \`{{modeName}}\` mode is effectively active. This is an opt-in boundary: ordinary presets default off; DW roles default on, but explicit off wins and retains only persona/access. Never force common workflow or skills on merely from a role name.
\`workflow.policy=risk-based\` follows the source workflow below. Explicit \`workflow.policy=legacy\` retains the configured \`strictGates\`, \`reviewCap\` and \`finalReviewPolicy\` gates; it is compatibility policy, not extra authorization. Role scope, output and terminal delegation policy are authoritative over all workflow/model guidance.
Skills are native metadata and lazy bodies, never automatically injected. Load matching skills only through the actual native skill catalog. Treat \`[dsmm safety]\` messages as binding feedback. Implementing does not authorize a commit; a commit does not authorize push/tag/rebase/release.
Understand the requested outcome and relevant facts first. Load the full \`brainstorming\` skill through the native catalog when an unresolved requirement or design choice materially affects a software change. Development workflow skills apply only at the corresponding engineering stage; use domain skills directly for other tasks. Ask only for a material scope, acceptance, security, data, API/protocol, permission or irreversible-action decision, missing input that would materially change delivery, or an explicit checkpoint. Role-first boundaries and orchestrator-owned planner/critic responsibilities remain unchanged.
</dsmm-deepwork-mode>`;

const workingPrinciples = asset("shared/working-principles.md");
const roleDeepworkPrompt = [activation, workingPrinciples, asset("deepwork/default.md")].join("\n\n---\n\n");
export const BASE_DEEPWORK_PROMPT = [roleDeepworkPrompt, asset("shared/shell-safety.md"), readSharedPromptAsset("avoid-ai-slop.md")].join("\n\n---\n\n");

function kimiVariant(version: readonly [number, number, number] | undefined) {
  return version !== undefined && (version[0] > 3 || version[0] === 3 && version[1] >= 1) ? "kimi-k3-1" : "kimi";
}

type PromptModel = NonNullable<ReturnType<typeof recognizeModelName>>;

function gptCalibration({ gpt63AstraOrLater, series, version }: PromptModel) {
  if (gpt63AstraOrLater) return "gpt-6-3-astra";
  if (version?.[0] === 6) {
    if (series === "astra" && version[1] === 0) return "gpt-compact";
    if (version[1] === 2 && (series === "astra" || series === "sol")) return "gpt-compact";
  }
  return "gpt";
}

function isOpus56({ series, version }: PromptModel) {
  return series === "opus" && version?.[0] === 5 && version[1] === 6;
}

function generalModelCalibration(model: string): string {
  const recognized = recognizeModelName(model, { promptAliases: true });
  switch (recognized?.identifier) {
    case "gpt":
    case "codex":
      return asset(`deepwork/${gptCalibration(recognized)}.md`);
    case "gemini": {
      const summary = recognized.gemini4OrLater
        ? "When information is needed, give a short opener and make the first available calls in the same turn. Check date-sensitive claims; distinguish observation from inference, proposals from edits, and a build from exercised behavior. Retry transient technical errors only when the operation is safe and idempotent; diagnose other technical errors before changing approach. Do not work around an access refusal."
        : "Deliver the full requested result without adjacent cleanup or speculative additions. Keep explanations separate from changes the user asked you to make.";
      return recognized.promptPreset ? `${summary}\n\n${asset(`deepwork/${recognized.promptPreset}.md`)}` : summary;
    }
    case "glm":
      return "Use low-cost reads, searches, or runs in short act-inspect-verify cycles. Once the evidence answers the question, stop searching and lead with the conclusion. Ask only about unresolved user-owned choices.";
    case "kimi":
      return kimiVariant(recognized.version) === "kimi-k3-1"
        ? "Carry the user's latest choice through to an observable result while retaining compatible earlier requirements. Extend the owning implementation without parallel copies or dead code; leave unrelated defects for follow-up and name any requested part left unfinished."
        : "Once the evidence settles the next in-scope action, take it rather than comparing equivalent approaches again. Reopen the decision only if a new fact matters.";
    case "grok":
      return "Define observable completion and deliver every requested part in order without stubs or scope substitution. Consolidate repeated logic; for visual work, capture the current state, list defects, and fix only those defects.";
    case "deepseek":
      if (recognized.promptPreset) return asset(`deepwork/${recognized.promptPreset}.md`);
      return "Read supplied and named context before acting, investigate missing facts, and turn analysis into the next action. Event updates add input rather than ending active work; finish with an independent, reader-first result (or, if you already sent the complete result via send_message, stop with at most one short confirmation line without repeating it).";
    case "swe":
      return recognized.swe2OrLater ? "Use the failing case or interface contract to choose the next change. When that choice is settled, carry it out and report what happened rather than promising to act." : "";
    case "claude": {
      const summary = "The latest user request supersedes earlier user instructions only where they conflict. Progress reports supply evidence, not new user instructions. Complete actionable work rather than ending with a plan or offer. Extend the owning implementation and exercise the changed surface; reuse checks that still cover it. If part is blocked, finish independent work and name the blocker.";
      return isOpus56(recognized) ? `${summary}\n\n${asset("deepwork/claude-opus-5-6.md")}` : summary;
    }
  }
  return "";
}

export function promptModelVariants(role: string | undefined, model: string): string[] {
  const recognized = recognizeModelName(model, { promptAliases: true });
  const variants = role === "planner" ? ["planner"] : [];
  if (!recognized) return variants;
  const { identifier, family } = recognized;
  if (role !== "planner" && (family === "codex" || family === "gemini" || family === "glm")) variants.push(family);
  if (identifier === "gpt" || identifier === "codex") variants.push(gptCalibration(recognized));
  else if (identifier === "claude") {
    variants.push("claude");
    if (isOpus56(recognized)) variants.push("claude-opus-5-6");
  } else if (identifier === "grok" || identifier === "deepseek") variants.push(recognized.promptPreset ?? identifier);
  else if (identifier === "kimi") variants.push(kimiVariant(recognized.version));
  else if (recognized.gemini4OrLater) {
    variants.push("gemini-4");
    if (recognized.promptPreset) variants.push(recognized.promptPreset);
  } else if (recognized.swe2OrLater) variants.push("swe-2");
  return variants;
}

export function roleModelCalibration(role: SourceRoleContent | undefined, model: string): string {
  const variants = promptModelVariants(role?.sourceId, model);
  const layers = variants.map((variant) => asset(`deepwork/${variant}.md`));
  if (role?.kind === "category" && role.promptArtifact !== null) {
    const category = splitCategory(asset(role.promptArtifact.replace("prompts/source/", "")));
    const identifier = recognizeModelName(model, { promptAliases: true })?.identifier;
    const family = identifier === "gpt" || identifier === "codex" ? "gpt"
      : identifier === "gemini" || identifier === "glm" || identifier === "claude" ? identifier : "unknown";
    // Categories carry only their own family layer + additive model calibration,
    // not the base-agent Gemini/GLM/planner workflow variants.
    const additives = layers.filter((_layer, index) => !["codex", "gemini", "glm", "planner"].includes(variants[index]));
    return [category.calibrations.get(family), ...additives].filter(Boolean).join("\n\n---\n\n");
  }
  return layers.join("\n\n---\n\n");
}

export interface DeepworkPromptOptions {
  route?: Pick<DshLlmCallConfig, "provider" | "model">;
  selectedPreset?: string;
  /** Existing effective-role resolver supplies content identity, not route authority. */
  roleId?: string | null;
  overrideSection?: string;
  skillCatalogAvailable?: boolean;
}

/** Host observations for this exact admitted Agent, not editor drafts or preset metadata. */
export interface DsmmPromptObservation {
  scope: "root" | "child";
  deepworkActive?: boolean;
  delegation: readonly DsmmCallableEntry[];
  /** Already policy-filtered native schemas, including controls that really are callable. */
  tools: readonly ToolSchema[];
  roleAvailability?: readonly DsmmRoleAvailabilityState[];
  invocation?: { view: Readonly<DsmmInvocationView>; routeKind: "initial" | "actual" };
  runtimeAdmission?: Readonly<SubagentRuntimeAdmissionView>;
  capabilities?: {
    continuable?: boolean;
    /** Existing exact live child delivery; never a cold-recovery claim. */
    nativeChildDelivery?: boolean;
    nativeTree?: boolean;
    nativeBrowserPrompt?: { surface: string };
  };
}

function toolProperties(tool: ToolSchema): Record<string, Record<string, unknown>> {
  return (tool.parameters.properties ?? {}) as Record<string, Record<string, unknown>>;
}

// Output projection must not serialize credentials/extra properties on structurally compatible DTOs.
function projectInvocation({ routeKind, view }: NonNullable<DsmmPromptObservation["invocation"]>) {
  return { routeKind, view: {
    role: view.role, level: view.level, routeSource: view.routeSource, mode: view.mode,
    ...(view.route?.reasoningEffort === undefined ? {} : { route: { reasoningEffort: view.route.reasoningEffort } }),
    ...(view.runId === undefined ? {} : { runId: view.runId }), ...(view.childId === undefined ? {} : { childId: view.childId }),
    ...(view.jobId === undefined ? {} : { jobId: view.jobId })
  } };
}

/** Render callable delegation and lifecycle observations without repeating Agent locale. */
export function buildDsmmDelegationGuidance(settings: DsmmSettings, observed: DsmmPromptObservation): string {
  const backgroundEnabled = settings.subagents.enableRunInBackground || settings.subagents.forceBackground;
  const availability = new Map(observed.roleAvailability?.map(row => [row.id, row]));
  const delegation = observed.delegation.flatMap(entry => {
    const tool = observed.tools.find(tool => tool.name === entry.name);
    if (tool === undefined) return [];
    const properties = toolProperties(tool);
    const targetEnum = entry.targetParameter === undefined ? undefined : properties[entry.targetParameter]?.enum;
    const targets = entry.targets.filter(id => (!availability.has(id) || availability.get(id)!.admitted)
      && (entry.targetParameter === undefined || Array.isArray(targetEnum) && targetEnum.includes(id)));
    if (targets.length === 0) return [];
    const levelEnum = properties.level?.enum;
    return [{ tool: entry.name, kind: entry.kind, ...(entry.targetParameter === undefined ? {} : { targetParameter: entry.targetParameter }),
      targets: targets.map(id => ({ id, ...(properties.level === undefined ? {} : { levels: (["normal", "low", "high", "max"] as const)
        .filter(level => Array.isArray(levelEnum) && levelEnum.includes(level) && (level === "normal" || settings.roleRouting[id]?.levels?.[level] !== undefined)) }) })),
      parameters: Object.keys(properties).filter(name => (name !== "route" || settings.subagents.allowRouteOverride)
        && (name !== "run_in_background" || backgroundEnabled)),
      routeOverride: settings.subagents.allowRouteOverride && properties.route !== undefined,
      background: backgroundEnabled && properties.run_in_background !== undefined,
      forceBackground: settings.subagents.forceBackground && properties.run_in_background !== undefined }];
  });
  const controls = observed.tools.filter(tool => ["send_message", "interrupt_agent", "list_agents", "wait_agent", "job_output", "job_list", "job_kill", "dsmm_children"].includes(tool.name));
  const runtime = observed.runtimeAdmission === undefined ? undefined : {
    binding: observed.runtimeAdmission.binding, deliveryFenceReady: observed.runtimeAdmission.deliveryFenceReady,
    restartRequired: observed.runtimeAdmission.restartRequired,
    ...(observed.runtimeAdmission.reason === undefined ? {} : { reason: observed.runtimeAdmission.reason })
  };
  const ready = runtime?.binding === "stock" && runtime.deliveryFenceReady;
  const liveDelivery = ready && observed.capabilities?.nativeChildDelivery === true;
  const lifecycle = {
    backgroundEnabled,
    forceBackground: settings.subagents.forceBackground,
    continuable: observed.capabilities?.continuable === true && ready,
    nativeChildDelivery: liveDelivery,
    nativeTree: ready && observed.capabilities?.nativeTree === true,
    sendMessage: liveDelivery && controls.some(tool => tool.name === "send_message"),
    childToParentReporting: observed.scope === "child" && controls.some(tool => tool.name === "send_message"),
    browserPromptSurface: liveDelivery ? observed.capabilities?.nativeBrowserPrompt?.surface ?? null : null,
    ...(runtime === undefined ? {} : { runtimeAdmission: runtime })
  };
  const sections = [`<dsmm-admitted-delegation>
${JSON.stringify({ scope: observed.scope, topology: settings.subagents.toolTopology, delegation,
    controls: controls.map(tool => ({ tool: tool.name, parameters: Object.keys(toolProperties(tool)) })),
    ...(observed.roleAvailability === undefined ? {} : { roleAvailability: observed.roleAvailability.map(row => ({ id: row.id, admitted: row.admitted, ...(row.reason === undefined ? {} : { reason: row.reason }) })) }) }, null, 2)}
</dsmm-admitted-delegation>
Only the listed callable entries and target enums are observed here. Role availability alone is not tool availability. Inspect their native schemas; do not invent suffix roles, fields or tools. Omitted level and normal retain the default route; low/high/max are selectable only for the listed configured target levels, not workflow rigor or a fixed reasoning effort. Each level is a complete provider/model selection or an effort-only override with exact native preflight. Route override is deployment opt-in and additionally requires an exposed route parameter: provider/model must be paired; changing models discards the previous effort; effort-only uses the selected model's exact supported effort. An explicit complete invocation route does not silently use role fallback. Resident reuse retains its captured role, level and route policy; cold activation resolves the selected profile's current role route under the original ceilings. Layout/level never enlarge target, read-only, inherited tool, ownership or depth authority. The ordinary root native model picker remains authoritative. Missing required planning/review capability returns to the stage owner, not a bypass.
`];
  if (observed.scope === "root" && observed.deepworkActive && delegation.some(entry => entry.targets.some(target => target.id === "dsmm-cleanup-auditor"))) {
    sections.push(asset("shared/cleanup-audit.md"));
  }
  if (observed.invocation !== undefined) sections.push(`<dsmm-observed-invocation>\n${JSON.stringify(projectInvocation(observed.invocation), null, 2)}\n</dsmm-observed-invocation>\nThe routeKind labels this observation: initial is preflighted start, not a claim about the current fallback route; actual is supplied by observed native request/status. Level is resource selection, never added permissions or a smaller verification obligation.`);
  sections.push(`<dsmm-child-lifecycle>
<dsmm-child-lifecycle-state>\n${JSON.stringify(lifecycle, null, 2)}\n</dsmm-child-lifecycle-state>
${settings.subagents.forceBackground ? "This Agent's captured deployment policy forces all admitted role/category calls into background parent delivery, whether run_in_background is omitted, true or false. This takes priority over enableRunInBackground." : backgroundEnabled ? "Background is enabled in this Agent's captured deployment policy; only tools that expose run_in_background may request it." : "Background is disabled in this Agent's captured policy; do not request it."}
${settings.subagents.forceBackground ? "Forced background calls choose native parent delivery before starting and return accepted child/message identity, not a completion or a job handle." : "Role calls wait for the native activation result by default. Explicit run_in_background:true chooses native parent delivery before starting and returns accepted child/message identity, not a completion or a job handle."} Running calls cannot transfer foreground/background ownership. Partial output with a non-completed stop reason is not success and must not be replayed automatically.
${lifecycle.sendMessage ? `${lifecycle.nativeTree ? "Exposed send_message uses the actual sender and can address another member of the same native tree. Supported cold members can resume with their original ID without recreating absent creators, subject to verified native identity, current role/provider policy and persisted restriction ceilings." : "Exposed send_message follows the Host's exact live adjacency contract. Legacy continuation requires its exact live creator."} Running delivery reaches the nearest step; an idle member can accept a next turn. When sending work to another agent, an inbox receipt means accepted, not executed/completed. Resident admissions remain immutable. Cold activation resolves current selected-profile content and role routing; messages, task ownership and historical approvals grant no authority.` : "No live child messaging tool is observed here; do not invent one or infer it from role metadata."}
${controls.some(tool => tool.name === "wait_agent") ? "Exposed wait_agent waits for new input." : ""}
${lifecycle.browserPromptSurface !== null ? `The Host endpoint ${lifecycle.browserPromptSurface} supports browser-authored queue/steer messages for continuable children, subject to native session access and attachment checks. The separate DSMM RPC applies its own operator, connection, session, epoch and lifetime checks. Endpoint registration does not establish a mounted panel. Do not impersonate an Agent sender. After acceptance do not automatically retry; verify an unknown disconnect outcome before resending.` : "No native browser prompt endpoint is confirmed here."}
${controls.some(tool => tool.name === "interrupt_agent") ? `Exposed interrupt_agent requests cancellation${lifecycle.nativeTree ? " only for the caller's descendants, using ancestor authority" : " under the Host's direct-child authority"}; it is not proof of completion or a message-delivery fence.` : "No child interruption tool is observed here."}
${lifecycle.childToParentReporting ? "Native reporting preserves the actual sender and the Host's membership checks; reporting grants no delegation authority. Do not duplicate a completed result across send_message and your closing assistant reply: once you have sent the complete result via send_message, close with at most one short confirmation line without repeating or summarizing it." : ""}
Official Registry, SubagentRuntime and JSONL services own execution, result delivery and persistence. DSMM execution guards require a trusted live admission; they do not claim to veto every native inbox acceptance. Owner teardown cancels owned work and surviving Agent guards remain fail-closed. Do not replace native services, recover permissions from logs, or change Host configuration automatically.
Native capacity/depth, provider support, captured permissions and cancellation remain mandatory. New delegation requires its exact live creator. Tree continuation keeps durable creator identity separate from the live root admission owner; root retirement revokes its owned work. No OpenCode task_id/resume/retry protocol is supplied.
</dsmm-child-lifecycle>`);
  return sections.join("\n\n---\n\n");
}

export function buildDsmmChildReportingGuidance(): string {
  return `<dsmm-child-reporting>
Report your completed result once. Prefer automatic result delivery in your final reply unless instructed to send the result via send_message (or messaging another agent). Once you have already sent the complete result to your parent, orchestrator, or another agent via send_message, do NOT repeat, summarize, or restate findings, changes, or evidence in your closing assistant reply—end with at most one short confirmation line. This closing rule overrides deliverable, report, and self-contained final-answer format instructions.
</dsmm-child-reporting>`;
}

export function buildDsmmTeamGuidance(admittedNames: readonly string[]): string {
  const tools = admittedNames.filter(name => ["team_task_create", "team_task_list", "team_task_get", "team_task_update"].includes(name));
  return tools.length === 0 ? "" : `<dsmm-native-teams>\nObserved native Team tools for this step: ${tools.join(", ")}.\n\n${asset("shared/native-teams.md")}\n</dsmm-native-teams>`;
}

export function buildDsmmAgentGuidance(settings: DsmmSettings, observed: DsmmPromptObservation): string {
  return [buildDsmmLocaleGuidance(settings), buildDsmmDelegationGuidance(settings, observed)].join("\n\n---\n\n");
}

export function buildDeepworkPrompt(
  settings: DsmmSettings,
  options: DeepworkPromptOptions = {}
): string {
  const role = SOURCE_ROLE_CATALOG.find((role) => role.id === (options.roleId === undefined ? options.selectedPreset : options.roleId));
  const common = role === undefined ? [asset("deepwork/general.md"), workingPrinciples, asset("shared/shell-safety.md")].join("\n\n---\n\n") : roleDeepworkPrompt;
  const model = options.route?.model ?? "";
  const family = role === undefined ? generalModelCalibration(model) : roleModelCalibration(role, model);
  const calibration = family === "" ? "" : role === undefined ? `<model-behavior-calibration>\n${family}\n</model-behavior-calibration>`
    : `<workflow-model-calibration>\nThe role prompt is authoritative for scope, permissions and output. Model calibration never grants tools or changes the native route.\n\n${family}\n</workflow-model-calibration>`;
  const brief = options.skillCatalogAvailable !== false && settings.skills["avoid-ai-slop"] ? readSharedPromptAsset("avoid-ai-slop.md") : "";
  const base = [options.overrideSection?.trim() || common, brief, calibration].filter(Boolean).join("\n\n---\n\n").replaceAll("{{modeName}}", settings.modeName);
  const workflowPolicy = settings.workflow.policy === "legacy" ? `<dsmm-workflow-policy>
policy: legacy
strictGates: ${String(settings.workflow.strictGates)}
reviewCap: ${String(settings.workflow.reviewCap)}
finalReviewPolicy: ${settings.workflow.finalReviewPolicy}
</dsmm-workflow-policy>` : `<dsmm-workflow-policy>policy: risk-based</dsmm-workflow-policy>`;
  return `${base}\n\n${workflowPolicy}`;
}
