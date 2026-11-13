// llm-from-env：从环境变量构造一个最小可用的真实 LLM（替代 stdin-server 里的 StubLlm）。
//
// 嵌入式场景（vscode 桌面 agent 桥）下子进程没有 Nest 容器、没有 LLM Hub 文件存储，
// 配置由宿主（vscode）在 spawn 时以 WAW_LLM_* 环境变量注入：
//   - WAW_LLM_API_KEY     必填；缺失时返回 null → 调用方降级 StubLlm
//   - WAW_LLM_BASE_URL    OpenAI 风格 base url（空则交给 llm-compat 的 buildUpstreamUrl 用默认）
//   - WAW_LLM_MODEL       模型名，如 deepseek-chat；缺省 'gpt-4o-mini'
//   - WAW_LLM_WIRE_FORMAT openai_chat | anthropic_messages | openai_responses；缺省 openai_chat
//   - WAW_LLM_TEMPERATURE 采样温度；缺省 0.7
// 有 API key 时返回的 LlmProvider 直接透传 @waw/llm-compat 的 streamWithProfile（纯数据 profile，
// 不需要 Nest 依赖注入）；无 key 返回 null，调用方走 StubLlm 降级——与 LlmHubService.stream
// 「无 profile 降级 stub」的语义一致。
import { randomUUID } from 'node:crypto'
import {
  streamWithProfile,
  type LlmAuthStrategy,
  type LlmProviderProfile,
  type LlmWireContext,
  type LlmWireFormat,
} from '@desktop/llm-compat'
import type { LlmMessage, LlmProvider, LlmStreamItem } from '@desktop/llm-hub/llm-provider'
import type { OpenAiTool } from '@desktop/shared/tools/tool-registry'

export const WAW_LLM_ENV = {
  apiKey: 'WAW_LLM_API_KEY',
  baseUrl: 'WAW_LLM_BASE_URL',
  model: 'WAW_LLM_MODEL',
  wireFormat: 'WAW_LLM_WIRE_FORMAT',
  temperature: 'WAW_LLM_TEMPERATURE',
} as const

const SUPPORTED_WIRE_FORMATS: ReadonlySet<string> = new Set([
  'openai_chat',
  'anthropic_messages',
  'openai_responses',
])

function defaultAuthStrategy(wireFormat: LlmWireFormat): LlmAuthStrategy {
  // 与 llm-compat preset 对齐：openai* 走 bearer；anthropic 走 anthropic 请求头
  return wireFormat === 'anthropic_messages' ? 'anthropic' : 'bearer'
}

/**
 * 从 env 构造 LLM provider profile。无 apiKey 返回 null（调用方降级 StubLlm）。
 * 缺省值 / authStrategy 与 llm-compat preset 对齐；wireFormat 非法时忽略（用默认 openai_chat）。
 */
export function createLlmFromEnv(env: NodeJS.ProcessEnv = process.env): LlmProvider | null {
  const apiKey = env[WAW_LLM_ENV.apiKey]?.trim()
  if (!apiKey) {
    return null
  }
  const rawFormat = env[WAW_LLM_ENV.wireFormat]?.trim().toLowerCase()
  const wireFormat: LlmWireFormat =
    rawFormat && SUPPORTED_WIRE_FORMATS.has(rawFormat)
      ? (rawFormat as LlmWireFormat)
      : 'openai_chat'
  const temperature = Number(env[WAW_LLM_ENV.temperature] ?? '0.7')
  const profile: LlmProviderProfile = {
    id: randomUUID(),
    name: 'env',
    presetId: undefined,
    baseUrl: env[WAW_LLM_ENV.baseUrl]?.trim() || '',
    apiKey,
    model: env[WAW_LLM_ENV.model]?.trim() || 'gpt-4o-mini',
    wireFormat,
    authStrategy: defaultAuthStrategy(wireFormat),
    temperature: Number.isFinite(temperature) ? temperature : 0.7,
    websiteUrl: undefined,
    category: undefined,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  return new LlmFromEnv(profile)
}

/** 最小 LlmProvider：把 LlmProvider.stream 契约透传给 llm-compat wire 层。 */
class LlmFromEnv implements LlmProvider {
  constructor(private readonly profile: LlmProviderProfile) {}

  async *stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: OpenAiTool[],
    options?: {
      hubModelId?: string
      reasoningEffort?: 'off' | 'low' | 'medium' | 'high'
      systemPrompt?: string
    },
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
