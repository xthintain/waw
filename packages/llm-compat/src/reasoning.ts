/**
 * 统一推理强度 → 各 LLM wire / 供应商方言请求字段。
 *
 * UI 侧统一用 LlmReasoningEffort: off | low | medium | high
 * 上游字段因接口而异，见 inferReasoningDialect / applyReasoningToBody。
 */
import type { LlmReasoningEffort, LlmWireFormat } from './types'

export type { LlmReasoningEffort }

/** 推理参数方言（同 wire 下不同厂商字段不同） */
export type ReasoningDialect =
  | 'openai_chat' // OpenAI Chat：reasoning_effort
  | 'openai_chat_deepseek' // DeepSeek Chat：thinking + reasoning_effort
  | 'openai_responses' // OpenAI Responses：reasoning.{effort,summary}
  | 'anthropic_claude' // Claude：thinking.budget_tokens
  | 'anthropic_deepseek' // DeepSeek Anthropic：output_config.effort + thinking
  | 'gemini_native' // Gemini：generationConfig.thinkingConfig
  | 'noop'

export interface ReasoningApplyContext {
  wireFormat: LlmWireFormat
  baseUrl?: string
  model?: string
}

const BUDGET: Record<Exclude<LlmReasoningEffort, 'off'>, number> = {
  low: 1024,
  medium: 8192,
  high: 32768,
}

function hostOf(baseUrl?: string): string {
  return (baseUrl ?? '').toLowerCase()
}

function modelOf(model?: string): string {
  return (model ?? '').toLowerCase()
}

function isDeepSeek(ctx: ReasoningApplyContext): boolean {
  const h = hostOf(ctx.baseUrl)
  const m = modelOf(ctx.model)
  return h.includes('deepseek') || m.includes('deepseek')
}

/** DeepSeek effort：medium→high，high→max；off→null */
export function mapDeepSeekEffort(effort: LlmReasoningEffort): 'low' | 'high' | 'max' | null {
  if (effort === 'off') return null
  if (effort === 'low') return 'low'
  if (effort === 'high') return 'max'
  return 'high'
}

/** Gemini thinkingLevel / thinkingBudget */
export function mapGeminiThinking(effort: LlmReasoningEffort): {
  thinkingBudget?: number
  thinkingLevel?: string
} {
  if (effort === 'off') return { thinkingBudget: 0 }
  if (effort === 'low') return { thinkingLevel: 'low', thinkingBudget: BUDGET.low }
  if (effort === 'medium') return { thinkingLevel: 'medium', thinkingBudget: BUDGET.medium }
  return { thinkingLevel: 'high', thinkingBudget: BUDGET.high }
}

/** 由 wire + baseUrl/model 推断推理方言 */
export function inferReasoningDialect(ctx: ReasoningApplyContext): ReasoningDialect {
  switch (ctx.wireFormat) {
    case 'openai_responses':
      return 'openai_responses'
    case 'openai_chat':
      return isDeepSeek(ctx) ? 'openai_chat_deepseek' : 'openai_chat'
    case 'anthropic_messages':
      return isDeepSeek(ctx) ? 'anthropic_deepseek' : 'anthropic_claude'
    case 'gemini_native':
      return 'gemini_native'
    default:
      return 'noop'
  }
}

/**
 * 将统一 effort 写入请求体。
 * @param effort undefined = 不改 body；off = 尽量显式关闭
 */
export function applyReasoningToBody(
  wireFormatOrCtx: LlmWireFormat | ReasoningApplyContext,
  body: Record<string, unknown>,
  effort?: LlmReasoningEffort,
  maybeCtx?: Omit<ReasoningApplyContext, 'wireFormat'>,
): void {
  if (effort === undefined) return

  const ctx: ReasoningApplyContext =
    typeof wireFormatOrCtx === 'string'
      ? { wireFormat: wireFormatOrCtx, baseUrl: maybeCtx?.baseUrl, model: maybeCtx?.model }
      : wireFormatOrCtx

  const dialect = inferReasoningDialect(ctx)
  applyReasoningDialect(dialect, body, effort)
}

/** 按已解析方言写入（便于单测） */
export function applyReasoningDialect(
  dialect: ReasoningDialect,
  body: Record<string, unknown>,
  effort: LlmReasoningEffort,
): void {
  switch (dialect) {
    case 'openai_chat':
      applyOpenAiChat(body, effort)
      break
    case 'openai_chat_deepseek':
      applyOpenAiChatDeepSeek(body, effort)
      break
    case 'openai_responses':
      applyOpenAiResponses(body, effort)
      break
    case 'anthropic_claude':
      applyAnthropicClaude(body, effort)
      break
    case 'anthropic_deepseek':
      applyAnthropicDeepSeek(body, effort)
      break
    case 'gemini_native':
      applyGemini(body, effort)
      break
    case 'noop':
      break
  }
}

/** OpenAI Chat Completions（o-series / gpt-5）：仅 reasoning_effort */
function applyOpenAiChat(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  if (effort === 'off') {
    // 官方 Chat 无统一 disable 字段；不传即不强制推理
    delete body.reasoning_effort
    delete body.thinking
    return
  }
  body.reasoning_effort = effort
}

/**
 * DeepSeek OpenAI 兼容口：
 * thinking.enabled + reasoning_effort（medium 映射 high）
 */
function applyOpenAiChatDeepSeek(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  if (effort === 'off') {
    body.thinking = { type: 'disabled' }
    delete body.reasoning_effort
    return
  }
  body.thinking = { type: 'enabled' }
  body.reasoning_effort = mapDeepSeekEffort(effort) ?? 'high'
}

/** OpenAI Responses：reasoning.effort + summary（否则无流式思考摘要） */
function applyOpenAiResponses(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  if (effort === 'off') {
    body.reasoning = { effort: 'none' }
    return
  }
  body.reasoning = { effort, summary: 'auto' }
}

/** Claude Messages：thinking.budget_tokens；开启时去掉 temperature（上游要求） */
function applyAnthropicClaude(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  if (effort === 'off') {
    delete body.thinking
    return
  }
  body.thinking = {
    type: 'enabled',
    budget_tokens: BUDGET[effort],
  }
  // Claude extended thinking 与自定义 temperature 不兼容
  delete body.temperature
}

/**
 * DeepSeek Anthropic 兼容口：
 * output_config.effort + thinking（budget 作兜底）
 */
function applyAnthropicDeepSeek(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  const mapped = mapDeepSeekEffort(effort)
  if (!mapped) {
    body.thinking = { type: 'disabled' }
    delete body.output_config
    return
  }
  const budget = mapped === 'low' ? BUDGET.low : mapped === 'high' ? BUDGET.medium : BUDGET.high
  body.thinking = { type: 'enabled', budget_tokens: budget }
  body.output_config = {
    ...((body.output_config as Record<string, unknown> | undefined) ?? {}),
    effort: mapped,
  }
}

/** Gemini generateContent：thinkingConfig + includeThoughts */
function applyGemini(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  const mapped = mapGeminiThinking(effort)
  const generationConfig = {
    ...((body.generationConfig as Record<string, unknown> | undefined) ?? {}),
  }
  const thinkingConfig: Record<string, unknown> = {
    includeThoughts: effort !== 'off',
  }
  // Gemini 3 优先 thinkingLevel；2.5 用 thinkingBudget。两者都写由上游择一。
  if (mapped.thinkingLevel) thinkingConfig.thinkingLevel = mapped.thinkingLevel
  if (mapped.thinkingBudget !== undefined) thinkingConfig.thinkingBudget = mapped.thinkingBudget
  generationConfig.thinkingConfig = thinkingConfig
  body.generationConfig = generationConfig
}

/** 人类可读对照表（文档 / 调试） */
export const REASONING_PARAM_MATRIX: Record<
  ReasoningDialect,
  { enable: string; effortField: string; notes: string }
> = {
  openai_chat: {
    enable: '(implicit)',
    effortField: 'reasoning_effort',
    notes: 'OpenAI o-series / gpt-5 Chat Completions',
  },
  openai_chat_deepseek: {
    enable: 'thinking.type=enabled|disabled',
    effortField: 'reasoning_effort (low|high|max)',
    notes: 'DeepSeek V4 OpenAI 兼容；medium→high，high→max',
  },
  openai_responses: {
    enable: 'reasoning.effort=none 关闭',
    effortField: 'reasoning.{effort,summary}',
    notes: 'summary:auto 才会流式 reasoning_summary_text.delta',
  },
  anthropic_claude: {
    enable: 'thinking.type=enabled',
    effortField: 'thinking.budget_tokens',
    notes: '开启后删除 temperature',
  },
  anthropic_deepseek: {
    enable: 'thinking.type=enabled|disabled',
    effortField: 'output_config.effort (+ budget_tokens)',
    notes: 'DeepSeek Anthropic 兼容口',
  },
  gemini_native: {
    enable: 'thinkingConfig.includeThoughts',
    effortField: 'thinkingLevel / thinkingBudget',
    notes: '写在 generationConfig.thinkingConfig',
  },
  noop: {
    enable: '-',
    effortField: '-',
    notes: '未知 wire，跳过',
  },
}
