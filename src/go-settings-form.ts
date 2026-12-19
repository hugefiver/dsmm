import type { SettingsNamespaceView, SettingsPathOpView } from "@deepseek-ai/dsh-settings/types";
import Schema from "@deepseek-ai/schemastery";
import { describeNativeSettings } from "./native-settings-form.js";
import type { DeploymentSchemaNode } from "./profile-types.js";
import { copyJson, DEFAULT_DSMM_SETTINGS, deploymentEditorSchema, mergeConfigLayers, resolveConfig, type DsmmPluginConfig } from "./settings.js";

type Layer = "global" | "profile";
type Fields = Record<string, SettingsNamespaceView["value"]>;

// Open dictionaries, command lines, prompts and paths never enter the remote graph.
function visibleField(node: DeploymentSchemaNode, key: string, initial: unknown): Schema | undefined {
  let field: Schema;
  if (node.type === "object") {
    const dict: Record<string, Schema> = {};
    for (const [name, child] of Object.entries(node.fields!)) {
      const schema = visibleField(child, name, Reflect.get(initial as object, name));
      if (schema) dict[name] = schema;
    }
    field = Schema.object(dict);
  } else if (node.type === "boolean") field = Schema.boolean();
  else if (node.type === "number") {
    field = Schema.number();
    if (node.min !== undefined) field.meta.min = node.min;
    if (node.max !== undefined) field.meta.max = node.max;
    if (node.step !== undefined) field.meta.step = node.step;
  } else if (node.type === "union" && node.alternatives!.every(option => typeof option.value === "string")) {
    field = Schema.union(node.alternatives!.map(option => Schema.const(option.value)));
  } else if (node.type === "string" && (key === "modeName" || key === "serverName")) field = Schema.string();
  else if (node.type === "array" && key === "retryOnStatusCodes") field = Schema.array(Number);
  else if (node.type === "array" && key === "retryOnCodes") field = Schema.array(String);
  else return;
  if (node.type !== "object" && initial !== undefined) field.meta.default = initial;
  return field;
}

const globalForm = visibleField(deploymentEditorSchema(), "", DEFAULT_DSMM_SETTINGS)!;
describeNativeSettings(globalForm);
const { modules, ...profileFields } = globalForm.dict!;
const profileForm = Schema.object(profileFields);
globalForm.meta = { collapse: true, description: { en: "Global settings", zh: "全局设置" } };
profileForm.meta = { collapse: true, description: { en: "Current Profile", zh: "当前 Profile" } };
const forms = { global: globalForm, profile: profileForm };
// The Go choice sheet reads the option's label. Inheritance is an unset, never a stored locale.
for (const [layer, form] of Object.entries(forms)) {
  const inherited = Schema.const("inherit");
  inherited.meta.description = layer === "global" ? { en: "Follow Host", zh: "跟随宿主" } : { en: "Inherit", zh: "继承上层" };
  const locale = form.dict!.locale;
  const choice = Schema.union([inherited, ...locale.list!]).default("inherit");
  choice.meta.description = locale.meta.description;
  form.dict!.locale = choice;
}
const schema: SettingsNamespaceView["schema"] = JSON.parse(JSON.stringify(Schema.object(forms)));

function project(form: Schema, source: object, presence: object = source): Fields {
  const result: Fields = {};
  for (const [key, field] of Object.entries(form.dict!)) {
    if (!Object.hasOwn(presence, key)) continue;
    const value = Reflect.get(source, key);
    if (field.type === "object") {
      const child = project(field, value, Reflect.get(presence, key));
      if (Object.keys(child).length) result[key] = child;
    } else result[key] = copyJson(value);
  }
  return result;
}

export function goSettingsForm(row: SettingsNamespaceView, global: DsmmPluginConfig, revision: number, hostDepth?: number): SettingsNamespaceView {
  const lower = project(globalForm, global);
  const inherited = project(profileForm, (row.base ?? {}) as object);
  const upper = project(profileForm, row.value as object);
  const globalValue = resolveConfig(lower);
  const profileBase = resolveConfig(mergeConfigLayers(lower, inherited));
  const profileValue = resolveConfig(mergeConfigLayers(lower, upper));
  const base = { global: project(globalForm, DEFAULT_DSMM_SETTINGS), profile: project(profileForm, profileBase) };
  const value = { global: project(globalForm, globalValue), profile: project(profileForm, profileValue) };
  // Go compares each present override to the effective value, including normalized arrays and numbers.
  const user = { global: project(globalForm, globalValue, lower), profile: project(profileForm, profileValue, (row.user ?? {}) as object) };
  for (const layer of ["global", "profile"] as const) {
    if (hostDepth !== undefined) {
      (base[layer].subagents as Fields).maxDepth ??= hostDepth;
      (value[layer].subagents as Fields).maxDepth ??= hostDepth;
    }
    // Legacy controls can determine the policy without an explicit policy override.
    if (!(user[layer].workflow as Fields | undefined)?.policy) {
      (base[layer].workflow as Fields).policy = (value[layer].workflow as Fields).policy;
    }
  }
  return { ns: row.ns, applies: row.applies, revision, autoGenerate: true, secrets: [], schema, base, user, value };
}

export function checkGoEdits(ops: SettingsPathOpView[]): { layer: Layer; edits: SettingsPathOpView[] } {
  const invalid = (): never => { throw new TypeError("Invalid DSMM settings edit"); };
  if (!Array.isArray(ops) || !ops.length || ops.length > 128) return invalid();
  const layer = ops[0]?.path?.[0];
  if (layer !== "global" && layer !== "profile") return invalid();
  const edits = copyJson(ops).map((edit): SettingsPathOpView => {
    if (!Array.isArray(edit.path) || edit.path[0] !== layer || (edit.op !== "set" && edit.op !== "unset")
      || Object.keys(edit).some(key => key !== "path" && key !== "op" && !(edit.op === "set" && key === "value"))) return invalid();
    const path = edit.path.slice(1);
    let field: Schema = forms[layer];
    for (const key of path) {
      if (typeof key !== "string" || !field.dict || !Object.hasOwn(field.dict, key)) return invalid();
      field = field.dict[key];
    }
    if (field.type === "object") return invalid();
    if (edit.op === "unset" || path[0] === "locale" && edit.value === "inherit") return { op: "unset", path };
    if (edit.value == null) return invalid();
    field(edit.value);
    return { op: edit.op, path, value: edit.value };
  });
  return { layer, edits };
}
