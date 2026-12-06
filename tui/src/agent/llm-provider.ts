import type { LlmMessage, LlmOpenAiTool, LlmStreamItem, LlmWireFormat } from '@waw/llm-compat'
import type { AppConfig } from '../config/index.js'

export interface LlmStreamOptions {
  reasoningEffort?: AppConfig['llm']['reasoningEffort']
  temperature?: number
  systemPrompt?: string
}

export interface LlmProvider {
  stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: LlmOpenAiTool[],
    opts?: LlmStreamOptions,
  ): AsyncIterable<LlmStreamItem>
  /** Wire protocol actually in use (may differ from config after auto-adapting). */
  wireFormat?(): LlmWireFormat
}
