import type { Context } from "@deepseek-ai/cordis";
import type { Agent, RequestFinishAction, RequestFinishPayload } from "@deepseek-ai/dsh-agent";
import type {
  AgentRequestErrorFrame,
  AgentRequestFinishFrame,
  AgentTurnStoppingFrame,
  DshAgent,
  DshContext,
  DshEpochHeader,
  DshGoalChangeEventData,
  DshLlmFailure,
  DshRequestErrorAction,
  DshRequestFinishAction,
  DshRequestHeaderEventData,
  DshSession,
  DshSessionEvent,
  DshStepBoundaryEventData,
  DshTodoWriteEventData
} from "../src/dsh-types.js";

const nativeAgentCompatible: Agent extends DshAgent ? true : false = true;
const nativeContextCompatible: Context extends DshContext ? true : false = true;
const nativeFinishCompatible: RequestFinishPayload extends AgentRequestFinishFrame ? true : false = true;
const nativeResendCompatible: DshRequestFinishAction extends RequestFinishAction ? true : false = true;
void nativeFinishCompatible;
void nativeResendCompatible;
void nativeAgentCompatible;
void nativeContextCompatible;

const stepBoundary = { turn: 4, step: 2 } satisfies DshStepBoundaryEventData;
const header = {
  config: { provider: "primary", model: "primary-model", reasoningEffort: "high" }
} satisfies DshEpochHeader;
const requestHeader = { header, reason: "initial" } satisfies DshRequestHeaderEventData;
const todoWrite = {
  todos: [{ content: "Ship v0.7", status: "in_progress" }]
} satisfies DshTodoWriteEventData;
const goalChange = {
  kind: "goal/change",
  version: 1,
  operation: "create",
  goal: {
    id: "goal-1",
    revision: 1,
    objective: "Ship v0.7",
    phase: "active",
    maxGoalRounds: 5
  },
  roundsStarted: 0,
  createdAt: 1,
  updatedAt: 1
} satisfies DshGoalChangeEventData;
const events = [
  { type: "turn/start", data: { turn: 4 } },
  { type: "step/start", data: stepBoundary },
  { type: "request/header", data: requestHeader },
  { type: "todo/write", data: todoWrite },
  { type: "goal/change", data: goalChange },
  { type: "step/end", data: stepBoundary }
] satisfies DshSessionEvent[];
const session: DshSession = { events, requestHeader: () => header, append() {} };
const agent: DshAgent = { session };
const failure = {
  message: "provider error",
  code: "rate_limit",
  status: 429,
  providerRetryAfterMs: 250
} satisfies DshLlmFailure;
const requestErrorFrame: AgentRequestErrorFrame = {
  agent,
  turn: 4,
  step: 2,
  provider: "primary",
  failure,
  retryPolicy: {},
  signal: new AbortController().signal
};
const turnStoppingFrame: AgentTurnStoppingFrame = {
  agent,
  turn: 4,
  signal: new AbortController().signal
};
const requestErrorListener = async (
  _frame: AgentRequestErrorFrame,
  next: () => Promise<DshRequestErrorAction>
): Promise<DshRequestErrorAction> => {
  await next();
  return { kind: "retry" };
};
const turnStoppingListener = async (_frame: AgentTurnStoppingFrame): Promise<void> => {};
const context: DshContext = { on() {} };
context.on?.("agent/request-error", requestErrorListener, { prepend: true, global: true });
context.on?.("agent/turn-stopping", turnStoppingListener, { prepend: true, global: true });
void requestErrorFrame;
void turnStoppingFrame;
