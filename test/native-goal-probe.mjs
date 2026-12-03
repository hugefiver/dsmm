import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { defineTool } from "@deepseek-ai/dsh-tools";

export const inject = ["agentPresets", "agents", "commands", "tools"];
const record = value => appendFileSync(process.env.DSMM_HOST_EVIDENCE, `${JSON.stringify(value)}\n`);

export function apply(ctx) {
  ctx.on("session/event", (session, event) => {
    if (event.type !== "tool/result" || event.data.message.toolCallId !== "child-goal-mutation") return;
    const child = ctx.agents.get(session.id);
    record({ type: "child-mutation", sessionId: child.id, parentId: session.header.parentSession,
      origin: session.header.origin, status: child.status,
      inTurn: ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== null,
      failed: event.data.message.isError, code: event.data.error?.code,
      changed: session.snapshotEvents().some(row => row.type === "goal/change") });
  });

  ctx.tools.register(defineTool({
    name: "goal_fixture_command", description: "Exercise the user command on the exact live Goal fixture session",
    parameters: { line: { type: "string", required: true }, check_isolation: { type: "boolean", required: true } },
    output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
    async execute({ line, check_isolation }, { agent, signal }) {
      assert.equal(ctx.agentPresets.composedPreset(agent.ctx), "dsmm-orchestrator");
      const result = await ctx.commands.execute(agent, line, [], signal);
      const service = ctx.get("goals") !== undefined;
      const standardBroken = !service && (await ctx.agentPresets.resolve("standard")).broken !== undefined;
      record({ type: "goal-command", sessionId: agent.id, result: result?.result ?? null, service, standardBroken,
        commandCount: ctx.commands.list(agent).filter(row => row.name === "goal").length });
      if (check_isolation) {
        await ctx.agents.withoutInitiator(async () => {
          const handle = await ctx.agents.create({
            sessionId: `session-${randomUUID()}`, meta: { cwd: process.cwd(), agentPreset: "dsmm-orchestrator" },
            agentOptions: { provider: "local", model: "native-model" }
          });
          const second = handle.agent;
          try {
            assert.notEqual(second.id, agent.id);
            assert.equal(second.session.header.parentSession, undefined);
            assert.equal(ctx.agentPresets.composedPreset(second.ctx), "dsmm-orchestrator");
            second.followup(createUserMessage({ content: [{ type: "text", text: "goal-fixture:independent-root" }], source: { kind: "user" } }));
            await second.whenIdle();
            const terminal = second.session.snapshotEvents().findLast(row => row.type === "turn/end");
            assert.equal(terminal?.data.reason.kind, "completed", JSON.stringify(terminal));
            record({ type: "other-root", sessionId: second.id });
          } finally { await handle.dispose(); }
        });
      }
      return "goal-fixture-command-completed";
    }
  }));
}
