import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const { FRONTEND_PINS, frontendRecipe } = await import(new URL("../scripts/frontend-recipe.mjs", import.meta.url).href);
const { checkFrontendAssets, gitBlob, materializeFrontend } = await import(new URL("../scripts/materialize-frontend.mjs", import.meta.url).href);

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "dsmm-frontend-test-"));
  writeFileSync(join(directory, ".run-owner"), "frontend-materialization.test.ts\n");
  mkdirSync(join(directory, "skills"));
  mkdirSync(join(directory, "scripts"));
  cpSync(join(root, "skills/frontend"), join(directory, "skills/frontend"), { recursive: true });
  cpSync(join(root, "scripts/frontend-materialized.json"), join(directory, "scripts/frontend-materialized.json"));
  return directory;
}
function cleanup(directory: string) {
  assert.equal(dirname(directory), tmpdir());
  assert.equal(readFileSync(join(directory, ".run-owner"), "utf8"), "frontend-materialization.test.ts\n");
  rmSync(directory, { recursive: true });
}

test("frontend mapping covers referenced resources cleanly", () => {
  const rows: Array<{ source: string; target: string; upstream: string }> = frontendRecipe();
  assert.equal(new Set(rows.map((row) => row.target)).size, rows.length);
  assert.equal(checkFrontendAssets().outcome, "ready");
});

test("offline check detects missing resources without writes and explicit sync restores missing or stale blobs", async () => {
  const directory = fixture();
  try {
    const noNetwork = () => { throw new Error("network must not be requested"); };
    assert.deepEqual(await materializeFrontend({ root: directory, fetchBytes: noNetwork }), { outcome: "ready", requests: 0, differences: [], files: frontendRecipe(directory).length });
    const target = "references/design/taste-copywriting.md", path = join(directory, "skills/frontend", target);
    const inventoryPath = join(directory, "scripts/frontend-materialized.json");
    const inventory = JSON.parse(readFileSync(inventoryPath, "utf8"));
    const upstreamCopy = Buffer.from("---\nname: writing\nlicense: MIT\nhooks:\n  Stop: []\n---\n\n# Copy\n\nKeep the facts.\n");
    const copy = inventory.files.find((row: { target: string }) => row.target === target);
    copy.blob = gitBlob(upstreamCopy);
    writeFileSync(inventoryPath, JSON.stringify(inventory));
    rmSync(path);
    const failed = checkFrontendAssets(directory);
    assert.ok(failed.errors.some((error: string) => error.startsWith(`missing frontend resource: ${target} <-`)));
    assert.equal(existsSync(path), false);
    let requests = 0;
    const fixed = await materializeFrontend({ root: directory, async fetchBytes(url: string) {
      requests++;
      assert.equal(url, `https://raw.githubusercontent.com/Leonxlnx/taste-skill/${FRONTEND_PINS["taste-skill"].commit}/skills/taste-copywriting/SKILL.md`);
      return upstreamCopy;
    } });
    assert.equal(requests, 1); assert.deepEqual(fixed.differences, [target]);
    assert.equal(readFileSync(path, "utf8"), "# Copy\n\nKeep the facts.\n");
    assert.equal(checkFrontendAssets(directory).outcome, "ready");
    // Stale existing file with mismatched blob refreshes when inventory is rebuilt on --sync.
    const tastePath = join(directory, "skills/frontend/references/design/taste-skill.md");
    // In this mock tree all other sources already contain just the reference body.
    for (const row of inventory.files) if (row.referenceBlob) row.blob = gitBlob(readFileSync(join(directory, "skills/frontend", row.target)));
    writeFileSync(tastePath, "stale taste-skill content\n");
    rmSync(inventoryPath);
    let refreshRequests = 0;
    const refreshed = await materializeFrontend({ root: directory, async fetchBytes(url: string) {
      refreshRequests++;
      const upstream = (Object.entries(FRONTEND_PINS) as Array<[string, { repository: string; commit: string }]>).find(([, pin]) => url.includes(`${pin.repository}/`) && url.includes(pin.commit))?.[0];
      assert.ok(upstream, url);
      if (url.startsWith("https://api.github.com/")) return Buffer.from(JSON.stringify({ truncated: false, tree: inventory.files.filter((row: { upstream: string }) => row.upstream === upstream).map((row: { source: string; blob: string }) => ({ path: row.source, sha: row.blob, type: "blob" })) }));
      assert.equal(url, `https://raw.githubusercontent.com/Leonxlnx/taste-skill/${FRONTEND_PINS["taste-skill"].commit}/skills/taste-skill/SKILL.md`);
      return readFileSync(join(root, "skills/frontend/references/design/taste-skill.md"));
    } });
    assert.equal(refreshRequests, Object.keys(FRONTEND_PINS).length + 1);
    assert.deepEqual(refreshed.differences, ["references/design/taste-skill.md"]);
    assert.deepEqual(readFileSync(tastePath), readFileSync(join(root, "skills/frontend/references/design/taste-skill.md")));
    rmSync(join(directory, "skills/frontend/references/design/stripe.md"));
    assert.ok(checkFrontendAssets(directory).errors.some((error: string) => error.startsWith("missing frontend resource: references/design/stripe.md <- nexu-io/open-design@")));
    assert.equal(existsSync(join(directory, "skills/frontend/references/design/stripe.md")), false);
  } finally { cleanup(directory); }
});

test("a missing fixed-tree path fails precisely before writes; materializer refuses foreign destinations", async () => {
  const directory = fixture();
  try {
    const inventory = JSON.parse(readFileSync(join(directory, "scripts/frontend-materialized.json"), "utf8"));
    rmSync(join(directory, "scripts/frontend-materialized.json"));
    const aside = readFileSync(join(directory, "skills/frontend/references/design/aside.md"));
    await assert.rejects(materializeFrontend({ root: directory, async fetchBytes(url: string) {
      const upstream = (Object.entries(FRONTEND_PINS) as Array<[string, { repository: string; commit: string }]>).find(([, pin]) => url === `https://api.github.com/repos/${pin.repository}/git/trees/${pin.commit}?recursive=1`)?.[0];
      assert.ok(upstream, url);
      return Buffer.from(JSON.stringify({ truncated: false, tree: inventory.files.filter((row: { upstream: string; source: string }) => row.upstream === upstream && row.source !== "design-systems/stripe/DESIGN.md").map((row: { source: string; blob: string }) => ({ path: row.source, sha: row.blob, type: "blob" })) }));
    } }), new RegExp(`fixed path missing: nexu-io/open-design@${FRONTEND_PINS["open-design"].commit}/design-systems/stripe/DESIGN\\.md -> references/design/stripe\\.md`, "u"));
    assert.deepEqual(readFileSync(join(directory, "skills/frontend/references/design/aside.md")), aside);
    assert.equal(existsSync(join(directory, "scripts/frontend-materialized.json")), false);
    await assert.rejects(materializeFrontend({ root: join(directory, "not-owned") }), /marked test-owned root/u);
  } finally { cleanup(directory); }
});

test("materialization rejects dangling resource, inventory and parent links before an outside-owned-subtree write", async (t) => {
  for (const kind of ["resource", "inventory", "parent"] as const) await t.test(kind, async () => {
    const directory = fixture();
    try {
      const inventory = JSON.parse(readFileSync(join(directory, "scripts/frontend-materialized.json"), "utf8"));
      const link = kind === "resource"
        ? join(directory, "skills/frontend/references/design/taste-copywriting.md")
        : kind === "inventory"
          ? join(directory, "scripts/frontend-materialized.json")
          : join(directory, "skills/frontend/references/design");
      const sentinel = join(directory, `absent-${kind}`);
      const savedIndex = kind === "parent" ? readFileSync(join(directory, "skills/frontend/references/design/_INDEX.md"), "utf8") : undefined;
      rmSync(link, { recursive: kind === "parent" });
      if (kind === "parent") {
        mkdirSync(sentinel);
        writeFileSync(join(sentinel, "_INDEX.md"), savedIndex!);
      } else writeFileSync(sentinel, "controlled live target\n");
      symlinkSync(sentinel, link, kind === "parent" ? "junction" : "file");
      assert.throws(() => checkFrontendAssets(directory), /linked or not a regular owned file/u, "the existing live-link guard must remain effective");
      rmSync(sentinel, { recursive: kind === "parent" });
      let requests = 0;
      await assert.rejects(materializeFrontend({ root: directory, async fetchBytes(url: string) {
        requests++;
        const upstream = (Object.entries(FRONTEND_PINS) as Array<[string, { repository: string; commit: string }]>).find(([, pin]) => url.includes(`${pin.repository}/`) && url.includes(pin.commit))?.[0];
        assert.ok(upstream, url);
        if (url.startsWith("https://api.github.com/")) return Buffer.from(JSON.stringify({ truncated: false, tree: inventory.files.filter((row: { upstream: string }) => row.upstream === upstream).map((row: { source: string; blob: string }) => ({ path: row.source, sha: row.blob, type: "blob" })) }));
        const row = inventory.files.find((file: { upstream: string; source: string }) => file.upstream === upstream && url.endsWith(`/${file.source}`));
        assert.ok(row, url);
        return readFileSync(join(root, "skills/frontend", row.target));
      } }), kind === "parent" ? /ENOENT|linked or not a regular owned file/u : /linked or not a regular owned file/u);
      assert.equal(existsSync(sentinel), false, `${kind}: dangling link must not create the run-owned external sentinel`);
      assert.equal(requests, 0, `${kind}: reject before fetching any source`);
    } finally { cleanup(directory); }
  });
});

test("actual tarball ships every frontend resource and native skill resourceBase resolves in a standalone checkout", async () => {
  const directory = fixture();
  try {
    const command = process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "npm";
    const args = process.platform === "win32" ? ["/d", "/s", "/c", "npm.cmd pack --ignore-scripts --json --pack-destination %DSMM_FRONTEND_PACK_DIR%"] : ["pack", "--ignore-scripts", "--json", "--pack-destination", directory];
    const packed = spawnSync(command, args, { cwd: root, encoding: "utf8", timeout: 120000, env: { ...process.env, DSMM_FRONTEND_PACK_DIR: `"${directory}"` } });
    assert.equal(packed.status, 0, packed.stderr);
    const receipt = JSON.parse(packed.stdout)[0];
    const paths = new Set<string>(receipt.files.map((file: { path: string }) => file.path));
    for (const row of frontendRecipe() as Array<{ target: string }>) assert.ok(paths.has(`skills/frontend/${row.target}`), row.target);
    assert.ok(paths.has("skills/frontend/references/design/dribbble.md"));
    assert.ok(paths.has("skills/frontend/references/perfection/state-and-flow.md"));
    assert.ok(paths.has("THIRD_PARTY_NOTICES.md"));
    const skillMetaPaths = [...paths].filter((file) => file.startsWith("skills/") && /(?:^|\/)(?:LICENSE[^/]*|NOTICE[^/]*|ATTRIBUTION[^/]*|SOURCE|pyrightconfig\.json|\.[^/]+|openai\.yaml)$/u.test(file));
    assert.deepEqual(skillMetaPaths, [], "tarball skills/ must exclude license, ignore, inventory, and upstream metadata files");
    const extract = spawnSync("tar", ["-xzf", join(directory, receipt.filename), "-C", directory], { encoding: "utf8", timeout: 30000 });
    assert.equal(extract.status, 0, extract.stderr);
    const staged = join(directory, "package");
    // Supply existing declared SDK peers, never install a package or create a
    // source-checkout dependency in the distribution itself.
    const pinnedEntry = process.env.DSMM_TEST_DSH_ENTRY;
    const peers = createRequire(pinnedEntry === undefined ? import.meta.url : realpathSync.native(pinnedEntry));
    mkdirSync(join(staged, "node_modules/@deepseek-ai"), { recursive: true });
    for (const name of ["cordis", "dsh-agent-preset-registry"]) {
      const installed = dirname(peers.resolve(`@deepseek-ai/${name}/package.json`));
      symlinkSync(installed, join(staged, "node_modules/@deepseek-ai", name), "junction");
    }
    const module = await import(pathToFileURL(join(staged, "lib/skills.js")).href);
    for (const name of ["frontend", "brainstorming", "report-fidelity"]) {
      const loaded = await module.readBundledSkill(name, new AbortController().signal);
      assert.equal(loaded.name, name);
      assert.ok(loaded.content.trim().length > 0);
      assert.deepEqual(loaded.resourceBase, { kind: "directory", path: join(staged, "skills", name) });
    }
    for (const row of frontendRecipe() as Array<{ target: string }>) {
      const reference = readFileSync(join(staged, "skills/frontend", row.target), "utf8");
      assert.doesNotMatch(reference, /^(?:## (?:Attribution|Provenance|Version History)\b|hooks:|[- ]*Upstream license:)|THIRD_PARTY_NOTICES\.md/imu, row.target);
    }
    assert.ok(existsSync(join(staged, "skills/frontend/references/design/dribbble.md")));
    assert.ok(existsSync(join(staged, "skills/frontend/references/perfection/state-and-flow.md")));
    assert.equal(readdirSync(directory).filter((file) => file.endsWith(".tgz")).length, 1);
  } finally { cleanup(directory); }
});
