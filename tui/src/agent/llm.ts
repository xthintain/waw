// 复制自 agent-service@8cce5c34 business/llm-provider.ts + cli/llm-from-env.ts（fork 合并）。
// 剪除：Nest 容器/LLM Hub 文件存储——配置改为 ~/.waw/tui/config.json + WAW_LLM_* env
// 逐项覆盖；hubModelId 去除（无 Hub）。
// 有 apiKey 时 provider 直接透传 @waw/llm-compat 的 streamWithProfile（纯数据 profile）；
// 无 key 返回 null，调用方降级 StubLlm（与 LlmHubService「无 profile 降级 stub」语义一致）。
import { randomUUID } from 'node:crypto'
import type { LlmReasoningEffort } from '@waw/shared-types'
import {
  streamWithProfile,
  type LlmAuthStrategy,
  type LlmProviderProfile,
  type LlmWireContext,
  type LlmWireFormat,
} from '@waw/llm-compat'
import type { OpenAiTool } from './tools/registry.js'

/** LLM 流式产出项：思考 / 文本 token / 工具调用。 */
export type LlmStreamItem =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_call'; tool: string; args: unknown; callId: string }

/** OpenAI / vLLM user content：字符串或 text + image_url 块。 */
export type LlmUserContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: string } }

export type LlmUserContent = string | LlmUserContentPart[]

export function llmUserText(content: LlmUserContent): string {
  if (typeof content === 'string') return content
  return content
    .filter((p): p is Extract<LlmUserContentPart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}

/** OpenAI tool_use 消息格式（user / assistant 含 tool_calls / tool 结果回喂）。 */
export type LlmMessage =
  | { role: 'user'; content: LlmUserContent }
  | {
      role: 'assistant'
      content?: string
      tool_calls?: Array<{
        id: string
        type?: 'function'
        function: { name: string; arguments: string }
      }>
    }
  | { role: 'tool'; tool_call_id: string; content: string }

export interface LlmStreamOptions {
  reasoningEffort?: LlmReasoningEffort
  /** 每轮 LLM 调用注入的系统提示（不写入会话 history） */
  systemPrompt?: string
}

export interface LlmProvider {
  /** 流式生成：逐项产出文本或工具调用决定；遵循 AbortSignal 支持中断。 */
  stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: OpenAiTool[],
    options?: LlmStreamOptions,
  ): AsyncIterable<LlmStreamItem>
}

/** ~/.waw/tui/config.json 的 llm 段（env WAW_LLM_* 逐项覆盖）。 */
export interface TuiLlmConfig {
  apiKey?: string
  /** OpenAI 风格 base url（空则交给 llm-compat 用默认） */
  baseUrl?: string
  /** 模型名，如 deepseek-chat */
  model?: string
  /** openai_chat | anthropic_messages | openai_responses；缺省 openai_chat */
  wireFormat?: string
  /** 采样温度；缺省 0.7 */
  temperature?: number
  /** 默认推理强度；off/low/medium/high */
  reasoningEffort?: LlmReasoningEffort
  /** 上下文窗口 token 数（顶栏 ctx 计量分母；缺省只显示 used） */
  contextTokens?: number
}

export const WAW_LLM_ENV = {
  apiKey: 'WAW_LLM_API_KEY',
  baseUrl: 'WAW_LLM_BASE_URL',
  model: 'WAW_LLM_MODEL',
  wireFormat: 'WAW_LLM_WIRE_FORMAT',
  temperature: 'WAW_LLM_TEMPERATURE',
  reasoningEffort: 'WAW_LLM_REASONING_EFFORT',
  contextTokens: 'WAW_LLM_CONTEXT_TOKENS',
} as const

const SUPPORTED_WIRE_FORMATS: ReadonlySet<string> = new Set([
  'openai_chat',
  'anthropic_messages',
  'openai_responses',
])
const SUPPORTED_EFFORTS: ReadonlySet<string> = new Set(['off', 'low', 'medium', 'high'])

function defaultAuthStrategy(wireFormat: LlmWireFormat): LlmAuthStrategy {
  // 与 llm-compat preset 对齐：openai* 走 bearer；anthropic 走 anthropic 请求头
  return wireFormat === 'anthropic_messages' ? 'anthropic' : 'bearer'
}

function pickWireFormat(raw: string | undefined): LlmWireFormat {
  const t = raw?.trim().toLowerCase()
  return t && SUPPORTED_WIRE_FORMATS.has(t) ? (t as LlmWireFormat) : 'openai_chat'
}

function pickEffort(raw: string | undefined): LlmReasoningEffort | undefined {
  const t = raw?.trim().toLowerCase()
  return t && SUPPORTED_EFFORTS.has(t) ? (t as LlmReasoningEffort) : undefined
}

function pickPositiveInt(raw: string | number | undefined): number | undefined {
  const n = typeof raw === 'number' ? raw : Number(raw?.trim())
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
}

/** 解析后的 LLM：provider + 展示/默认项。 */
export interface ResolvedLlm {
  provider: LlmProvider
  /** run 级默认推理强度（无则 undefined） */
  reasoningEffort?: LlmReasoningEffort
  /** 模型名（status bar 展示） */
  model: string
  /** 上下文窗口 token 数（顶栏 ctx 计量分母；无则只显示 used） */
  contextTokens?: number
}

/**
 * 从 config.json + env 构造 LLM：env WAW_LLM_* 逐项覆盖 config 同名字段。
 * 无 apiKey 返回 null（调用方降级 StubLlm）。
 */
export function resolveLlm(
  config: TuiLlmConfig | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedLlm | null {
  const apiKey = env[WAW_LLM_ENV.apiKey]?.trim() || config?.apiKey?.trim()
  if (!apiKey) return null
  const wireFormat = pickWireFormat(env[WAW_LLM_ENV.wireFormat] ?? config?.wireFormat)
  const temperature = Number(env[WAW_LLM_ENV.temperature] ?? config?.temperature ?? '0.7')
  const model = env[WAW_LLM_ENV.model]?.trim() || config?.model?.trim() || 'gpt-4o-mini'
  const baseUrl = env[WAW_LLM_ENV.baseUrl]?.trim() || config?.baseUrl?.trim() || ''
  const reasoningEffort =
    pickEffort(env[WAW_LLM_ENV.reasoningEffort]) ?? pickEffort(config?.reasoningEffort)
  const contextTokens = pickPositiveInt(env[WAW_LLM_ENV.contextTokens] ?? config?.contextTokens)
  const profile: LlmProviderProfile = {
    id: randomUUID(),
    name: 'tui-config',
    presetId: undefined,
    baseUrl,
    apiKey,
    model,
    wireFormat,
    authStrategy: defaultAuthStrategy(wireFormat),
    temperature: Number.isFinite(temperature) ? temperature : 0.7,
    websiteUrl: undefined,
    category: undefined,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  return { provider: new LlmFromProfile(profile), reasoningEffort, model, contextTokens }
}

/** 上下文用量估计：供应商不回传 usage 时的兜底（字符 /4，仅顶栏计量展示，非精确值）。 */
export function estimateContextTokens(messages: LlmMessage[]): number {
  let chars = 0
  for (const m of messages) {
    if (m.role === 'user') {
      chars += llmUserText(m.content).length
    } else if (m.role === 'assistant') {
      chars += (m.content ?? '').length
      for (const tc of m.tool_calls ?? []) chars += tc.function.arguments.length
    } else {
      chars += m.content.length
    }
  }
  return Math.ceil(chars / 4)
}

/** 最小 LlmProvider：把 LlmProvider.stream 契约透传给 llm-compat wire 层。 */
class LlmFromProfile implements LlmProvider {
  constructor(private readonly profile: LlmProviderProfile) {}

  async *stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: OpenAiTool[],
    options?: LlmStreamOptions,
  ): AsyncIterable<LlmStreamItem> {
    const ctx: LlmWireContext = {
      profile: this.profile,
      messages,
      signal,
      tools,
      reasoningEffort: options?.reasoningEffort,
      systemPrompt: options?.systemPrompt,
    }
    yield* streamWithProfile(ctx)
  }
}
