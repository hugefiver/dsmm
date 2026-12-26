import { symbols } from "@deepseek-ai/cordis";
import type { DshAgent, DshLlmRuntime, DshModelSelection } from "./dsh-types.js";
import { hostModelSelection, latestModelSelectionSeq } from "./role-routing.js";

interface AppliedProfileAuthority {
  signal: AbortSignal;
  assertApplied(epoch: string): void;
}

export function captureProfileModelChoice(agent: DshAgent, cursor: number, zh = false) {
  const selector = hostModelSelection(agent);
  const llm = agent.ctx?.get?.<DshLlmRuntime>("llm");
  if (selector === undefined || typeof llm?.resolveCallConfig !== "function" || (!agent.session.snapshotEvents && !agent.session.events)) return undefined;
  const resolve = llm.resolveCallConfig.bind(llm);
  const current = selector.current();
  const before = current === undefined ? undefined : { ...current };
  const llmOwner = Reflect.get(llm, symbols.original) ?? llm;
  return async ({ provider, model, reasoningEffort }: DshModelSelection, authority: AppliedProfileAuthority, epoch: string): Promise<string> => {
    const choiceUnchanged = () => {
      authority.assertApplied(epoch);
      const liveLlm = agent.ctx?.get?.<DshLlmRuntime>("llm");
      if (hostModelSelection(agent) !== selector || !liveLlm || (Reflect.get(liveLlm, symbols.original) ?? liveLlm) !== llmOwner) {
        throw new Error("The session model service changed.");
      }
      const now = selector.current();
      return latestModelSelectionSeq(agent) === cursor && before?.provider === now?.provider && before?.model === now?.model && before?.reasoningEffort === now?.reasoningEffort;
    };
    const newerChoice = zh ? "已保留后来手动选择的模型。" : "Kept the newer session model choice.";
    if (!choiceUnchanged()) return newerChoice;
    const route = { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
    const resolved = await resolve({ ...route }, authority.signal);
    if (!choiceUnchanged()) return newerChoice;
    if (resolved.provider !== provider || resolved.model !== model || (reasoningEffort !== undefined && resolved.reasoningEffort !== reasoningEffort)) {
      return zh ? "无法匹配方案模型或推理强度，请用 /model 选模。" : "The Host could not resolve the exact profile model and effort; use /model to choose a session model.";
    }
    selector.select(route);
    return zh ? `已选择 ${provider}/${model}。` : `Selected ${provider}/${model} for this session.`;
  };
}
