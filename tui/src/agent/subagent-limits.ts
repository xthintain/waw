/**
 * Round budget and cap-time wording for one subagent run.
 *
 * The number lives here rather than in a tool argument: a child doing real
 * investigation easily spends dozens of tool calls, and a caller-guessed cap
 * (20 was enough to cut a 52-call investigation) threw all of that work away.
 * One platform number is easier to reason about than a per-dispatch guess.
 *
 * Keep in sync with services/agent-service/src/agents/subagent-limits.ts — the
 * two runtimes are forks and must behave the same here.
 */
export const SUBAGENT_MAX_ROUNDS = 100

/**
 * Injected two rounds before the cap. The child's contract forbids prose on a
 * tool-calling turn, so without this it discovers the cap only when the tools
 * are already gone.
 */
export const SUBAGENT_ROUNDS_NUDGE =
  '本次子代理运行只剩 2 轮模型调用：不要开新的调查。先做完必要的最后验证，然后在最后一轮按契约输出最终总结（不要再调用工具）。'

/**
 * Injected as the child's final round, with every tool removed from the
 * request. A working round carries no prose by contract, so a run cut at the
 * cap has nothing to return unless it is asked once more — with the tools gone
 * the only thing left to produce is the answer.
 */
export const SUBAGENT_CLOSING_PROMPT =
  '已达到本次子代理运行的轮数上限，工具已关闭，不能再调用任何工具。请立刻用已经获得的信息输出最终总结：结论、依据、未完成或需要用户确认的部分。只输出正文，不要再发 tool call。'

/** Appended to every child's system prompt (see `composition.ts`). */
export const SUBAGENT_SYSTEM_NOTE =
  '你是子代理（subagent）：没有人工通道，misc::ask_human 不可用；需要用户确认的问题写进最终总结，由调用方转达。本次运行有轮数上限，到上限时工具会被关闭、你只能用已有信息收尾；收到「只剩 2 轮」的提示后不要再开新调查，先做最后验证，最后一轮按契约输出总结。'
