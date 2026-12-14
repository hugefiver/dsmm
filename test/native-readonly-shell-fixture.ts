import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getTraceable } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import type { ToolExecutionResult } from "@deepseek-ai/dsh-tools";
import type { DshAgent, DshContext } from "../lib/dsh-types.js";
import type { DsmmProfileRuntime } from "../lib/profile-runtime.js";
import type { DsmmPluginConfig } from "../src/settings.ts";
import * as ManagedBash from "../lib/permission-bash.js";
import * as ManagedPwsh from "../lib/permission-pwsh.js";
import { PermissionRefusal } from "../lib/permission-control.js";
import { DsmmRolePolicy } from "../lib/role-policy.js";
import { DeepworkModeController } from "../lib/state.js";
import { executeFixtureTool, nativeFixturePlugin, nativeRoutingFixture, runFixtureTurn } from "./native-routing-fixture.ts";
import { waitForPermissionHost } from "./permission-host-fixture.ts";

const sandbox = await nativeFixturePlugin("@deepseek-ai/dsh-sandbox-policy");
const approval = await nativeFixturePlugin("@deepseek-ai/dsh-user-approval");

async function shellFixture(managed: boolean, config: DsmmPluginConfig = {}, nativePresets = true, ownShells = false, enhancement = false) {
  const f = await nativeRoutingFixture({ defaultActive: true, guards: { scope: "off" },
    ...config }, {
    nativePresets, nativePermissionSettings: true, nativeFs: true, nativeJobs: true, fixtureShells: false, persistence: true,
    async beforeDsmm(ctx) {
      const noWeb = async (): Promise<never> => { throw new Error("No external web requests in readonly shell regression"); };
      ctx.provide("web", { search: noWeb, fetch: noWeb });
      await ctx.plugin(sandbox.SandboxPolicyService, { mode: enhancement ? "workspace-write" : "danger-full-access" }).await();
      await ctx.plugin(approval.ApprovalService, { policy: enhancement ? "ask" : "never" }).await();
      for (const name of ["subprocess-local", "sandbox-local", "shell-env"]) {
        const plugin = await nativeFixturePlugin(`@deepseek-ai/dsh-${name}`);
        await ctx.plugin(plugin.default ?? plugin, {}).await();
      }
      const bash = await ctx.get("subprocess")!.resolveExecutable("bash");
      if (process.platform === "win32" && /[\\/](?:system32|windowsapps)[\\/]bash\.exe$/iu.test(realpathSync(bash))) {
        throw new Error("The readonly shell regression requires native Bash, not a user WSL launcher");
      }
      const executor = await nativeFixturePlugin("@deepseek-ai/dsh-bash-sandbox");
      await ctx.plugin(executor.SandboxBashExecutor, { timeoutMs: 10000, maxTimeoutMs: 10000, maxOutputBytes: 4096, graceMs: 200 }).await();
    }
  });
  let starts = 0, approvals = 0;
  const shellSpecs: Array<{ kind: "bash" | "pwsh"; spec: Record<string, unknown> }> = [];
  let interactiveAnswers = 0;
  const subprocess = f.ctx.get("subprocess")!;
  const spawn = subprocess.spawn;
  let spawnCwd: string | undefined;
  // Observe the actual SDK process boundary without changing shell definitions or arguments.
  subprocess.spawn = function (...args: Parameters<typeof spawn>) { starts++; spawnCwd = (args[0] as { cwd?: string }).cwd; return Reflect.apply(spawn, this, args); };
  f.ctx.on("approval/request", (_request, next) => { approvals++; return next(); }, { global: true, prepend: true });
  if (enhancement) f.ctx.on("approval/request", async () => { interactiveAnswers++; return "rejected"; }, { global: true });
  try {
    let pwshScope: typeof f.ctx, pwshPlugin: typeof ManagedPwsh, pwshFiber: typeof f.ctx.fiber;
    const registerAlias = (scope: typeof f.ctx, kind: "bash" | "pwsh", agent?: Agent) => {
      const tools = scope.get("tools")!, definition = tools.get(kind, agent);
      assert.ok(definition);
      scope.effect(() => tools.register({ ...definition, name: `fixture_${kind}_alias` }));
    };
    const mountShells = async (agent?: Agent) => {
      const base = agent === undefined ? f.ctx : agent.ctx.isolate("tools");
      if (agent !== undefined) base.provide("tools", f.ctx.get("agentPresets")!.serviceFor(agent, "tools") ?? agent.ctx.get("tools")!);
      for (const kind of ["bash", "pwsh"] as const) {
        const scope = kind === "bash" ? base : base.isolate("shell");
        if (kind === "pwsh") {
          const executor = await nativeFixturePlugin("@deepseek-ai/dsh-pwsh-sandbox");
          await scope.plugin(executor.SandboxPwshExecutor,
            { cwd: f.profileDir, timeoutMs: 10000, maxTimeoutMs: 10000, maxOutputBytes: 4096, graceMs: 200 }).await();
        }
        if (enhancement) {
          const executor = scope.get("shell")!, original = executor.execute;
          const observed: typeof original = function (spec: object) { shellSpecs.push({ kind, spec: { ...spec } }); return Reflect.apply(original, executor, [spec]); };
          executor.execute = observed;
          scope.effect(() => () => { if (executor.execute === observed) executor.execute = original; });
        }
        const plugin = managed ? kind === "bash" ? ManagedBash : ManagedPwsh : await nativeFixturePlugin(`@deepseek-ai/dsh-tool-${kind}`);
        const fiber = scope.plugin(plugin, {});
        await fiber.await();
        if (managed) await waitForPermissionHost(f.ctx, controller => controller.coverage(agent).some(row => row.name === kind));
        registerAlias(fiber.ctx, kind, agent);
        if (kind === "pwsh") { pwshScope = scope; pwshPlugin = plugin; pwshFiber = fiber; }
      }
    };
    if (!ownShells) await mountShells();
    for (const id of nativePresets ? ["dsmm-orchestrator"] : []) {
      const preset = await f.ctx.get("agentPresets")!.resolve(id);
      assert.equal(preset.broken, undefined, JSON.stringify(preset));
    }
    const subject = join(f.profileDir, "readonly-sentinel.txt"), original = "unchanged readonly sentinel\n";
    writeFileSync(subject, original, { flag: "wx" });
    const requests = [
      { name: "write", args: { file_path: join(f.profileDir, "write-marker"), content: "write control\n" }, content: "write control\n" },
      { name: "edit", args: { file_path: subject, old_string: "unchanged", new_string: "changed" }, content: "changed readonly sentinel\n" },
      { name: "bash", args: { command: "pwd -P; printf 'bash control\\n' > 'bash-marker'", description: "Task-owned shell control", workdir: f.profileDir }, content: "bash control\n" },
      { name: "pwsh", args: { command: `[IO.File]::WriteAllText('${join(f.profileDir, "pwsh-marker")}', 'pwsh control')`, description: "Task-owned shell control", workdir: f.profileDir }, content: "pwsh control" },
      { name: "fixture_bash_alias", args: { command: "printf 'bash alias control\\n' > 'bash-alias-marker'", description: "Task-owned native shell alias control", workdir: f.profileDir }, content: "bash alias control\n" },
      { name: "fixture_pwsh_alias", args: { command: `[IO.File]::WriteAllText('${join(f.profileDir, "pwsh-alias-marker")}', 'pwsh alias control')`, description: "Task-owned native shell alias control", workdir: f.profileDir }, content: "pwsh alias control" }
    ];
    const paths = [join(f.profileDir, "write-marker"), subject, join(f.profileDir, "bash-marker"), join(f.profileDir, "pwsh-marker"),
      join(f.profileDir, "bash-alias-marker"), join(f.profileDir, "pwsh-alias-marker")];
    const toolsFor = (agent: Agent) => {
      const raw = f.ctx.get("agentPresets")?.serviceFor(agent, "tools");
      return raw === undefined ? agent.ctx.get("tools")! : getTraceable(agent.ctx, raw);
    };
    // RC1 masks inherited shells on readonly agents. Exercise the runtime guard with the exact Host definitions in the agent's own layer.
    const exposeShells = (agent: Agent, kinds = ["bash", "pwsh"]) => {
      const tools = toolsFor(agent);
      for (const name of kinds.flatMap(kind => [kind, `fixture_${kind}_alias`])) {
        const definition = f.tools.get(name);
        assert.ok(definition);
        const unregister = tools.register(definition);
        if (name.includes("pwsh")) pwshFiber.ctx.effect(() => unregister);
      }
    };
    const execute = (agent: Agent, name: string, args: unknown) => executeFixtureTool(toolsFor(agent), { agent, name, arguments: args,
      callId: ToolCallId(randomUUID()), signal: new AbortController().signal });
    const full = (agent: Agent) => {
      sandbox.setSandboxMode(agent.session, "danger-full-access"); approval.setApprovalPolicy(agent.session, "never");
      assert.equal(agent.ctx.get("sandboxPolicy")!.resolve({ session: agent.session }).mode, "danger-full-access");
      assert.equal(agent.ctx.get("approval")!.overrideOf(agent.session), "never");
      assert.equal(f.agents.get(agent.id) === agent, true, "the exact fixture Agent must remain live");
    };
    const noApprovals = (agent: Agent) => {
      assert.equal(approvals, 0);
      assert.equal(agent.session.snapshotEvents().some(event => event.type === "approval/asked" || event.type === "approval/decided"), false);
    };
    const noEffects = () => { assert.equal(readFileSync(subject, "utf8"), original); for (const path of paths.filter(path => path !== subject)) assert.equal(existsSync(path), false, path); };
    const read = async (agent: Agent) => {
      const result = await execute(agent, "read", { file_path: subject });
      assert.equal(result.isError, false, JSON.stringify(result));
      assert.ok(result.content.some(block => block.type === "text" && block.text.includes(original.trim())));
    };
    const control = async (agent: Agent, requireManaged = managed) => {
      full(agent); await read(agent);
      assert.equal((await execute(agent, "read", { file_path: paths[0] })).isError, true);
      if (requireManaged) {
        assert.deepEqual(f.ctx.get("dsmmPermissionController")!.coverage(agent).map(row => row.name).sort(), ["bash", "pwsh"]);
        if (!ownShells) for (const name of ["bash", "pwsh"]) assert.equal(toolsFor(agent).get(name, agent), f.tools.get(name, agent));
      }
      const before = starts;
      for (const [index, request] of requests.entries()) {
        const beforeRequest = starts;
        const result = await execute(agent, request.name, request.args);
        if (managed && request.name.endsWith("_alias")) {
          // Managed bodies require their exact registered name and call identity.
          assert.equal(result.isError, true, JSON.stringify({ request, result }));
          assert.equal(starts, beforeRequest);
          assert.equal(existsSync(paths[index]), false);
          continue;
        }
        assert.equal(result.isError, false, JSON.stringify({ request, result }));
        if (request.name === "bash" || request.name === "pwsh" || request.name.endsWith("_alias")) {
          const evidence = JSON.stringify({ name: request.name, args: request.args, spawnCwd, result });
          assert.equal((result as { value?: { exitCode?: number } }).value?.exitCode, 0, evidence);
          assert.equal(realpathSync(spawnCwd!), realpathSync(f.profileDir), evidence);
          assert.equal(existsSync(paths[index]), true, evidence);
        }
        assert.equal(readFileSync(paths[index], "utf8"), request.content);
        if (paths[index] === subject) writeFileSync(subject, original); else unlinkSync(paths[index]);
      }
      assert.equal(starts - before, managed ? 2 : 4); noApprovals(agent); noEffects();
    };
    const denied = async (agent: Agent, options: { missingPwsh?: boolean; admissionFailed?: boolean } = {}) => {
      full(agent);
      if (options.admissionFailed) assert.equal((await execute(agent, "read", { file_path: subject })).isError, true);
      else await read(agent);
      const before = starts;
      assert.equal((await execute(agent, "read", { file_path: paths[0] })).isError, true);
      for (const name of options.missingPwsh ? ["bash"] : ["bash", "pwsh"]) {
        assert.ok(toolsFor(agent).get(name, agent), name);
        if (!managed) continue;
        assert.ok(f.ctx.get("dsmmPermissionController")!.coverage(ownShells ? agent : undefined).some(row => row.name === name));
        if (!ownShells) assert.equal(toolsFor(agent).get(name, agent), f.tools.get(name), "the tested selected tool must be the managed registration");
      }
      const results = [];
      for (const request of requests) results.push({ tool: request.name, result: await execute(agent, request.name, request.args) });
      // Report both real effects and original ToolRuntime results on a boundary failure.
      assert.deepEqual(results.map(row => [row.tool, row.result.isError]), requests.map(row => [row.name, true]), JSON.stringify({ results, starts: starts - before, effects: paths.map(path => existsSync(path) ? readFileSync(path, "utf8") : null) }));
      assert.equal(starts, before, "readonly tools must not start a shell"); noEffects(); noApprovals(agent);
    };
    return { ...f, requests, execute, control, denied, full, read, noEffects, noApprovals, toolsFor, mountShells, exposeShells, starts: () => starts,
      shellSpecs, interactiveAnswers: () => interactiveAnswers,
      async unmountPwsh() { await pwshFiber.dispose(); },
      async mountPwsh() { pwshFiber = pwshScope.plugin(pwshPlugin, {}); await pwshFiber.await(); registerAlias(pwshFiber.ctx, "pwsh");
        if (managed) await waitForPermissionHost(f.ctx, controller => controller.coverage().some(row => row.name === "pwsh")); },
      dispose: async () => { subprocess.spawn = spawn; await f.dispose(); } };
  } catch (error) { subprocess.spawn = spawn; await f.dispose(); throw error; }
}

for (const managed of [false, true]) {
  test(`native linear ${managed ? "managed" : "raw"} bash/pwsh elevates once from workspace-write and retains native and readonly ceilings`, async t => {
    const f = await shellFixture(managed, { permissionControl: { nativeCommands: { enabled: true, entries: [] } } }, true, false, true);
    try {
      const root = await f.create({ agentPreset: "standard" });
      if (managed) assert.deepEqual(f.ctx.get("dsmmPermissionController")!.coverage(root).map(row => row.name).sort(), ["bash", "pwsh"]);
      const standing = () => root.ctx.get("sandboxPolicy")!.resolve({ session: root.session }).mode;
      assert.equal(standing(), "workspace-write");
      root.session.append("turn/start", { turn: 1 });
      for (const kind of ["bash", "pwsh"] as const) {
        const marker = join(f.profileDir, `linear-${kind}-marker`);
        const command = `echo before; node -e 'require("node:fs").writeFileSync("linear-${kind}-marker", "owned")'; echo after`;
        assert.equal(existsSync(marker), false);
        const before = f.starts(), specs = f.shellSpecs.length;
        const result = await f.execute(root, kind, { command, description: "One call linear elevation", workdir: f.profileDir });
        assert.equal(result.isError, false, JSON.stringify(result));
        assert.equal((result as { value?: { exitCode?: number } }).value?.exitCode, 0, JSON.stringify(result));
        assert.equal(f.starts(), before + 1); assert.equal(f.shellSpecs.length, specs + 1);
        assert.equal(f.shellSpecs.at(-1)!.kind, kind); assert.equal(f.shellSpecs.at(-1)!.spec.command, command);
        assert.equal((f.shellSpecs.at(-1)!.spec.sandboxPolicy as { mode: string }).mode, "danger-full-access");
        assert.equal(readFileSync(marker, "utf8"), "owned"); unlinkSync(marker);
        const text = result.content.filter(block => block.type === "text").map(block => block.text).join("\n");
        assert.ok(text.indexOf("before") >= 0 && text.indexOf("after") > text.indexOf("before"), text);
        assert.equal(standing(), "workspace-write"); assert.equal(f.interactiveAnswers(), 0);
        for (const script of ["echo before && echo piped | node -e 'process.stdin.pipe(process.stdout)'",
          "node -e 'process.exit(1)' || echo recovered", ...kind === "bash" ? ["echo be\\\nfore; echo after"] : ["echo before `\n after", "echo before `\r\n after"]]) {
          const count = f.starts(), observed = f.shellSpecs.length;
          const chained = await f.execute(root, kind, { command: script, description: "Real linear operators and continuation", workdir: f.profileDir });
          assert.equal(chained.isError, false, JSON.stringify(chained));
          assert.equal((chained as { value?: { exitCode?: number } }).value?.exitCode, 0, JSON.stringify(chained));
          assert.equal(f.starts(), count + 1); assert.equal(f.shellSpecs.length, observed + 1);
          assert.equal(f.shellSpecs.at(-1)!.spec.command, script);
          assert.equal((f.shellSpecs.at(-1)!.spec.sandboxPolicy as { mode: string }).mode, "danger-full-access");
          const output = chained.content.filter(block => block.type === "text").map(block => block.text).join("\n");
          assert.ok(output.includes(script.includes("piped") ? "piped" : script.includes("recovered") ? "recovered" : "before"), output);
        }
        const completed = f.starts();
        approval.setApprovalPolicy(root.session, "never");
        assert.equal((await f.execute(root, kind, { command, description: "Native never stays final", workdir: f.profileDir })).isError, true);
        assert.equal(f.starts(), completed); assert.equal(existsSync(marker), false);
        approval.setApprovalPolicy(root.session, "ask");
      }
      root.session.append("turn/end", { turn: 1, reason: { kind: "completed" } });
      const child = await f.createAuxiliary("dsmm-reviewer");
      f.exposeShells(child);
      try {
        for (const name of ["bash", "pwsh"]) assert.ok(f.toolsFor(child).get(name, child));
        const before = f.starts();
        for (const kind of ["bash", "pwsh"] as const) assert.equal((await f.execute(child, kind, {
          command: "echo before; echo after", description: "Linear grant cannot lift readonly role", workdir: f.profileDir,
        })).isError, true);
        assert.equal(f.starts(), before); assert.equal(f.interactiveAnswers(), 0);
      } finally { await f.releaseAuxiliary(child); }
      t.diagnostic("workspace-write -> exact danger-full-access spec, original script once, ordered output and real marker; standing unchanged, native never and readonly deny before spawn");
    } finally { await f.dispose(); }
  });

  test(`native readonly own-layer-only ${managed ? "managed" : "raw"} bash/pwsh composes without masking local tools and preserves runtime denial`, async t => {
    const f = await shellFixture(managed, { defaultActive: false, guards: { scope: "off" } }, true, true);
    try {
      const root = await f.create({ agentPreset: "dsmm-orchestrator" }, undefined, { async setup(_ctx, agent) { await f.mountShells(agent); } });
      await f.control(root);
      const child = await f.createAuxiliary("dsmm-reviewer", undefined, "one-shot", root);
      try {
        await f.mountShells(child);
        for (const name of ["bash", "pwsh"]) {
          assert.ok(f.toolsFor(child).get(name, child), "own-layer shell stays visible");
        }
        await f.ctx.serial("tools/change");
        await f.denied(child);
      } finally { await f.releaseAuxiliary(child); }
      await f.control(root);
      t.diagnostic("own-layer native shells and aliases: ordinary native controls execute; managed bodies refuse alias substitution; readonly child mutations denied before spawn; approvals=0");
    } finally { await f.dispose(); }
  });

  test(`native Full Access readonly child blocks real ${managed ? "managed" : "raw"} bash/pwsh before execution, direct and AgentLoop`, async t => {
    const f = await shellFixture(managed);
    try {
      await f.control(await f.create({ agentPreset: "standard" }));
      const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
      const child = await f.createAuxiliary("dsmm-reviewer", undefined, "one-shot", parent);
      f.exposeShells(child);
      const runtime = f.ctx.get("dsmmProfileRuntime") as DsmmProfileRuntime;
      const policy = new DsmmRolePolicy(f.ctx as unknown as DshContext, runtime.getSettings, new DeepworkModeController(f.ctx as unknown as DshContext));
      assert.equal(policy.identity(child as unknown as DshAgent).readOnly, true);
      assert.equal(f.ctx.get("dsmmNativeAdmission")!.invocation(child)?.target, "dsmm-reviewer");
      assert.equal(f.subagents.rootOf(child), parent);
      await f.denied(child);
      const results: Array<{ name: string; result: ToolExecutionResult }> = [];
      f.ctx.on("tools/result", (exec, result) => { if (exec.agent === child) results.push({ name: exec.name, result }); }, { global: true });
      let step = 0;
      const loopRequests = [{ name: "read", args: { file_path: join(f.profileDir, "readonly-sentinel.txt") } }, ...f.requests];
      f.adapter.streamChunks = async function* () {
        const request = loopRequests[step++];
        if (request === undefined) {
          yield { type: "block-start", index: 0, blockType: "text" };
          yield { type: "block-end", index: 0, block: { type: "text", text: "complete" } };
          yield { type: "finish", reason: { kind: "stop" } }; return;
        }
        const id = ToolCallId(randomUUID()), args = JSON.stringify(request.args);
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "tool-call-delta", index: 0, id, name: request.name, argumentsDelta: args };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id, name: request.name, arguments: args } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      };
      const before = f.starts(), calls = f.adapter.calls.length; await runFixtureTurn(child);
      assert.equal(f.adapter.calls.length - calls, loopRequests.length + 1);
      assert.deepEqual(results.map(row => [row.name, row.result.isError]), [["read", false], ...f.requests.map(row => [row.name, true])]);
      assert.ok(results[0].result.content.some(block => block.type === "text" && block.text.includes("unchanged readonly sentinel")));
      assert.equal(f.starts(), before); f.noEffects(); f.noApprovals(child);
      t.diagnostic("standard shells execute and alias permission decisions are preserved; child direct and AgentLoop starts=0; read succeeds and all mutations are denied; approvals=0");
    } finally { await f.dispose(); }
  });

  test(`native Full Access readonly child/scope-off rejects ${managed ? "managed" : "raw"} shell; ordinary controls execute`, async t => {
    const f = await shellFixture(managed, { defaultActive: true, guards: { scope: "off" } });
    try {
      const child = await f.createAuxiliary("dsmm-reviewer");
      f.exposeShells(child);
      try { await f.denied(child); } finally { await f.releaseAuxiliary(child); }
      const ordinary = await f.create({ agentPreset: "standard" }); await f.control(ordinary);
      const rules = f.ctx.get("dsmmPermissionController")!.rules, refresh = rules.refresh;
      try {
        for (const error of [new PermissionRefusal("unavailable"), ...["EIO", "EACCES"].map(code => Object.assign(new Error("Owned policy read failure"), { code }))]) {
          let reads = 0;
          rules.refresh = async () => { reads++; throw error; };
          const unknownPolicyOrdinary = await f.create({ agentPreset: "standard" });
          await f.control(unknownPolicyOrdinary);
          if (managed) assert.ok(reads > 0, "the managed path must exercise the unavailable policy reader");
        }
      } finally { rules.refresh = refresh; }
      for (const name of ["bash", "pwsh"]) {
        const result = await f.execute(ordinary, name, { command: "exit 23", description: "Preserve native nonzero shell outcome", workdir: f.profileDir });
        assert.equal((result as { value?: { exitCode?: number } }).value?.exitCode, 23, JSON.stringify(result));
      }
      f.noEffects(); f.noApprovals(ordinary);
      const late = await f.create({ agentPreset: "dsmm-orchestrator" });
      const lateChild = await f.createAuxiliary("dsmm-reviewer", undefined, "one-shot", late);
      try {
        f.exposeShells(lateChild);
        await f.unmountPwsh();
        assert.equal(f.toolsFor(lateChild).get("pwsh", lateChild), undefined);
        await f.denied(lateChild, { missingPwsh: true });
        await f.mountPwsh();
        f.exposeShells(lateChild, ["pwsh"]);
        await f.denied(lateChild);
      } finally { await f.releaseAuxiliary(lateChild); }
      t.diagnostic("read-only child denies mutations across scope-off; optional pwsh absent/late retains readonly; ordinary controls execute");
    } finally { await f.dispose(); }
  });

  test(`live reviewer keeps real ${managed ? "managed" : "raw"} shell denial across parent off and future defaults; retired owner cannot recover it`, async t => {
    const config: DsmmPluginConfig = { defaultActive: true, guards: { scope: "off" },
      subagents: { enableRunInBackground: true, backgroundMode: "continuable" } };
    const f = await shellFixture(managed, config);
    try {
      await f.control(await f.create({ agentPreset: "standard" }));
      const parent = await f.create({ agentPreset: "dsmm-orchestrator" });
      const child = await f.createAuxiliary("dsmm-reviewer", undefined, "continuable", parent);
      f.exposeShells(child);
      // The native pre-step hold keeps this exact Agent resident until drain/resume.
      f.full(child);
      const runtime = f.ctx.get("dsmmProfileRuntime") as DsmmProfileRuntime;
      const captured = runtime.admission(child as unknown as DshAgent);
      const policy = new DsmmRolePolicy(f.ctx as unknown as DshContext, runtime.getSettings, new DeepworkModeController(f.ctx as unknown as DshContext));
      const identity = policy.identity(child as unknown as DshAgent);
      assert.equal(identity.readOnly, true);
      assert.equal(identity.parent, parent);
      await f.denied(child);
      const mode = await runtime.getSession(parent as unknown as DshAgent);
      await runtime.selectMode({ sessionId: parent.id, active: false, expectedModeRevision: mode.deepwork!.revision,
        expectedAdmissionEpoch: mode.admissionEpoch }, parent as unknown as DshAgent);
      const overlay = await runtime.save({ id: "readonly-parent-overlay", expectedRevision: null,
        content: '{"version":1,"id":"readonly-parent-overlay","settings":{"workflow":{"reviewCap":2},"guards":{"scope":"off"}}}' });
      await runtime.select({ id: overlay.id, expectedRevision: overlay.revision,
        expectedSelectionRevision: (await runtime.describe()).selectionRevision });
      const fresh = await f.create({ agentPreset: "standard" });
      assert.equal(runtime.admission(fresh as unknown as DshAgent).settings.workflow.reviewCap, 2);
      assert.notEqual(runtime.admission(fresh as unknown as DshAgent).epoch, captured.epoch);
      assert.equal(runtime.admission(child as unknown as DshAgent), captured);
      assert.equal(policy.identity(child as unknown as DshAgent), identity);
      await f.denied(child);
      const active = await runtime.getSession(parent as unknown as DshAgent);
      await runtime.selectMode({ sessionId: parent.id, active: true, expectedModeRevision: active.deepwork!.revision,
        expectedAdmissionEpoch: active.admissionEpoch }, parent as unknown as DshAgent);
      await runFixtureTurn(child);
      const before = f.starts(), calls = f.adapter.calls.length;
      await f.dsmmFiber.dispose();
      assert.equal(f.agents.get(child.id), undefined);
      // The retired owner cannot make the removed child execute: delivery
      // never reaches a model call or a shell under the shared composition.
      const retired = await f.subagents.sendMessage(parent, child.id, [{ type: "text", text: "Retired owner cannot recover this child" }], { signal: new AbortController().signal }).then(() => "delivered", error => error instanceof Error ? error.message : String(error));
      t.diagnostic(`retired-owner delivery outcome: ${retired}`);
      assert.equal(f.adapter.calls.length, calls);
      assert.equal(f.starts(), before);
      f.noEffects(); f.noApprovals(child);
      t.diagnostic("live reviewer retains readonly across parent off and future defaults; owner retirement never yields model or shell execution");
    } finally { await f.dispose(); }
  });
}
