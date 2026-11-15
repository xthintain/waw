// LLM wire 消息契约（OpenAI / vLLM Chat Completions 形状）。
//
// 唯一来源：`@waw/llm-compat` 的 wire 层与 agent-service 的会话记忆共用这一份。
// 只描述"回喂给模型的消息"，不含 Hub 的供应商/模型 DTO（那些在 ./llm.ts）。
// 改形状会影响落盘的会话历史与工具调用回喂，改动前先确认两端都能编译。

/** user content 块。Vision 走 image_url.url（data URL 或 http）。 */
export type LlmUserContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: string } }

export type LlmUserContent = string | LlmUserContentPart[]

/** 助手消息上的工具调用（OpenAI tool_calls 形状）。 */
export interface LlmToolCall {
  id: string
  type?: 'function'
  function: { name: string; arguments: string }
}

/** 一轮对话里的单条消息：user / assistant（可带 tool_calls） / tool 结果回喂。 */
export type LlmMessage =
  | { role: 'user'; content: LlmUserContent }
  | {
      role: 'assistant'
      content?: string
      tool_calls?: LlmToolCall[]
    }
  | { role: 'tool'; tool_call_id: string; content: string }
