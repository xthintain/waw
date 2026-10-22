/**
 * 统一推理强度 → 各 LLM wire / 供应商方言请求字段。
 *
 * UI：off | low | medium | high | xhigh | max
 * 上游字段因接口而异，见 inferReasoningDialect / applyReasoningToBody。
 */
import type { LlmReasoningEffort, LlmWireFormat } from './types'

export type { LlmReasoningEffort }

/** 推理参数方言（同 wire 下不同厂商字段不同） */
export type ReasoningDialect =
  | 'openai_chat' // OpenAI Chat：reasoning_effort
  | 'openai_chat_deepseek' // 官方 DeepSeek Chat：thinking + reasoning_effort
  | 'openai_chat_sglang' // SGLang / 内网 OpenAI 兼容：chat_template_kwargs.thinking
  | 'openai_responses' // OpenAI Responses：reasoning.{effort,summary}
  | 'anthropic_claude' // Claude：thinking.budget_tokens
  | 'anthropic_deepseek' // DeepSeek Anthropic：output_config.effort + thinking
  | 'gemini_native' // Gemini：generationConfig.thinkingConfig
  | 'noop'

export interface ReasoningApplyContext {
  wireFormat: LlmWireFormat
  baseUrl?: string
  model?: string
  /** Hub 预设 id（sglang / vllm 等）；优先于 host 启发 */
  presetId?: string
}

const BUDGET: Partial<Record<LlmReasoningEffort, number>> = {
  minimal: 512,
  low: 1024,
  medium: 8192,
  high: 32768,
  xhigh: 65536,
  max: 128000,
}

function hostOf(baseUrl?: string): string {
  return (baseUrl ?? '').toLowerCase()
}

/** 仅官方 DeepSeek / 明确托管口（按 host），模型名带 deepseek 不算官方 */
function isOfficialDeepSeekHost(baseUrl?: string): boolean {
  const h = hostOf(baseUrl)
  return h.includes('deepseek.com') || h.includes('siliconflow.cn') || h.includes('siliconflow.com')
}

/** 内网 IP / localhost / 显式 sglang|vllm → 自托管 OpenAI 兼容方言 */
export function isLocalOrPrivateLlmHost(baseUrl?: string): boolean {
  if (!baseUrl?.trim()) return false
  const raw = baseUrl.trim().toLowerCase()
  if (raw.includes('sglang') || raw.includes('vllm')) return true
  try {
    const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`
    const u = new URL(withProto)
    const h = u.hostname.toLowerCase()
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0') return true
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
    if (!m) return false
    const a = Number(m[1])
    const b = Number(m[2])
    if (a === 10) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    return false
  } catch {
    return false
  }
}

/** 自托管 OpenAI 兼容栈（SGLang / vLLM 等） */
export function isSelfHostedChatPreset(presetId?: string): boolean {
  const p = (presetId ?? '').toLowerCase()
  return p === 'sglang' || p === 'vllm' || p.includes('sglang') || p.includes('vllm')
}

/** 由 wire + preset/baseUrl/model 推断推理方言 */
export function inferReasoningDialect(ctx: ReasoningApplyContext): ReasoningDialect {
  switch (ctx.wireFormat) {
    case 'openai_responses':
      return 'openai_responses'
    case 'openai_chat':
      if (isSelfHostedChatPreset(ctx.presetId) || isLocalOrPrivateLlmHost(ctx.baseUrl)) {
        return 'openai_chat_sglang'
      }
      if (isOfficialDeepSeekHost(ctx.baseUrl)) return 'openai_chat_deepseek'
      return 'openai_chat'
    case 'anthropic_messages':
      return isOfficialDeepSeekHost(ctx.baseUrl) ? 'anthropic_deepseek' : 'anthropic_claude'
    case 'gemini_native':
      return 'gemini_native'
    default:
      return 'noop'
  }
}

function openaiModelId(model?: string): string {
  return (model ?? '').toLowerCase()
}

/** GPT-5.5 / 5.6 家族 API 顶档是 max。 */
function openaiAcceptsMax(model?: string): boolean {
  const id = openaiModelId(model)
  return /gpt-5\.6|5\.6-sol|\bsol\b|terra|luna|gpt-5\.[2-9]|gpt-5\.5/.test(id)
}

/** GPT-5.1+ / Codex / Grok 4.6 支持 xhigh。 */
function openaiAcceptsXhigh(model?: string): boolean {
  if (openaiAcceptsMax(model)) return true
  const id = openaiModelId(model)
  return /gpt-5\.[1-9]|codex-max|gpt-5\.5|grok-4\.6|grok-4\.20/.test(id)
}

function isGrokModel(model?: string): boolean {
  return openaiModelId(model).includes('grok')
}

/**
 * OpenAI Chat / Responses：`none|minimal|low|medium|high|xhigh|max`（按模型）。
 * off → 关闭（Chat 省略字段；Responses 用 none）。
 */
export function mapOpenAiEffort(
  effort: LlmReasoningEffort,
  model?: string,
): 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null {
  if (effort === 'off') return isGrokModel(model) ? 'low' : null
  if (effort === 'max') {
    if (openaiAcceptsMax(model)) return 'max'
    return openaiAcceptsXhigh(model) ? 'xhigh' : 'high'
  }
  if (effort === 'xhigh') return openaiAcceptsXhigh(model) ? 'xhigh' : 'high'
  return effort
}

/** DeepSeek effort：none/off→null；minimal/low→low；medium/high→high；xhigh/max→max */
export function mapDeepSeekEffort(effort: LlmReasoningEffort): 'low' | 'high' | 'max' | null {
  if (effort === 'off' || effort === 'none') return null
  if (effort === 'low' || effort === 'minimal') return 'low'
  if (effort === 'max' || effort === 'xhigh') return 'max'
  return 'high'
}

/** Gemini thinkingLevel：low/medium/high；更高档落到 high。 */
export function mapGeminiThinking(effort: LlmReasoningEffort): {
  thinkingBudget?: number
  thinkingLevel?: string
} {
  if (effort === 'off') return { thinkingBudget: 0 }
  if (effort === 'low') return { thinkingLevel: 'low', thinkingBudget: BUDGET.low }
  if (effort === 'medium') return { thinkingLevel: 'medium', thinkingBudget: BUDGET.medium }
  return { thinkingLevel: 'high', thinkingBudget: BUDGET[effort] ?? BUDGET.high }
}

/**
 * 将统一 effort 写入请求体。
 * @param effort undefined = 不改 body；off = 尽量显式关闭（必须原样下发，不可丢弃）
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
      ? {
          wireFormat: wireFormatOrCtx,
          baseUrl: maybeCtx?.baseUrl,
          model: maybeCtx?.model,
          presetId: maybeCtx?.presetId,
        }
      : wireFormatOrCtx

  const dialect = inferReasoningDialect(ctx)
  applyReasoningDialect(dialect, body, effort, ctx.model)
}

/** 按已解析方言写入（便于单测） */
export function applyReasoningDialect(
  dialect: ReasoningDialect,
  body: Record<string, unknown>,
  effort: LlmReasoningEffort,
  model?: string,
): void {
  switch (dialect) {
    case 'openai_chat':
      applyOpenAiChat(body, effort, model)
      break
    case 'openai_chat_deepseek':
      applyOpenAiChatDeepSeek(body, effort)
      break
    case 'openai_chat_sglang':
      applyOpenAiChatSglang(body, effort, model ?? String(body.model ?? ''))
      break
    case 'openai_responses':
      applyOpenAiResponses(body, effort, model)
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

function applyOpenAiChat(
  body: Record<string, unknown>,
  effort: LlmReasoningEffort,
  model?: string,
): void {
  const mapped = mapOpenAiEffort(effort, model)
  if (!mapped || mapped === 'none') {
    delete body.reasoning_effort
    delete body.thinking
    return
  }
  body.reasoning_effort = mapped
}

function applyOpenAiChatDeepSeek(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  if (effort === 'off' || effort === 'none') {
    body.thinking = { type: 'disabled' }
    delete body.reasoning_effort
    return
  }
  body.thinking = { type: 'enabled' }
  body.reasoning_effort = mapDeepSeekEffort(effort) ?? 'high'
}

function applyOpenAiChatSglang(
  body: Record<string, unknown>,
  effort: LlmReasoningEffort,
  model: string,
): void {
  const enabled = effort !== 'off' && effort !== 'none'
  const prev = (body.chat_template_kwargs as Record<string, unknown> | undefined) ?? {}
  const id = model.toLowerCase()
  const kwargs: Record<string, unknown> = { ...prev }
  if (id.includes('qwen')) {
    kwargs.enable_thinking = enabled
    delete kwargs.thinking
  } else {
    kwargs.thinking = enabled
    delete kwargs.enable_thinking
  }
  body.chat_template_kwargs = kwargs
  delete body.thinking
  delete body.reasoning_effort
}

function applyOpenAiResponses(
  body: Record<string, unknown>,
  effort: LlmReasoningEffort,
  model?: string,
): void {
  const mapped = mapOpenAiEffort(effort, model)
  if (!mapped) {
    body.reasoning = { effort: 'none' }
    return
  }
  body.reasoning = { effort: mapped, summary: 'auto' }
}

function applyAnthropicClaude(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  if (effort === 'off' || effort === 'none') {
    delete body.thinking
    delete body.output_config
    return
  }
  body.thinking = {
    type: 'enabled',
    budget_tokens: BUDGET[effort] ?? BUDGET.medium,
  }
  if (effort === 'xhigh' || effort === 'max') {
    body.output_config = {
      ...((body.output_config as Record<string, unknown> | undefined) ?? {}),
      effort,
    }
  }
  delete body.temperature
}

function applyAnthropicDeepSeek(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  const mapped = mapDeepSeekEffort(effort)
  if (!mapped) {
    body.thinking = { type: 'disabled' }
    delete body.output_config
    return
  }
  const budget = mapped === 'low' ? BUDGET.low : mapped === 'high' ? BUDGET.medium : BUDGET.max
  body.thinking = { type: 'enabled', budget_tokens: budget }
  body.output_config = {
    ...((body.output_config as Record<string, unknown> | undefined) ?? {}),
    effort: mapped,
  }
}

function applyGemini(body: Record<string, unknown>, effort: LlmReasoningEffort): void {
  const mapped = mapGeminiThinking(effort)
  const generationConfig = {
    ...((body.generationConfig as Record<string, unknown> | undefined) ?? {}),
  }
  const thinkingConfig: Record<string, unknown> = {
    includeThoughts: effort !== 'off',
  }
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
    notes: 'OpenAI API：none/low/medium/high/xhigh/max（按模型）；off 省略字段',
  },
  openai_chat_deepseek: {
    enable: 'thinking.type=enabled|disabled',
    effortField: 'reasoning_effort (low|high|max)',
    notes: '仅 deepseek.com / siliconflow；medium/xhigh→high',
  },
  openai_chat_sglang: {
    enable: 'chat_template_kwargs.thinking | enable_thinking（按模型二选一）',
    effortField: 'chat_template_kwargs (bool)',
    notes: 'DeepSeek→thinking；Qwen→enable_thinking；档位只区分 off / 开',
  },
  openai_responses: {
    enable: 'reasoning.effort=none 关闭',
    effortField: 'reasoning.{effort,summary}',
    notes: 'summary:auto 才会流式 reasoning_summary_text.delta',
  },
  anthropic_claude: {
    enable: 'thinking.type=enabled',
    effortField: 'thinking.budget_tokens + 高档 output_config.effort',
    notes: 'low–high 用 budget；xhigh/max 另写 effort（Claude 5 / 4.6+）',
  },
  anthropic_deepseek: {
    enable: 'thinking.type=enabled|disabled',
    effortField: 'output_config.effort (+ budget_tokens)',
    notes: 'DeepSeek Anthropic 兼容口（官方 host）',
  },
  gemini_native: {
    enable: 'thinkingConfig.includeThoughts',
    effortField: 'thinkingLevel / thinkingBudget',
    notes: 'Gemini 3：low/medium/high；更高档落到 high',
  },
  noop: {
    enable: '-',
    effortField: '-',
    notes: '未知 wire，跳过',
  },
}
