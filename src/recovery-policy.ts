import type { DshSessionEvent } from "./dsh-types.js";

export interface DurableRecoveryWork {
  incompleteTodo: boolean;
  activeGoal: boolean;
}

const TODO_STATUSES = new Set(["pending", "in_progress", "completed"]);
const GOAL_OPERATIONS = new Set(["create", "edit", "pause", "resume", "complete", "block"]);
const GOAL_PHASES = new Set(["active", "paused", "blocked", "complete"]);
const LOWER_KEBAB_CODE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SNAPSHOT_EVENT_KEYS = ["createdAt", "goal", "kind", "operation", "roundsStarted", "updatedAt", "version"];
const CLEAR_EVENT_KEYS = ["cleared", "clearedAt", "kind", "operation", "version"];
const BLOCKED_GOAL_KEYS = ["blockedReason", "id", "maxGoalRounds", "objective", "phase", "revision"];
const UNBLOCKED_GOAL_KEYS = ["id", "maxGoalRounds", "objective", "phase", "revision"];
const CLEAR_REF_KEYS = ["id", "revision"];
const BLOCKED_REASON_KEYS = ["code", "message"];

export function isCurrentRecoveryStep(events: readonly DshSessionEvent[], turn: number, step: number): boolean {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type === "step/start" || event.type === "step/end") {
      const coordinates = readStepCoordinates(event.data);
      if (coordinates !== undefined) return event.type === "step/start" && coordinates.turn === turn && coordinates.step === step;
    }
    if (event.type === "turn/start" || event.type === "turn/end") {
      const data = eventData(event);
      if (isRecord(data) && isPositiveSafeInteger(data.turn)) return false;
    }
  }
  return false;
}

export function foldDurableRecoveryWork(events: readonly DshSessionEvent[]): DurableRecoveryWork {
  let latestTurnStart = -1;

  for (let index = 0; index < events.length; index += 1) {
    if (isTurnStart(events[index])) latestTurnStart = index;
  }

  let incompleteTodo = false;
  if (latestTurnStart >= 0) {
    for (let index = latestTurnStart + 1; index < events.length; index += 1) {
      const todos = readTodos(events[index]);
      if (todos !== undefined) incompleteTodo = todos.some((todo) => todo.status === "pending" || todo.status === "in_progress");
    }
  }

  let activeGoal = false;
  for (const event of events) {
    const nextActiveGoal = readGoalActivity(event);
    if (nextActiveGoal !== undefined) activeGoal = nextActiveGoal;
  }

  return { incompleteTodo, activeGoal };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNormalizedNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value === value.trim();
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hasExactKeys(value: Record<string, unknown>, expectedKeys: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expectedKeys.length && keys.every((key) => expectedKeys.includes(key));
}

function eventType(event: unknown): string | undefined {
  return isRecord(event) && typeof event.type === "string" ? event.type : undefined;
}

function eventData(event: unknown): unknown {
  return isRecord(event) ? event.data : undefined;
}

function readStepCoordinates(value: unknown): { turn: number; step: number } | undefined {
  if (!isRecord(value) || !isPositiveSafeInteger(value.turn) || !isPositiveSafeInteger(value.step)) return undefined;
  return { turn: value.turn, step: value.step };
}

function isTurnStart(event: unknown): boolean {
  if (eventType(event) !== "turn/start") return false;
  const data = eventData(event);
  return isRecord(data) && isPositiveSafeInteger(data.turn);
}

function readTodos(event: unknown): Array<{ status: string }> | undefined {
  if (eventType(event) !== "todo/write") return undefined;
  const data = eventData(event);
  if (!isRecord(data) || !Array.isArray(data.todos)) return undefined;

  const todos: Array<{ status: string }> = [];
  for (const todo of data.todos) {
    if (!isRecord(todo) || typeof todo.content !== "string" || typeof todo.status !== "string" || !TODO_STATUSES.has(todo.status)) return undefined;
    todos.push({ status: todo.status });
  }

  return todos;
}

function readGoalActivity(event: unknown): boolean | undefined {
  if (eventType(event) !== "goal/change") return undefined;
  const data = eventData(event);
  if (!isRecord(data) || data.kind !== "goal/change" || data.version !== 1) return undefined;

  if (data.operation === "clear") {
    return hasExactKeys(data, CLEAR_EVENT_KEYS) && isValidGoalClear(data) ? false : undefined;
  }

  if (typeof data.operation !== "string" || !hasExactKeys(data, SNAPSHOT_EVENT_KEYS) || !GOAL_OPERATIONS.has(data.operation) || !isValidGoalSnapshot(data)) return undefined;
  return data.goal.phase === "active";
}

function isValidGoalClear(data: Record<string, unknown>): boolean {
  return isRecord(data.cleared)
    && hasExactKeys(data.cleared, CLEAR_REF_KEYS)
    && typeof data.cleared.id === "string"
    && data.cleared.id !== ""
    && isPositiveSafeInteger(data.cleared.revision)
    && isNonnegativeSafeInteger(data.clearedAt);
}

function isValidGoalSnapshot(data: Record<string, unknown>): data is Record<string, unknown> & { goal: { phase: string } } {
  if (!isRecord(data.goal) || typeof data.goal.phase !== "string" || !GOAL_PHASES.has(data.goal.phase)) return false;
  const expectedGoalKeys = data.goal.phase === "blocked" ? BLOCKED_GOAL_KEYS : UNBLOCKED_GOAL_KEYS;
  if (!hasExactKeys(data.goal, expectedGoalKeys) || typeof data.goal.id !== "string" || data.goal.id === "") return false;
  if (!isPositiveSafeInteger(data.goal.revision) || !isNormalizedNonEmptyString(data.goal.objective) || !isPositiveSafeInteger(data.goal.maxGoalRounds)) return false;
  if (data.goal.phase === "blocked" && !isValidBlockedReason(data.goal.blockedReason)) return false;

  const roundsStarted = data.roundsStarted;
  const createdAt = data.createdAt;
  const updatedAt = data.updatedAt;
  return isNonnegativeSafeInteger(roundsStarted)
    && isNonnegativeSafeInteger(createdAt)
    && isNonnegativeSafeInteger(updatedAt)
    && updatedAt >= createdAt;
}

function isValidBlockedReason(value: unknown): boolean {
  return isRecord(value)
    && hasExactKeys(value, BLOCKED_REASON_KEYS)
    && typeof value.code === "string"
    && LOWER_KEBAB_CODE.test(value.code)
    && isNormalizedNonEmptyString(value.message);
}
