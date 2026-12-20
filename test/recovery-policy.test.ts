import assert from "node:assert/strict";
import { test } from "node:test";
import type { DshSessionEvent } from "../src/dsh-types.ts";
import { foldDurableRecoveryWork } from "../src/recovery-policy.ts";

function event(type: string, data: unknown): DshSessionEvent { return { type, data }; }
function goal(phase: "active" | "paused" | "blocked" | "complete"): DshSessionEvent {
  return event("goal/change", { kind: "goal/change", version: 1, operation: "edit", goal: {
    id: "goal-1", revision: 1, objective: "Ship recovery", phase, maxGoalRounds: 5,
    ...(phase === "blocked" ? { blockedReason: { code: "blocked", message: "Details" } } : {})
  }, roundsStarted: 1, createdAt: 1, updatedAt: 2 });
}

test("foldDurableRecoveryWork keeps only current-turn todos", () => {
  assert.deepEqual(foldDurableRecoveryWork([event("todo/write", { todos: [{ content: "stale", status: "pending" }] })]), { incompleteTodo: false, activeGoal: false });
  assert.deepEqual(foldDurableRecoveryWork([
    event("turn/start", { turn: 1 }),
    event("todo/write", { todos: [{ content: "current", status: "pending" }] })
  ]), { incompleteTodo: true, activeGoal: false });
  assert.deepEqual(foldDurableRecoveryWork([
    event("todo/write", { todos: [{ content: "stale", status: "pending" }] }),
    event("turn/start", { turn: 1 }),
    event("todo/write", { todos: [{ content: "done", status: "completed" }] })
  ]), { incompleteTodo: false, activeGoal: false });
});

test("foldDurableRecoveryWork tracks valid goal activity", () => {
  assert.deepEqual(foldDurableRecoveryWork([goal("active")]), { incompleteTodo: false, activeGoal: true });
  assert.deepEqual(foldDurableRecoveryWork([goal("active"), goal("complete")]), { incompleteTodo: false, activeGoal: false });
  assert.deepEqual(foldDurableRecoveryWork([goal("blocked"), goal("active")]), { incompleteTodo: false, activeGoal: true });
  assert.deepEqual(foldDurableRecoveryWork([event("goal/change", { kind: "goal/change", version: 2 })]), { incompleteTodo: false, activeGoal: false });
});
