import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { DSMM_TUI_COMPONENT_ID, DSMM_TUI_CONTRIBUTIONS } from "../lib/tui-actions.js";
import { createDsmmTuiSettingsSection } from "../lib/tui-adapter.js";
import type { TuiSettingsSection, TuiSettingsSectionsLike } from "../lib/tui-types.js";
import { useIsolatedDshEnvironment } from "./dsh-test-environment.ts";

useIsolatedDshEnvironment();
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tuiPackageRoot = process.env.DSMM_TEST_TUI_PACKAGE_ROOT;

test("the packaged TUI exposes the projected DSMM command contract and serves its settings", {
  skip: tuiPackageRoot === undefined ? "Set DSMM_TEST_TUI_PACKAGE_ROOT to exercise the installed TUI" : false
}, async t => {
  assert.ok(tuiPackageRoot);
  const packageUrl = pathToFileURL(join(tuiPackageRoot, "package.json"));
  const requireTui = createRequire(packageUrl);
  const pkg = JSON.parse(readFileSync(packageUrl, "utf8"));
  const load = (name: string) => import(pathToFileURL(requireTui.resolve(name)).href);
  const entry = (name: string) => import(new URL(pkg.exports[`./${name}`].import, packageUrl).href);
  const { parseManifest, projectManifest, ManifestDefinitionCatalog } = await load("@dsh-std/manifest");
  const command = await load("@dsh-std/command");
  const component = projectManifest(parseManifest(readFileSync(join(root, "dsh-plugin.json"), "utf8")));
  const catalog = new ManifestDefinitionCatalog();
  catalog.registerExtension(command.extensionDefinition);
  const report = catalog.validate(component);
  assert.equal(report.compatible, true, JSON.stringify(report.issues));
  const [facet] = component.spec.facets;
  assert.equal(facet.extensions.length, 1);
  assert.equal(facet.extensions[0].metadata.labels["dsh.std/contribution-id"], DSMM_TUI_CONTRIBUTIONS.manage);
  assert.deepEqual(facet.permissions.map((row: { action: string; spec: { scope: string } }) => [row.action, row.spec.scope]),
    [["commands.invoke", DSMM_TUI_CONTRIBUTIONS.manage]]);

  const { Context } = await load("@deepseek-ai/cordis");
  const { CommandRuntime } = await load("@deepseek-ai/dsh-commands");
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(CommandRuntime).await();
  await ctx.plugin((await entry("settings-sections")).default).await();
  await ctx.plugin(await entry("plugin-host")).await();
  const descriptor = ctx.tuiPluginHost.hostDescriptor();
  t.diagnostic(`TUI ${descriptor.hostVersion}, DSH Commands ${requireTui("@deepseek-ai/dsh-commands/package.json").version}`);
  const contract = descriptor.contracts.find((row: { apiVersion: string; kind: string }) =>
    row.apiVersion === facet.extensions[0].apiVersion && row.kind === facet.extensions[0].kind);
  assert.ok(contract?.permissions.includes("commands.invoke"));
  const section = createDsmmTuiSettingsSection("dsmm");
  let verified = false;
  await ctx.inject(["tuiSettingsSections"], (scope: {
    tuiSettingsSections: TuiSettingsSectionsLike & { section(ns: string): TuiSettingsSection | undefined };
  }) => {
    const registry = scope.tuiSettingsSections;
    const dispose = registry.register(section);
    const policy = registry.section(section.ns)?.fields[0];
    assert.ok(policy?.parse);
    assert.deepEqual(policy.parse("configured"), { kind: "set", value: "configured" });
    assert.deepEqual(policy.parse("inherit"), { kind: "clear" });
    dispose();
    assert.equal(registry.section(section.ns), undefined);
    verified = true;
  }).await();
  assert.ok(verified, "TUI settings section registration did not complete");
});

test("package ships a host-only TUI declaration bound to actual commands", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(root, "dsh-plugin.json"), "utf8"));
  assert.equal(manifest.id, DSMM_TUI_COMPONENT_ID);
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(Object.keys(manifest.facets), ["host"]);
  assert.equal(manifest.facets.host.apiVersion, "v1alpha1");
  assert.equal(existsSync(join(root, manifest.facets.host.entry)), true);
  assert.deepEqual(manifest.requires.contracts, [{ apiVersion: "commands.dsh/v1alpha1", kind: "Command" }]);
  assert.deepEqual(manifest.contributes.commands.map((entry: { id: string }) => entry.id).sort(), Object.values(DSMM_TUI_CONTRIBUTIONS).sort());
  assert.deepEqual(manifest.permissions.map((entry: { name: string; scope: string }) => [entry.name, entry.scope]).sort(),
    Object.values(DSMM_TUI_CONTRIBUTIONS).map(scope => ["commands.invoke", scope]).sort());
});
