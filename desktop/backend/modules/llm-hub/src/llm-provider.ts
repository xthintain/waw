// LLM Provider 抽象：agent 运行时与具体模型解耦。
import type { OpenAiTool } from '@desktop/shared/tools/tool-registry'
import type { LlmStreamItem } from '@desktop/llm-compat'
import { createLogger } from '@desktop/shared/logger'

// 模块层 logger（layer=llm）：本文件为纯类型/接口定义，仅保留一条 debug 接入点，
// 实际直连/降级打点落在具体实现（llm-hub.service.ts / stub-llm.ts）。
const log = createLogger('llm-provider')
log.debug({ layer: 'llm', event: 'llm.provider.module.init' }, 'llm provider module loaded')

/**
 * LLM 流式产出项：思考 / 文本 token / 工具调用 / 用量。
 *
 * 直接复用 `@waw/llm-compat` 的定义而不是本地复制：wire 层新增事件（如
 * `usage`）时，agent-service 不该因为一处重复声明就构建失败。
 */
export type { LlmStreamItem }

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

export interface LlmConfig {
  /** 可为空：部分上游 API 不需要鉴权 */
  apiKey?: string
  model: string
  baseUrl?: string
  temperature?: number
}

export interface LlmStreamOptions {
  /** Hub 模型条目 id；省略则用 active 模型 */
  hubModelId?: string
  reasoningEffort?: import('@desktop/shared-types').LlmReasoningEffort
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
