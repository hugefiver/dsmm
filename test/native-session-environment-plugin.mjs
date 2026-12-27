import { appendFileSync } from "node:fs";
import { createUserMessage } from "@deepseek-ai/dsh-llm";

export const inject = ["workspaceRegistry", "sandboxPolicy", "agents", "tools"];

export function apply(ctx, config) {
  const registry = ctx.workspaceRegistry;
  ctx.on("agent/created", async ({ agent }) => {
    const { session } = agent;
    const workspace = await registry.create(session.header.cwd);
    await workspace.attachSession(session.id);
    const environmentId = workspace.defaultEnvironmentId;
    const main = registry.environments.require(environmentId).resources[0];
    await registry.environments.setResources(environmentId, [main, { kind: "dir", path: config.directory }]);
    agent.ctx.on("tools/result", exec => {
      if (exec.name !== "apply_patch") return;
      const events = session.snapshotEvents();
      const policy = ctx.sandboxPolicy.resolve({ session });
      const row = { type: "environment-policy", sessionId: session.id, environmentId,
        recorded: events.filter(event => event.type === "environment/change").map(event => event.data.id),
        turn: events.filter(event => event.type === "turn/start").length, mode: policy.mode,
        listed: policy.additionalWritableRoots?.includes(config.directory) ?? false };
      appendFileSync(process.env.DSMM_HOST_EVIDENCE, `${JSON.stringify(row)}\n`);
    });
    if (config.remove) agent.ctx.on("agent/pre-step", async ({ step }, next) => {
      if (step === 3) {
        await registry.environments.setResources(environmentId, [main]);
        agent.followup(createUserMessage({ content: [{ type: "text", text: "Check the removed directory" }], source: { kind: "user" } }));
      }
      return next();
    });
  });
}
