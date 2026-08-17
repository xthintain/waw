import type { LlmReasoningEffort, LlmWireFormat } from './types'

export interface ModelConfigDefaults {
  contextTokens: number
  compressThresholdTokens: number
  supportedReasoningEfforts: LlmReasoningEffort[]
  defaultReasoningEffort: LlmReasoningEffort
}

const ALL_REASONING: LlmReasoningEffort[] = ['off', 'low', 'medium', 'high']
const NO_REASONING: LlmReasoningEffort[] = ['off']

function clampThreshold(context: number, ratio = 0.78): number {
  return Math.floor(context * ratio)
}

/** 按 preset / 上游 modelId / wire 推断模型默认配置 */
export function inferModelConfigDefaults(input: {
  presetId?: string
  modelId: string
  wireFormat?: LlmWireFormat
}): ModelConfigDefaults {
  const id = input.modelId.toLowerCase()
  const preset = input.presetId?.toLowerCase() ?? ''

  // OpenAI o-series / reasoning models
  if (/^o[134](-|$)/.test(id) || id.includes('gpt-5') || id.includes('reasoning')) {
    const ctx = 200_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: ALL_REASONING,
      defaultReasoningEffort: id.includes('mini') ? 'low' : 'medium',
    }
  }

  // DeepSeek reasoner / R1
  if (id.includes('deepseek-reasoner') || (id.includes('deepseek') && id.includes('r1'))) {
    const ctx = 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
      defaultReasoningEffort: 'medium',
    }
  }

  // DeepSeek Flash / Chat / V3/V4（非 reasoner）：默认关思考，避免 SGLang/兼容口默认开思考拖慢首包
  if (
    id.includes('deepseek') &&
    (id.includes('flash') || id.includes('chat') || /v[34]/.test(id))
  ) {
    const ctx = 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: ALL_REASONING,
      defaultReasoningEffort: 'off',
    }
  }

  // vLLM / SGLang 自托管：默认关思考
  if (preset.includes('vllm') || preset.includes('sglang')) {
    const ctx = 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: ALL_REASONING,
      defaultReasoningEffort: 'off',
    }
  }

  // Anthropic Claude (extended thinking via wire)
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
      supportedReasoningEfforts: ALL_REASONING,
      defaultReasoningEffort: id.includes('haiku') ? 'low' : 'medium',
    }
  }

  // Gemini
  if (preset.includes('gemini') || id.includes('gemini')) {
    const ctx = 1_000_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx, 0.85),
      supportedReasoningEfforts: ALL_REASONING,
      defaultReasoningEffort: 'low',
    }
  }

  // xAI Grok
  if (preset.includes('grok') || id.includes('grok')) {
    const ctx = 131_072
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: ALL_REASONING,
      defaultReasoningEffort: 'medium',
    }
  }

  // Generic OpenAI chat
  if (preset.includes('openai') || id.includes('gpt-4')) {
    const ctx = 128_000
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: id.includes('gpt-4o') ? ALL_REASONING : NO_REASONING,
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
