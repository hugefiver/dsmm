import assert from "node:assert/strict";
import { runtimeAdmissionView } from "../src/runtime-integration.ts";

/** Source-candidate runtime checks only; this does not produce release acceptance proof. */
export function inspectSourceCandidateRuntime(ctx, { deliveryFenceReady = true } = {}) {
  const entries = [...ctx.loader.entries()];
  for (const [id, name] of [["agent", "@deepseek-ai/dsh-agent"], ["subagent", "@deepseek-ai/dsh-subagent"], ["dsmm", "@dsmm/dsmm"]]) {
    const rows = entries.filter(entry => entry.options.name === name);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].options.id, id);
    assert.equal(rows[0].disabled, false);
    assert.equal(rows[0].fiber.state, 2);
  }
  const binding = runtimeAdmissionView(ctx);
  assert.equal(binding.binding, "stock");
  assert.equal(binding.restartRequired, !deliveryFenceReady);
  assert.equal(binding.deliveryFenceReady, deliveryFenceReady);
}
