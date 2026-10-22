import type { ReasoningDialect, ReasoningEffort } from './types'

export const REASONING_DIALECT_OPTIONS: { value: ReasoningDialect; label: string; note: string }[] =
  [
    { value: 'auto', label: '自动', note: '按协议与 Base URL 推断' },
    {
      value: 'openai_chat',
      label: 'OpenAI Chat',
      note: 'reasoning_effort：none|minimal|low|medium|high|xhigh|max',
    },
    {
      value: 'openai_chat_deepseek',
      label: 'DeepSeek Chat',
      note: 'thinking + reasoning_effort：none|low|high|max',
    },
    {
      value: 'openai_chat_sglang',
      label: 'SGLang / 自托管',
      note: 'chat_template_kwargs.thinking / enable_thinking',
    },
    {
      value: 'openai_responses',
      label: 'OpenAI Responses',
      note: 'reasoning.effort：none|minimal|low|medium|high|xhigh|max',
    },
    {
      value: 'anthropic_claude',
      label: 'Claude',
      note: 'thinking.budget_tokens（按档映射 token 预算）',
    },
    {
      value: 'anthropic_deepseek',
      label: 'DeepSeek Anthropic',
      note: 'output_config.effort：none|low|high|max',
    },
    { value: 'noop', label: '不映射', note: '不传推理参数' },
  ]

export type MappableEffort = Exclude<ReasoningEffort, 'off' | 'none'>

/** 各方言下 UI 强度 → 上游默认取值（可被模型自定义覆盖）。 */
export function defaultEffortWireValues(
  dialect: ReasoningDialect,
): Partial<Record<MappableEffort, string>> {
  switch (dialect) {
    case 'openai_chat_deepseek':
    case 'anthropic_deepseek':
      return { low: 'low', medium: 'high', high: 'high', xhigh: 'max', max: 'max', minimal: 'low' }
    case 'anthropic_claude':
      return {
        low: '1024',
        medium: '8192',
        high: '32768',
        minimal: '1024',
        xhigh: '65536',
        max: '128000',
      }
    case 'openai_chat_sglang':
      return {
        minimal: 'thinking',
        low: 'thinking',
        medium: 'thinking',
        high: 'thinking',
        xhigh: 'thinking',
        max: 'thinking',
      }
    case 'noop':
      return {}
    case 'auto':
    case 'openai_chat':
    case 'openai_responses':
    default:
      return {
        minimal: 'minimal',
        low: 'low',
        medium: 'medium',
        high: 'high',
        xhigh: 'xhigh',
        max: 'max',
      }
  }
}

export function resolveEffortWireValue(
  dialect: ReasoningDialect,
  effort: MappableEffort,
  override?: Partial<Record<MappableEffort, string>>,
): string {
  const custom = override?.[effort]?.trim()
  if (custom) return custom
  return defaultEffortWireValues(dialect)[effort] ?? effort
}

export const MAPPABLE_EFFORTS: MappableEffort[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

/**
 * Canonical Hub / TUI / settings effort set (single source of truth).
 * Same as `@waw/llm-compat` `LlmReasoningEffort` — no collapsing.
 */
export const REASONING_EFFORTS = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly ReasoningEffort[]

/** @deprecated Prefer REASONING_EFFORTS — kept as alias for call sites. */
export const TUI_REASONING_LEVELS = REASONING_EFFORTS

export type TuiReasoning = (typeof REASONING_EFFORTS)[number]

export const REASONING_EFFORT_SET: ReadonlySet<string> = new Set(REASONING_EFFORTS)

/** Slash / help usage fragment: `off|none|…|max`. */
export const REASONING_EFFORT_USAGE = REASONING_EFFORTS.join('|')

export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  off: '关',
  none: 'none',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
}

/** UI option list derived from the canonical set (settings / model config). */
export const REASONING_OPTIONS = REASONING_EFFORTS.map((value) => ({
  value,
  label: REASONING_EFFORT_LABELS[value],
}))

export function isReasoningEffort(raw: string | undefined | null): raw is ReasoningEffort {
  return typeof raw === 'string' && REASONING_EFFORT_SET.has(raw.toLowerCase())
}

/** @deprecated Prefer isReasoningEffort. */
export const isTuiReasoning = isReasoningEffort

/** Normalize Hub / app-settings / host metrics onto a known effort. */
export function toReasoningEffort(raw: string | undefined | null): ReasoningEffort {
  const v = (raw ?? 'off').toLowerCase()
  if (REASONING_EFFORT_SET.has(v)) return v as ReasoningEffort
  return 'medium'
}

/** @deprecated Prefer toReasoningEffort. */
export const toTuiReasoning = toReasoningEffort

export function reasoningEffortLabel(effort: string | undefined | null): string {
  if (!effort) return REASONING_EFFORT_LABELS.medium
  return REASONING_EFFORT_LABELS[effort as ReasoningEffort] ?? effort
}
