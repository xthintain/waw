import { REASONING_EFFORTS } from './reasoning'
import type { ReasoningDialect, ReasoningEffort, WireFormat } from './types'
import { lookupContextTokens } from './context-db'

export type ModelConfigDefaults = {
  contextTokens: number
  compressThresholdTokens: number
  maxOutputTokens: number
  reasoningEnabled: boolean
  reasoningDialect: ReasoningDialect
  supportedReasoningEfforts: ReasoningEffort[]
  defaultReasoningEffort: ReasoningEffort
}

/** 桌面默认：上下文 500k；压缩阈值按窗口 85% 推导（与 TUI / web agent 一致） */
export const DEFAULT_CONTEXT_TOKENS = 500_000
export const DEFAULT_COMPRESS_THRESHOLD_TOKENS = Math.floor(DEFAULT_CONTEXT_TOKENS * 0.85)
/** DeepSeek：非思考 8k；思考模式默认 64k（max 档 128k）→ 取思考默认 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 65_536

const ALL: ReasoningEffort[] = [...REASONING_EFFORTS]
/** DeepSeek wire subset — not a UI hardcode; vendor-supported levels only. */
const DEEPSEEK: ReasoningEffort[] = ['off', 'none', 'low', 'high', 'max']
const OPENAI: ReasoningEffort[] = [...REASONING_EFFORTS]
/** Claude budget-token subset. */
const CLAUDE: ReasoningEffort[] = ['off', 'low', 'medium', 'high']
const NONE: ReasoningEffort[] = ['off']

function base(
  partial: Partial<ModelConfigDefaults> &
    Pick<
      ModelConfigDefaults,
      | 'supportedReasoningEfforts'
      | 'defaultReasoningEffort'
      | 'reasoningEnabled'
      | 'reasoningDialect'
    >,
): ModelConfigDefaults {
  const contextTokens = partial.contextTokens ?? DEFAULT_CONTEXT_TOKENS
  return {
    contextTokens,
    compressThresholdTokens: Math.floor(contextTokens * 0.85),
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    ...partial,
  }
}

/** 精简自 packages/llm-compat inferModelConfigDefaults + 桌面默认覆盖 */
export function inferModelConfigDefaults(input: {
  presetId?: string
  modelId: string
  wireFormat?: WireFormat
}): ModelConfigDefaults {
  const id = input.modelId.toLowerCase()
  const preset = input.presetId?.toLowerCase() ?? ''
  // The context window is a per-model-name fact (context-db), not the 500k
  // shell default. The default stays as the fallback for unknown names; a
  // `[1M]` tag or a known family name wins over it.
  const contextFallback = DEFAULT_CONTEXT_TOKENS
  const ctx = lookupContextTokens(input.modelId, contextFallback)

  if (/^o[134](-|$)/.test(id) || id.includes('gpt-5') || id.includes('reasoning')) {
    return base({
      contextTokens: ctx,
      reasoningEnabled: true,
      reasoningDialect: 'openai_responses',
      supportedReasoningEfforts: OPENAI,
      defaultReasoningEffort: id.includes('mini') ? 'low' : 'medium',
    })
  }

  if (id.includes('deepseek') || preset.includes('deepseek') || preset.includes('siliconflow')) {
    return base({
      contextTokens: ctx,
      reasoningEnabled: true,
      reasoningDialect:
        input.wireFormat === 'anthropic_messages' ? 'anthropic_deepseek' : 'openai_chat_deepseek',
      supportedReasoningEfforts: DEEPSEEK,
      defaultReasoningEffort: 'high',
    })
  }

  if (preset.includes('vllm') || preset.includes('sglang')) {
    return base({
      contextTokens: ctx,
      reasoningEnabled: true,
      reasoningDialect: 'openai_chat_sglang',
      supportedReasoningEfforts: ALL,
      defaultReasoningEffort: 'medium',
    })
  }

  if (
    preset.includes('claude') ||
    preset.includes('anthropic') ||
    id.includes('claude') ||
    id.includes('glm') ||
    id.includes('minimax') ||
    input.wireFormat === 'anthropic_messages'
  ) {
    return base({
      contextTokens: ctx,
      reasoningEnabled: true,
      reasoningDialect: 'anthropic_claude',
      supportedReasoningEfforts: CLAUDE,
      defaultReasoningEffort: id.includes('haiku') ? 'low' : 'medium',
    })
  }

  if (preset.includes('openai') || id.includes('gpt-4') || id.includes('gpt-')) {
    return base({
      contextTokens: ctx,
      reasoningEnabled: id.includes('gpt-4o') || id.includes('gpt-5'),
      reasoningDialect: 'openai_chat',
      supportedReasoningEfforts: OPENAI,
      defaultReasoningEffort: 'medium',
    })
  }

  return base({
    contextTokens: ctx,
    reasoningEnabled: false,
    reasoningDialect: 'auto',
    supportedReasoningEfforts: NONE,
    defaultReasoningEffort: 'off',
  })
}
