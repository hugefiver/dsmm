import assert from "node:assert/strict";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { configure, hostFixture, runCli, sse, successful, toolCall } from "./native-host-route-boundaries-fixture.mjs";

const entry = process.env.DSMM_TEST_DSH_ENTRY;
const goalTools = ["create_goal", "get_goal", "update_goal"];
const objective = "Verify Goal via the native slash command";
const updated = "Verify the model's edit reached the native slash command";
const complete = (body, res) => sse(res, body, { content: "goal-fixture-complete" });
const toolNames = body => (body.tools ?? []).map(row => row.function.name);
const goalToolNames = body => toolNames(body).filter(name => goalTools.includes(name)).sort();
const command = (body, res, line, checkIsolation = false) =>
  toolCall(res, body, "goal_fixture_command", { line, check_isolation: checkIsolation });
const lastToolResult = body => body.messages.findLast(row => row.role === "tool");

async function configureGoal(f, { service = true, commandRow = "enabled", toolRow = "enabled" } = {}) {
  await configure(f, { settings: { subagents: { toolTopology: "parameterized" }, roles: { "dsmm-planner": true }, roleRouting: {
    "dsmm-orchestrator": { primary: { provider: "local", model: "configured-model" } },
    "dsmm-planner": { primary: { provider: "local", model: "child-model" } }
  } } });
  const probe = join(f.packageDir, "native-goal-probe.mjs");
  await cp(new URL("./native-goal-probe.mjs", import.meta.url), probe);
  const path = join(f.profileDir, "cordis.patch.yml");
  const rows = JSON.parse(await readFile(path, "utf8"));
  const plugins = [];
  if (commandRow !== "absent") plugins.push({ id: "command-goal", name: "@deepseek-ai/dsh-command-goal", disabled: commandRow === "disabled" });
  if (toolRow !== "absent") plugins.push({ id: "tool-goal", name: "@deepseek-ai/dsh-tool-goal", disabled: toolRow === "disabled", config: { blockedAfterConsecutiveRounds: 7 } });
  // As on Web, only the selected preset supplies the command and tools.
  rows.push(
    { id: "goal", disabled: !service, config: { defaultMaxGoalRounds: 17 } },
    { id: "goal-round-driver", disabled: true },
    { id: "command-goal", disabled: true },
    { id: "tool-goal", disabled: true },
    { insert: [
      { id: "preset-standard", name: "@deepseek-ai/dsh-agent-preset", config: { id: "standard", plugins: [
        { id: "goal-controls", name: "cordis:group", group: true, config: plugins }
      ] } },
      { id: "native-goal-probe", name: probe },
    ] }
  );
  await writeFile(path, JSON.stringify(rows));
}

function plannerCall(body, res) {
  const schema = body.tools.find(row => row.function.name === "dsmm_role")?.function;
  assert.ok(schema, "the real dispatcher must admit the read-only planner role");
  const properties = schema.parameters.properties;
  assert.ok(properties.role.enum.includes("dsmm-planner"));
  const args = { role: "dsmm-planner", description: "Check child Goal authority", prompt: "Run the isolated child Goal authority check." };
  if (properties.level) args.level = "normal";
  if (properties.run_in_background) args.run_in_background = false;
  return toolCall(res, body, schema.name, args);
}

await test("native dispatcher Goal in the isolated Host", {
  skip: entry === undefined ? "requires a complete Goal-capable Host (DSMM_TEST_DSH_ENTRY)" : false,
  timeout: 240_000,
}, async t => {
  const f = await hostFixture(entry, { rootPreset: "dsmm-orchestrator" });
  try {
    await t.test("native /goal and model mutations share one session without leaking to another root or a read-only child", async () => {
      await configureGoal(f);
      let rootStep = 0, otherRootStep = 0, childStep = 0, original;
      f.handler = (body, res) => {
        if (body.model === "child-model") {
          if (++childStep === 1) {
            // Exercise native policy even if the mutation was omitted from the schema.
            return sse(res, body, { tool_calls: [{ index: 0, id: "child-goal-mutation", type: "function",
              function: { name: "create_goal", arguments: JSON.stringify({ objective: "Unauthorized child goal" }) } }] }, "tool_calls");
          }
          assert.equal(lastToolResult(body)?.tool_call_id, "child-goal-mutation");
          return sse(res, body, { content: "goal-fixture-child-complete" });
        }
        const marker = "goal-fixture:independent-root";
        if (body.messages.some(({ role, content }) => role === "user" && (content === marker ||
          Array.isArray(content) && content.some(block => block.type === "text" && block.text === marker)))) {
          if (++otherRootStep === 1) return toolCall(res, body, "get_goal", {});
          assert.deepEqual(JSON.parse(lastToolResult(body).content), { goal: null });
          return complete(body, res);
        }
        switch (++rootStep) {
          case 1:
            assert.deepEqual(goalToolNames(body), goalTools);
            assert.ok(body.messages.some(row => row.role === "system" && /\b7 consecutive goal rounds\b/u.test(row.content)),
              "the dispatcher must retain the Host's configured Goal tool threshold");
            return command(body, res, `/goal ${objective}`);
          case 2: return toolCall(res, body, "get_goal", {});
          case 3:
            original = JSON.parse(lastToolResult(body).content).goal;
            assert.equal(original.objective, objective, "get_goal must observe the human command's goal");
            assert.equal(original.maxGoalRounds, 17, "creation uses the configured Host Goal round cap");
            return toolCall(res, body, "update_goal", { goal_id: original.id, revision: original.revision, action: "edit", objective: updated });
          case 4: {
            const { goal } = JSON.parse(lastToolResult(body).content);
            assert.deepEqual([goal.id, goal.revision, goal.objective], [original.id, original.revision + 1, updated]);
            return plannerCall(body, res);
          }
          case 5:
            assert.ok(lastToolResult(body)?.content.includes("goal-fixture-child-complete"));
            return command(body, res, "/goal", true);
          default: return complete(body, res);
        }
      };
      const result = await runCli(f, "goal-round-trip");
      successful(result);
      const rootId = result.events.find(row => row.type === "session").sessionId;
      const commands = result.evidence.filter(row => row.type === "goal-command");
      assert.deepEqual(commands.map(row => [row.sessionId, row.commandCount, row.result?.kind]), [
        [rootId, 1, "success"], [rootId, 1, "success"],
      ]);
      assert.ok(commands[1].result.text.includes(updated), "/goal must display the model's edit");
      assert.equal(otherRootStep, 2);
      const otherRoot = result.evidence.find(row => row.type === "other-root");
      assert.ok(otherRoot);
      assert.notEqual(otherRoot.sessionId, rootId);
      const child = result.evidence.find(row => row.type === "child-mutation");
      assert.ok(child, "the attempted mutation must settle through the actual native child turn");
      assert.equal(child.parentId, rootId);
      assert.notEqual(child.sessionId, rootId);
      assert.deepEqual([child.origin, child.status, child.inTurn, child.failed, child.changed], ["subagent", "running", true, true, false]);
      assert.notEqual(child.code, "GOAL_TOOL_DRIVER_REQUIRED", "an inactive driver must not explain the denial");
    });

    for (const [label, config] of [
      ["Host disables the command only", { commandRow: "disabled" }],
      ["Host disables the tools only", { toolRow: "disabled" }],
      ["Host Goal service alone does not enable commands or tools", { commandRow: "absent", toolRow: "absent" }],
      ["Host without the Goal service creates a dispatcher root despite pending standard rows", { service: false }],
    ]) {
      await t.test(label, async () => {
        const { service = true, commandRow = "enabled", toolRow = "enabled" } = config;
        const commands = service && commandRow === "enabled", tools = service && toolRow === "enabled";
        await configureGoal(f, config);
        f.handler = (body, res) => {
          assert.deepEqual(goalToolNames(body), tools ? goalTools : []);
          switch (f.requests.length) {
            case 1: return command(body, res, `/goal ${objective}`);
            case 2: if (tools) return toolCall(res, body, "get_goal", {}); break;
            case 3: assert.deepEqual(JSON.parse(lastToolResult(body).content), { goal: null }); break;
          }
          return complete(body, res);
        };
        const result = await runCli(f, "goal-availability");
        successful(result);
        const rootId = result.events.find(row => row.type === "session").sessionId;
        const observed = result.evidence.find(row => row.type === "goal-command");
        assert.ok(observed);
        assert.equal(observed.sessionId, rootId);
        assert.equal(observed.service, service);
        if (!service) assert.equal(observed.standardBroken, true, "the missing Goal service must block the real standard preset");
        assert.equal(observed.commandCount, commands ? 1 : 0);
        if (commands) {
          assert.equal(observed.result?.kind, "success");
          assert.ok(observed.result.text.includes(objective));
        } else assert.equal(observed.result, null);
        assert.equal(result.requests.length, tools ? 3 : 2);
      });
    }
  } finally { await f.dispose(); }
});
