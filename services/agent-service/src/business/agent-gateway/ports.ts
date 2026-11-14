// run 循环与投递层对宿主（WS gateway）和 runner 的端口定义。
//
// 目的：business/agent-gateway 不 import api/*，也不 import agents/*；
// AgentGateway 与 AgentRunner 在结构上满足这些接口，由 api 侧直接传入。
import type { Server, WebSocket } from 'ws'
import type { AgentStreamEvent, PendingHitl, WorkflowTemplate } from '@waw/shared-types'
import type { LlmRetryPolicy } from '@waw/llm-compat'
import type { ActionQueue } from '../../shared/action-queue'
import type { AgentConfig } from '../../config/config'
import type { LlmHubService } from '../llm-hub/llm-hub.service'
import type { LlmMessage, LlmStreamOptions } from '../llm-provider'
import type { PluginHubService } from '../plugin-hub/plugin-hub.service'
import type { SshRemoteService } from '../remote/ssh-remote.service'
import type { SessionRunService } from '../session/session-run.service'
import type { SessionGoalService } from '../goals/session-goal.service'
import type { SessionPlanService } from '../plans/session-plan.service'
import type { SessionStore } from '../session-store'
import type { ConversationMemory, RunCheckpoint } from '../conversation-memory'
import type { WorkspaceProjectsStore } from '../workspaces/workspace-projects.store'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import type { OpenAiTool, ToolRegistry } from '../tools/surface/tool-registry'
import type { RunToolSurface } from '../tools/surface/run-tool-surface'
import type { ActiveRun, AuthedSocket } from './shared'

/** 单次 agent run 的参数（agents/agent-runner 实现，run-loop 消费）。 */
export interface RunParams {
  /** 本轮用户输入；resume 且已有完整 messages 时可省略 */
  input?: string
  /** 会话历史（不含本轮 input）；与 messages 二选一优先 messages */
  history?: LlmMessage[]
  /** 直接指定完整初始 messages（resume：含历史 + 可选半截处理前状态） */
  messages?: LlmMessage[]
  requestId?: string
  sessionId?: string
  signal: AbortSignal
  /** 固定 tools，或每轮重取（load_tools 后需刷新） */
  tools?: OpenAiTool[] | (() => OpenAiTool[])
  /** 本轮工具广告面，透传给 load_tools / search_tools */
  toolSurface?: RunToolSurface
  onHtl?: (req: PendingHitl) => Promise<string>
  /** 可选安全上限（仅测试/运维显式传入）；默认不限制 tool 循环轮次。 */
  maxRounds?: number
  /** 每轮消息变更后回调（gateway 落 memory / checkpoint） */
  onMessagesUpdate?: (messages: LlmMessage[]) => void
  /** 中断原因回调前的半截 assistant 文本 */
  onPartialText?: (text: string) => void
  /** 上下文硬上限回调（run 内阻塞保护）：返回是否真的压缩了 */
  onContextLimit?: (messages: LlmMessage[]) => Promise<boolean> | boolean
  /** 中断原因（供 interrupted 事件） */
  interruptReason?: 'user_interrupt' | 'disconnect' | 'client_abort' | 'regenerate'
  /** 单次 run 的 LLM 选项（模型 / 推理强度） */
  llmOptions?: LlmStreamOptions
  /** 当前用户（工具上下文透传） */
  userId?: string
  /** 运行动作队列（模型工具调用 + 用户插队消息共用） */
  actionQueue?: ActionQueue
  /** 工作流沙箱：Agent 内工具调用继承 */
  sandboxRoot?: string
  cgroupPath?: string
  systemdSlice?: string
  /** SSH 远程目标（工具面） */
  remoteTargetId?: string
  remoteWorkspaceRoot?: string
  /** 多工作区可写根 */
  writableRoots?: string[]
  /** 当前 shell 代理设置（透传给工具上下文） */
  shellProxy?: { url?: string; noProxy?: string }
  /** 模型请求被上游掐断（传输中断 / 5xx / 超时 api_error）时的重试策略 */
  llmRetry?: LlmRetryPolicy
}

/** runner 端口：AgentRunner 结构满足。 */
export interface RunLoopRunnerPort {
  run(params: RunParams): AsyncIterable<AgentStreamEvent>
}

export interface RunLoopDeps {
  llmHub: LlmHubService
  registry: ToolRegistry
  pluginHub: PluginHubService
  workspaceSettings: WorkspaceSettingsService
  sessions: SessionStore
  memory: ConversationMemory
  cfg: AgentConfig
  runs: SessionRunService
  workflowTemplates: { get(userId: string, id: string): Promise<WorkflowTemplate | null> }
  remote: SshRemoteService
  workspaces: WorkspaceProjectsStore
  runner: RunLoopRunnerPort
}

/** run 循环需要宿主提供的状态与能力：AgentGateway 结构满足。 */
export interface RunLoopHost {
  activeRuns: Map<string, ActiveRun>
  pendingHtl: Map<string, (response: string) => void>
  /** callId → 会话定位：断线后 hitl_response 仍可写入 checkpoint */
  hitlIndex: Map<string, { userId: string; sessionId: string; requestId: string }>
  /** socket → 其活跃 requestId，断线时定位 */
  socketRuns: Map<AuthedSocket, Set<string>>
  /** 广播用；未初始化时允许为空 */
  server?: Pick<Server, 'clients'>
  deps: RunLoopDeps
  send(client: WebSocket, event: AgentStreamEvent): void
  saveCheckpoint(cp: RunCheckpoint): void
  goals(): SessionGoalService
  plans(): SessionPlanService
  applySessionToolDisables(sessionId: string, surface: RunToolSurface): void
  resolveLlmOptionsForRun(
    userId: string,
    sessionId: string,
    overrides?: {
      hubModelId?: string
      reasoningEffort?: import('@waw/shared-types').LlmReasoningEffort
      persistMeta?: boolean
    },
  ): Promise<{
    llmOptions: LlmStreamOptions
    contextStats?: {
      usedTokens: number
      limitTokens: number
      thresholdTokens: number
      compressed: boolean
    }
  }>
}
