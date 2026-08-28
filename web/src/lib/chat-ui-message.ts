// ChatUiMessage 独立类型：live-run-registry 与 chat-stream-dispatch 均引用它，
// 避免两者互相 import 形成的循环依赖（type 环）。
import type { AssistantBlock } from './assistant-blocks'

export interface ChatUiMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  requestId: string | null
  streaming: boolean
  attachments?: import('@waw/shared-types').AttachmentRef[]
  blocks?: AssistantBlock[]
}
