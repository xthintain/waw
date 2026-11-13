// Agent 流式事件 / 控制消息 / 推理强度。

import type { AttachmentRef } from './attachments.js'
import type { CheckpointSummary, HitlKind, HitlOption, PresentHitl } from './hitl.js'
import type { SessionRuntimeMeta } from './workspace.js'
import type { CallToolResult } from './tools.js'
import type {
  PlanHitlAction,
  PlanTodoStatus,
  PlanWeight,
  SessionAssistantBlock,
  SessionGoal,
  SessionMessage,
  SessionPlan,
  SessionPlanKind,
} from './session.js'

export type AgentStreamEvent =
  | { type: 'token'; text: string; requestId: string }
  /** 模型推理/思考增量（与正文 token 分离） */
  | { type: 'thinking'; text: string; requestId: string }
  | { type: 'tool_call'; tool: string; args: unknown; callId: string; requestId: string }
  | { type: 'tool_result'; callId: string; result: CallToolResult; requestId: string }
  | {
      type: 'human_in_the_loop'
      prompt: string
      callId: string
      requestId: string
      sessionId?: string
      /** 缺省等同 prompt（human_input）；审批弹窗或 ui::present 画廊 */
      kind?: HitlKind
      /** ask_human 给的候选答案；前端追加「Other / 自定义」后一并展示。 */
      options?: HitlOption[]
      present?: PresentHitl
      shell?: { command: string; matchedRule: string }
      workspace?: {
        mode?: 'move_workspace' | 'move_session' | 'set_global'
        from: string
        to: string
        reason?: string
        workspaceId?: string
        workspaceName?: string
        targetWorkspaceId?: string
        targetWorkspaceName?: string
      }
      plan?: {
        action: PlanHitlAction
        planId?: string
        title?: string
        timeoutMs: number
      }
    }
  /** HITL 已解除（用户同意/拒绝、超时默认同意、中断）：所有在线客户端应收起同 callId 弹窗 */
  | {
      type: 'hitl_resolved'
      callId: string
      sessionId: string
      requestId?: string
    }
  /**
   * The run ended. `reason` is the wire's own stop reason (`end_turn`, `stop`,
   * `completed`, `max_tokens`, `eof`, …) when the provider sent one — the UI can
   * show why without parsing logs.
   */
  | { type: 'done'; requestId: string; reason?: string }
  | { type: 'error'; message: string; requestId: string }
  | {
      type: 'interrupted'
      requestId: string
      sessionId: string
      reason: 'user_interrupt' | 'disconnect' | 'client_abort' | 'regenerate'
    }
  /**
   * 运行期提示：机制主动停下、用户需要知道的状况（例如计划未完成但模型连续
   * 只输出文字）。不是模型输出，前端按 system 气泡展示，不进入会话持久化。
   */
  | { type: 'notice'; sessionId: string; requestId?: string; message: string }
  /**
   * 本轮模型请求失败、即将原样重发：客户端要撤掉失败那次已经流出去的内容，
   * 否则重试的输出会接在半截答案后面。按字符数回撤，因为 token 已逐字推送、
   * 服务端无法替客户端重画整条消息。
   */
  | {
      type: 'retract'
      requestId: string
      sessionId?: string
      /** 本轮到目前已推送的正文长度（撤掉末尾这些字符）。 */
      dropTextChars?: number
      /** 本轮到目前已推送的思考长度。 */
      dropThinkingChars?: number
    }
  | {
      type: 'memory_sync'
      sessionId: string
      messages: SessionMessage[]
      checkpoint: CheckpointSummary | null
      /** 会话元数据（模型默认推理、Git 分支等） */
      sessionMeta?: SessionRuntimeMeta
      /** 当前会话 /goal 状态（若有） */
      goal?: SessionGoal | null
      /** 当前会话 Plan 索引（若有；TODO 权威在工作区文件） */
      plan?: SessionPlan | null
      /** 是否还有更早 UI 消息未下发（可 history_load） */
      hasMoreOlder?: boolean
      /** 会话 UI 消息总数（未窗口前） */
      totalCount?: number
      /** 重连时后台仍在运行的任务快照（前端据此恢复 busy + 中断按钮 + 本轮计时） */
      activeRun?: {
        requestId: string
        /** 本轮 run 开始时间（ISO）；刷新/重连后前端用它续计时，而不是从 0 再计 */
        startedAt?: string
        /** 半截正文（若有） */
        text?: string
        /** 半截结构化块（若有） */
        blocks?: SessionAssistantBlock[]
      } | null
    }
  | {
      type: 'history_page'
      sessionId: string
      /** 比 beforeMessageId 更早的一页（时间序旧→新） */
      messages: SessionMessage[]
      hasMoreOlder: boolean
      /** 客户端请求时的锚点（本页应插在该 id 之前） */
      beforeMessageId: string
    }
  | { type: 'goal_updated'; sessionId: string; goal: SessionGoal | null }
  | { type: 'plan_updated'; sessionId: string; plan: SessionPlan | null }
  | { type: 'goal_iteration'; requestId: string; iteration: number }
  | {
      type: 'run_started'
      requestId: string
      startedAt: string
      sessionId: string
      /** 新对话/新 run 开始即冻结的上下文上限与压缩阈值（服务端权威，对话内不变） */
      limitTokens?: number
      thresholdTokens?: number
    }
  | {
      type: 'context_stats'
      requestId: string
      sessionId: string
      usedTokens: number
      limitTokens: number
      thresholdTokens: number
      compressed: boolean
      /** 异步上下文压缩进行中（模型压缩尚未完成） */
      compressing?: boolean
      /** 本轮对话正停在压缩上等它完成（阻塞式：压缩完成即自动继续） */
      blocking?: boolean
      /** 本次刷新的触发源：软阈值（下一轮消息前）/ 硬上限（run 内阻塞压缩） */
      reason?: 'threshold' | 'hard-limit'
    }
  | {
      type: 'run_timing'
      requestId: string
      elapsedMs: number
      endedAt: string
    }
  /** 服务端 run 收尾主动广播（对话主动触发）：带 sessionId，前端据此无条件转换该会话运行态并收尾相关调用 */
  | {
      type: 'run_ended'
      sessionId: string
      requestId: string
      outcome: 'done' | 'interrupted'
    }
  /** 用户排队消息已写入运行动作队列（插队成功） */
  | {
      type: 'queued'
      sessionId: string
      seq: number
      text: string
    }
  /** 插件/工具集合已变更（install/import/reload/load_tools 等），前端可据此拉取最新 plugin-hub */
  | {
      type: 'plugins_updated'
      /** 触发时间戳（ms），用于前端节流/去重 */
      ts: number
      reason?: string
    }
  | {
      type: 'session_updated'
      sessionId: string
      title: string
    }
  /** workflow run 状态变更主动推送（替代前端高频轮询 getRun） */
  | {
      type: 'workflow_run_updated'
      sessionId: string
      runId: string
      status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
    }

/** 推理强度（UI 统一英文档；上游不支持的档由 llm-compat 映射） */
export const LLM_REASONING_EFFORTS = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export type LlmReasoningEffort = (typeof LLM_REASONING_EFFORTS)[number]

export function isLlmReasoningEffort(raw: unknown): raw is LlmReasoningEffort {
  return typeof raw === 'string' && (LLM_REASONING_EFFORTS as readonly string[]).includes(raw)
}

export function parseLlmReasoningEffort(
  raw: unknown,
  fallback: LlmReasoningEffort = 'off',
): LlmReasoningEffort {
  if (raw === 'ultra') return 'max'
  return isLlmReasoningEffort(raw) ? raw : fallback
}

/** 浏览器向 agent 发送的控制消息 */
export type AgentControlMessage =
  | {
      type: 'run'
      agentId: string
      input: string
      /**
       * 用户实际输入的一行（斜杠命令展开前）。
       *
       * `input` 可能是程序展开的整页指令（`/init`、`/btw` 等）；落 UI 消息与
       * 历史时必须用这一行，否则重连后聊天里会出现用户从未写过的长文。
       * 省略时与 `input` 相同。
       */
      displayText?: string
      sessionId: string
      /** Hub 模型条目 id；省略则用当前 active 模型 */
      modelId?: string
      /** 推理强度；省略或 off 时不传上游 */
      reasoningEffort?: LlmReasoningEffort
      /** 已 ready 的附件 id */
      attachmentIds?: string[]
      /** 客户端附带的轻量元数据，供 runner 拼进上下文 */
      attachments?: AttachmentRef[]
      /** /goal 设定：与会话首条 run 同发，服务端在 create session 后写入 goal */
      goalObjective?: string
    }
  | {
      type: 'queue'
      sessionId: string
      /** 用户对话进行中插入的消息（插队信号） */
      input: string
      /** 排队消息附带附件 */
      attachmentIds?: string[]
      attachments?: AttachmentRef[]
    }
  | { type: 'interrupt'; requestId: string; sessionId?: string }
  | {
      type: 'hitl_response'
      callId: string
      response: string
      /** 用户随 HITL 回复附带的一次性附件（图片走 OCR 注入，不持久化到会话历史） */
      attachmentIds?: string[]
      /** 客户端附带的附件元数据，供 HITL 图片 OCR 注入（与 run 消息一致） */
      attachments?: AttachmentRef[]
    }
  | {
      type: 'sync'
      sessionId: string
      /** 首包最近 N 条；省略则服务端默认窗口 */
      limit?: number
    }
  | {
      type: 'history_load'
      sessionId: string
      /** 加载该消息 id 之前（更早）的一页 */
      beforeMessageId: string
      limit?: number
    }
  | {
      type: 'resume'
      sessionId: string
      requestId?: string
      /** 续跑时当前 UI 模型/推理强度（中断后切换时须带上） */
      modelId?: string
      reasoningEffort?: LlmReasoningEffort
    }
  | {
      type: 'goal_control'
      sessionId: string
      action: 'set' | 'pause' | 'resume' | 'clear' | 'get' | 'confirm'
      /** set 时必填；最长 4000 字符 */
      objective?: string
    }
  | {
      type: 'plan_control'
      sessionId: string
      action:
        'create' | 'pause' | 'resume' | 'done' | 'get' | 'clear' | 'update_todo' | 'delete_todo'
      /** create 时：目标描述 */
      objective?: string
      /** create 时可选：project | feature | problem */
      kind?: SessionPlanKind
      /** create 时可选：quick | standard | deep（缺省 standard） */
      weight?: PlanWeight
      title?: string
      /** update_todo / delete_todo */
      todoId?: string
      /** update_todo：可改正文标题与/或状态 */
      todoTitle?: string
      todoStatus?: PlanTodoStatus
    }
  | {
      type: 'regenerate'
      agentId: string
      sessionId: string
      /** 续跑时当前 UI 模型/推理强度（中断后切换时须带上） */
      modelId?: string
      reasoningEffort?: LlmReasoningEffort
    }
