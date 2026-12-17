import type { LlmReasoningEffort } from './types'
import { inferReasoningDialect, type ReasoningApplyContext } from './reasoning'

/** thinking 关闭时的 tool loop / 结构化输出温度（不传上游会落到 1.0） */
export const TOOL_LOOP_TEMPERATURE = 0.2
/** thinking 开启：保持模型推荐分布，不要用 0 */
export const THINKING_TEMPERATURE = 1
export const THINKING_TOP_P = 0.95

function clampToolLoopTemp(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return TOOL_LOOP_TEMPERATURE
  return Math.min(TOOL_LOOP_TEMPERATURE, Math.max(0, value))
}

/**
 * 按是否开启 thinking 写入采样参数。
 * - thinking 开：temperature=1 + top_p=0.95（Claude extended thinking 除外，上游禁止 temperature）
 * - thinking 关：temperature 0–0.2，必须显式下发
 * - effort 未指定：不改 body
 */
export function applySamplingToBody(
  ctx: ReasoningApplyContext,
  body: Record<string, unknown>,
  opts: {
    effort?: LlmReasoningEffort
    temperature?: number
  },
): void {
  if (opts.effort === undefined) return
  const effectiveEffort = ctx.reasoningEnabled === false ? 'off' : opts.effort
  const thinkingOn = effectiveEffort !== 'off'
  if (thinkingOn) {
    if (inferReasoningDialect(ctx) === 'anthropic_claude') {
      delete body.temperature
      delete body.top_p
      return
    }
    body.temperature = THINKING_TEMPERATURE
    body.top_p = THINKING_TOP_P
    return
  }
  body.temperature = clampToolLoopTemp(opts.temperature)
  delete body.top_p
}
