// gateway 拆分模块共用的值/类型。
//
// 这些符号原先住在 agent.gateway.ts：各 handler 文件 import 它，gateway 又 import 各
// handler，形成 7 文件运行时环。把共享部分下沉到这里后，handler 只从本模块取值、
// 从 agent.gateway 取类型（`import type`，运行时擦除），环即消失。
import { rootLogger } from '../shared/logger'
import type { ActionQueue } from '../shared/action-queue'
import type { LlmMessage } from '../business/llm-provider'
import type { PendingHitl, SessionAssistantBlock } from '@waw/shared-types'
import type { WebSocket } from 'ws'
import type { StreamTextCoalescer } from './token-coalesce'

export const log = rootLogger.child({ module: 'agent-gateway' })

/** 流式半截助手落盘防抖：token 很密，不必每帧写 Redis/PG */
export const IN_PROGRESS_PERSIST_MS = 400

/** run 内硬上限：累积消息超模型窗口该比例时，终止本轮并压缩上下文续跑（保护单 run 不超模型上下文） */
export const CONTEXT_HARD_LIMIT_RATIO = 0.9

/** ws 的 OPEN readyState（避免各处魔法数字） */
export const OPEN = 1

export interface AuthedSocket extends WebSocket {
  userId?: string
  email?: string
  /** WS 握手 access token，代拉用户上传附件用 */
  accessToken?: string
}

export interface ActiveRun {
  ac: AbortController
  sessionId: string
  userId: string
  /** executeRun 墙钟起点；sync/重连必须回传，前端才能续本轮计时 */
  startedAt: number
  /** run 开始冻结的窗口；重连 run_started 回传，避免前端再落到 128k 占位 */
  limitTokens?: number
  thresholdTokens?: number
  /** 最新 LLM messages（onMessagesUpdate 维护） */
  messages: LlmMessage[]
  /** 模型侧半截 assistant（中断 resume 拼回） */
  partialAssistantText: string
  /** 已组装的 UI 正文（重连还原气泡，可含工具卡） */
  partialUiText: string
  uiBlocks: SessionAssistantBlock[]
  pendingHitl?: PendingHitl
  /** 运行动作队列（模型工具调用 + 用户插队消息共用）；对话结束清空 */
  actionQueue?: ActionQueue
  reason: 'user_interrupt' | 'disconnect' | 'client_abort' | 'regenerate'
  /** 当前接收流式事件的 WS；null = 前端已断，后台续跑 */
  delivery: AuthedSocket | null
  /** 仍应把半截助手 upsert 进 memory；done/中断后关掉，避免 finally 写回草稿 */
  liveDraft: boolean
  persistTimer?: ReturnType<typeof setTimeout>
  tokenCoalescer?: StreamTextCoalescer
  thinkingCoalescer?: StreamTextCoalescer
}
