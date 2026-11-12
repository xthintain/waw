import type { LlmReasoningEffort, LlmWireFormat } from './types'
import { lookupContextTokens, stripAliasPrefix } from './context-db'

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
  // Family detection reads the REAL model name: a cc-switch alias like
  // `ccs-claude-workbuddy--grok-4.7` contains "claude" but is a Grok model, and
  // matching the raw id handed it the Claude reasoning ladder. The context
  // window already strips the prefix (context-db); the ladder must agree.
  const id = stripAliasPrefix(input.modelId).toLowerCase()
  const preset = input.presetId?.toLowerCase() ?? ''
  // The context window is a per-model-name fact (context-db), not a family
  // guess. `[1M]`-tagged rows and `-1m`/`2m` tier markers rank above these
  // family branches; each branch keeps its ladder only.
  const ctx = lookupContextTokens(input.modelId, 128_000)

  if (/^o[134](-|$)/.test(id) || id.includes('gpt-5') || id.includes('reasoning')) {
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: openaiReasoningLadder(id),
      defaultReasoningEffort: id.includes('mini') ? 'low' : 'medium',
    }
  }

  if (id.includes('deepseek-reasoner') || (id.includes('deepseek') && id.includes('r1'))) {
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
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: DEEPSEEK,
      defaultReasoningEffort: 'medium',
    }
  }

  if (preset.includes('vllm') || preset.includes('sglang')) {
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
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: CLAUDE,
      defaultReasoningEffort: id.includes('haiku') ? 'low' : 'medium',
    }
  }

  if (preset.includes('gemini') || id.includes('gemini')) {
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx, 0.85),
      supportedReasoningEfforts: CORE,
      defaultReasoningEffort: 'low',
    }
  }

  if (preset.includes('grok') || id.includes('grok')) {
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: /grok-4\.6|grok-4\.20/.test(id) ? GROK_XHIGH : CORE,
      defaultReasoningEffort: 'medium',
    }
  }

  if (preset.includes('openai') || id.includes('gpt-4')) {
    return {
      contextTokens: ctx,
      compressThresholdTokens: clampThreshold(ctx),
      supportedReasoningEfforts: id.includes('gpt-4o') ? CORE : NO_REASONING,
      defaultReasoningEffort: 'off',
    }
  }

  return {
    contextTokens: ctx,
    compressThresholdTokens: clampThreshold(ctx),
    supportedReasoningEfforts: NO_REASONING,
    defaultReasoningEffort: 'off',
  }
}
