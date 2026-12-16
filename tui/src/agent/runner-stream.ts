/**
 * 流式结束判定：哪些 wire 结束可续跑、续跑注入什么提示、本轮以什么原因结束。
 * 纯函数，不持有 run 状态；续跑预算由调用方计数。
 */
import type { classifyLlmFinish } from '@waw/llm-compat'
import type { ContinuationDecision, TurnEndReason } from './pipelines.js'

/**
 * How many times one run may resume a stream the provider did not finish.
 *
 * These are cases the wire itself marks as unfinished (output budget, socket
 * cut, `pause_turn`), not a model choosing to stop; a small ceiling keeps a
 * persistently failing gateway from looping forever.
 */
export const MAX_STREAM_RESUMES = 3

/**
 * What each resumable wire ending asks the model next.
 *
 * Plain user text, not a protocol marker: the provider already told us the
 * turn did not finish, so the model only needs to know where it stopped.
 */
const STREAM_RESUME_PROMPTS = {
  truncated: '上一次输出因达到长度上限被截断。请从中断处继续，不要重复已经写出的内容。',
  paused: '服务端暂停了本轮（pause_turn）。请继续完成当前任务。',
  broken: '上一次流式响应在协议结束标记前中断了。请从中断处继续；如果任务已完成，直接给出结论。',
  /**
   * The model cut a tool call's arguments. Naming the tool and the shape of the
   * failure matters: the generic version of this prompt was sent four times in
   * a row to a model that kept truncating the SAME call, because nothing told
   * it which call or what was wrong (`description` is not even in that tool's
   * schema). See the /resume incident report: 13/13 dropped calls were
   * `cmd::plan::update_todo` with a long invented `description`.
   */
  incomplete: (tool?: string): string =>
    `上一轮的工具调用${tool ? `（${tool}）` : ''}参数 JSON 在字符串中间被截断，` +
    '本轮全部工具调用已丢弃、未执行。请重新发起：参数必须是完整的 JSON 对象，' +
    '只用该工具 schema 里声明的字段（不要添加 schema 之外的字段），字符串值保持简短。',
} as const

export function resumeInjection(
  finishClass: ReturnType<typeof classifyLlmFinish>,
  incompleteTool?: string,
): string {
  return finishClass === 'truncated'
    ? STREAM_RESUME_PROMPTS.truncated
    : finishClass === 'paused'
      ? STREAM_RESUME_PROMPTS.paused
      : finishClass === 'incomplete'
        ? STREAM_RESUME_PROMPTS.incomplete(incompleteTool)
        : STREAM_RESUME_PROMPTS.broken
}

/**
 * Why this round ended. A wire-level interruption keeps its own name so a
 * later "the agent went quiet" is diagnosable from the ledger; a normal
 * provider end (`end_turn` / `stop` / `completed`) is `end_turn`, and
 * `no_tool_calls` remains the fallback for a gateway that sent no finish
 * item at all.
 */
export function wireEndReason(
  finishClass: ReturnType<typeof classifyLlmFinish>,
): TurnEndReason | undefined {
  return finishClass === 'truncated'
    ? 'truncated'
    : finishClass === 'paused'
      ? 'paused'
      : finishClass === 'broken'
        ? 'stream_broken'
        : finishClass === 'blocked'
          ? 'blocked'
          : finishClass === 'incomplete'
            ? 'incomplete_tool_call'
            : undefined
}

export function roundEndReason(input: {
  calls: number
  wireReason: TurnEndReason | undefined
  continuation: ContinuationDecision
  queued: boolean
  hasFinish: boolean
}): TurnEndReason {
  if (input.calls > 0) return 'tool_calls'
  if (input.wireReason) return input.wireReason
  if (input.continuation.inject) return 'continuation'
  if (input.queued) return 'queued'
  if (input.continuation.continue) return 'continue'
  return input.hasFinish ? 'end_turn' : 'no_tool_calls'
}
