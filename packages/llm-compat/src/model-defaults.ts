import type { LlmReasoningEffort, LlmWireFormat } from './types'

export interface ModelConfigDefaults {
  contextTokens: number
  compressThresholdTokens: number
  supportedReasoningEfforts: LlmReasoningEffort[]
  defaultReasoningEffort: LlmReasoningEffort
}

const CORE: LlmReasoningEffort[] = ['off', 'low', 'medium', 'high']
const DEEPSEEK: LlmReasoningEffort[] = ['off', 'low', 'medium', 'high', 'max']
const CLAUDE: LlmReasoningEffort[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
const OPENAI_EXTENDED: LlmReasoningEffort[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
const OPENAI_FULL: LlmReasoningEffort[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
const GROK_XHIGH: LlmReasoningEffort[] = ['off', 'low', 'medium', 'high', 'xhigh']
const NO_REASONING: LlmReasoningEffort[] = ['off']

function clampThreshold(context: number, ratio = 0.78): number {
  return Math.floor(context * ratio)
}

function openaiReasoningLadder(id: string): LlmReasoningEffort[] {
  if (/gpt-5\.6|5\.6-sol|\bsol\b|terra|luna/.test(id)) return OPENAI_FULL
  if (/gpt-5\.[1-9]|codex-max|gpt-5\.5/.test(id)) return OPENAI_EXTENDED
  if (id.includes('gpt-5')) return CORE
  return CORE
}

/** 按 preset / 上游 modelId / wire 推断模型默认配置 */
export function inferModelConfigDefaults(input: {
  presetId?: string
  modelId: string
  wireFormat?: LlmWireFormat
}): ModelConfigDefaults {
  const id = input.modelId.toLowerCase()
  const preset = input.presetId?.toLowerCase() ?? ''

  if (/^o[134](-|$)/.test(id) || id.includes('gpt-5') || id.includes('reasoning')) {
    const ctx = 200_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: openaiReasoningLadder(id),
      defaultReasoningEffort: id.includes('mini') ? 'low' : 'medium',
    }
  }

  if (id.includes('deepseek-reasoner') || (id.includes('deepseek') && id.includes('r1'))) {
    const ctx = 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: DEEPSEEK,
      defaultReasoningEffort: 'medium',
    }
  }

  if (
    id.includes('deepseek') &&
    (id.includes('flash') || id.includes('chat') || /v[34]/.test(id))
  ) {
    const ctx = 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: DEEPSEEK,
      defaultReasoningEffort: 'medium',
    }
  }

  if (preset.includes('vllm') || preset.includes('sglang')) {
    const ctx = 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: CORE,
      defaultReasoningEffort: 'medium',
    }
  }

  if (
    preset.includes('anthropic') ||
    preset.includes('claude') ||
    id.includes('claude') ||
    input.wireFormat === 'anthropic_messages'
  ) {
    const ctx = id.includes('opus') ? 200_000 : 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: CLAUDE,
      defaultReasoningEffort: id.includes('haiku') ? 'low' : 'medium',
    }
  }

  if (preset.includes('gemini') || id.includes('gemini')) {
    const ctx = 1_000_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx, 0.85),
      supportedReasoningEfforts: CORE,
      defaultReasoningEffort: 'low',
    }
  }

  if (preset.includes('grok') || id.includes('grok')) {
    const ctx = 131_072
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: /grok-4\.6|grok-4\.20/.test(id) ? GROK_XHIGH : CORE,
      defaultReasoningEffort: 'medium',
    }
  }

  if (preset.includes('openai') || id.includes('gpt-4')) {
    const ctx = 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: id.includes('gpt-4o') ? CORE : NO_REASONING,
      defaultReasoningEffort: 'off',
    }
  }

  const ctx = 128_000
  return {
    contextTokens: ctx,
    compressThresholdTokens: clampThreshold(ctx),
    supportedReasoningEfforts: NO_REASONING,
    defaultReasoningEffort: 'off',
  }
}
