import type { DshAgent, DshCommandResult } from "./dsh-types.js";
import type { DsmmProfileRuntime } from "./profile-runtime.js";
import { captureProfileModelChoice } from "./session-profile-model.js";

interface ProfileCommand {
  agent: DshAgent;
  profiles: DsmmProfileRuntime;
  args: string[];
  prefix: string;
  zh: boolean;
  cursor: number;
  signal: AbortSignal;
  operator(): void;
  current(): void;
  assertApplied(epoch: string): void;
  ask(id: string, question: string, labels: string[]): Promise<string | null | undefined>;
}

export async function applySessionProfile(command: ProfileCommand): Promise<DshCommandResult> {
  const { agent, profiles, args, prefix, zh, signal, operator, current, ask } = command;
  const usage = `${prefix} profile <id> [--model] · ${prefix} profile --reset`;
  const cancelled = (answer: null | undefined): DshCommandResult => ({ kind: "success", text:
    answer === undefined ? usage : zh ? "已取消。" : "Cancelled." });
  let id = args[0];
  let useModel = args[1] === "--model";
  if (args.length > 2 || args.length === 2 && (!useModel || id === "--reset") || id?.startsWith("-") && id !== "--reset") {
    return { kind: "error", text: usage };
  }
  const chooseModel = captureProfileModelChoice(agent, command.cursor, zh);
  const session = await profiles.getSession(agent);
  current();
  if (!session.canApplyOverlay) return { kind: "error", text: zh ? "请在可写的空闲主会话中切换方案。" : "Switch profiles in an idle, writable root session." };
  const available = id === "--reset" ? [] : (await profiles.describe()).profiles.filter(row => !row.error && typeof row.revision === "string");
  current(); operator();
  if (!args.length) {
    const reset = zh ? "恢复部署基线" : "Restore deployment baseline";
    const answer = await ask("dsmm-profile", zh ? "为当前会话选择方案" : "Choose a profile for this session", [...available.map(row => row.id), reset]);
    if (answer == null) return cancelled(answer);
    id = answer === reset ? "--reset" : answer;
    if (id !== "--reset" && chooseModel) {
      const model = zh ? "使用方案模型" : "Use profile model";
      const choice = await ask("dsmm-model", zh ? `应用方案 ${id}` : `Apply ${id}`, [zh ? "保留当前模型" : "Keep current model", model]);
      if (choice == null) return cancelled(choice);
      useModel = choice === model;
    }
  }
  const target = available.find(row => row.id === id);
  if (!target && id !== "--reset") return { kind: "error", text: zh ? "方案不可用，请用 /dsmm-status profiles 查看可用 ID。" : "Profile unavailable. Use /dsmm-status profiles to list IDs." };
  current();
  const selected = await profiles.selectSession({ sessionId: session.sessionId, id: target?.id ?? null,
    expectedSelectionRevision: session.selection.selectionRevision, expectedAdmissionEpoch: session.admissionEpoch,
    ...(target?.revision ? { expectedRevision: target.revision } : {}) }, agent, signal, operator);
  const name = target?.id ?? (zh ? "部署基线" : "deployment baseline");
  const applied = zh ? `当前会话已应用「${name}」。` : `Applied ${name} to this session.`;
  const done = (notice: string): DshCommandResult => ({ kind: "success", text: `${applied} ${notice}` });
  if (selected.refreshRequired || selected.selection.refreshRequired) return done(zh ? "请刷新会话；未切换模型。" : "Refresh the session. No model was selected.");
  if (!useModel) return done(zh ? "已保留当前模型。" : "Kept the current model.");
  if (!chooseModel || !selected.canSelectModel || !selected.profileModel) return done(zh ? "方案模型不可用，请用 /model 选模。" : "Profile model unavailable. Choose a model with /model.");
  try { return done(await chooseModel(selected.profileModel, command, selected.admissionEpoch)); }
  catch { return done(zh ? "未确认模型切换，请用 /model 查看。" : "Model selection unconfirmed. Check /model."); }
}
