import type {
  LlmModelEntry,
  LlmProviderPresetDto,
  LlmReasoningEffort,
  LlmWireFormat,
} from '@waw/shared-types'

export const WIRE_OPTIONS: { value: LlmWireFormat; label: string }[] = [
  { value: 'openai_chat', label: 'OpenAI Chat' },
  { value: 'anthropic_messages', label: 'Anthropic' },
  { value: 'openai_responses', label: 'Responses' },
  { value: 'gemini_native', label: 'Gemini' },
]

export const WIRE_BADGE: Record<string, string> = {
  openai_chat: 'Chat',
  anthropic_messages: 'Anthropic',
  openai_responses: 'Responses',
  gemini_native: 'Gemini',
}

export const REASONING_OPTIONS: { value: LlmReasoningEffort; label: string }[] = [
  { value: 'off', label: 'off' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
]

export function presetVisual(
  presets: LlmProviderPresetDto[],
  presetId?: string,
  fallbackName?: string,
): { icon?: string; iconColor?: string; name: string } {
  const preset = presetId ? presets.find((p) => p.id === presetId) : undefined
  return {
    icon: preset?.icon,
    iconColor: preset?.iconColor,
    name: preset?.name ?? fallbackName ?? '',
  }
}

export function formatTokens(n?: number): string {
  if (n == null || !Number.isFinite(n)) return '未配置'
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`
  return `${Math.round(n / 1000)}k`
}

export function formatModelMeta(model: LlmModelEntry): string {
  const ctx = formatTokens(model.contextTokens)
  const compress = formatTokens(model.compressThresholdTokens)
  const reasoning =
    REASONING_OPTIONS.find((o) => o.value === model.defaultReasoningEffort)?.label ??
    model.defaultReasoningEffort ??
    '未配置'
  if (ctx === '未配置' && compress === '未配置') {
    return `上下文未配置 · 推理 ${reasoning}`
  }
  return `${ctx} ctx · 压缩 ${compress} · 推理 ${reasoning}`
}

export type AddTab = 'preset' | 'custom'
