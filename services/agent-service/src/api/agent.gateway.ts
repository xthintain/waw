// WebSocket 双向 gateway：
// - run：会话 memory 回喂 + 工具循环；落 checkpoint
// - interrupt：用户主动中止，固化 interrupted checkpoint
// - disconnect：仅卸下推送 socket，run 在后台继续（重连 sync 再挂上）
// - sync：重连后下发 memory_sync（UI messages + checkpoint + activeRun）
// - resume：从 checkpoint 续跑（HITL 或中断后的上下文）
// - hitl_response：解锁 HITL；断线后仍可经 resume 恢复等待态
import type { Server, WebSocket } from 'ws'
import { Inject } from '@nestjs/common'
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets'
import {
  PLAN_HITL_TIMEOUT_MS,
  type AgentControlMessage,
  type AgentStreamEvent,
  type PendingHitl,
  type SessionAssistantBlock,
  type SessionRuntimeMeta,
} from '@waw/shared-types'
import { trimToLastUserTurn } from '../business/session/trim-last-turn'
import type { IncomingMessage } from 'node:http'
import { AgentRunner } from '../agents/agent-runner'
import {
  compressContextIfNeeded,
  computeContextDisplayStats,
  estimateMessageTokens,
} from '../business/context/context-compressor'
import { modelCompressContext } from '../business/context/model-context-compressor'
import { buildAgentSystemPrompt } from '../agents/build-agent-system-prompt'
import { buildAgentsMdReminderForWorkspace } from '../agents/agents-md'
import { buildPostCompactSystemReminder } from '../agents/builtin-tools-prompt'
import { type ConversationMemory, type RunCheckpoint } from '../business/conversation-memory'
import { presentArtifactStore } from '../business/tools/present-artifact.store'
import { LlmHubService } from '../business/llm-hub/llm-hub.service'
import { PrismaConversationMemory } from '../business/session/prisma-conversation-memory'
import {
  DEFAULT_CHAT_HISTORY_PAGE,
  prepareUiMessagesForWire,
  resolveHistoryWindow,
  sliceUiMessagesBefore,
  slimUiMessagesForWire,
} from '../business/session/slim-ui-messages'
import { SessionRunService } from '../business/session/session-run.service'
import type { LlmMessage } from '../business/llm-provider'
import { PluginHubService } from '../business/plugin-hub/plugin-hub.service'
import { setPluginsUpdatedBroadcast } from '../business/plugin-hub/plugin-event-bus'
import { setSessionUpdatedBroadcast } from '../business/session/session-event-bus'
import { setWorkflowRunBroadcast } from '../business/workflow-run-bus'
import { setPlanUpdatedBroadcast } from '../business/plan-event-bus'
import { setSubagentWakeBroadcast } from '../business/subagent-wake-bus'
import { WorkspaceSettingsService } from '../business/settings/workspace-settings.service'
import { RunToolSurface } from '../business/tools/run-tool-surface'
import { annotateShellExecTools } from '../business/tools/annotate-shell-exec-tools'
import { ToolRegistry } from '../business/tools/tool-registry'
import { filterToolsForSession } from '../business/tools/workflow-session-tools'
import { type SessionStore } from '../business/session-store'
import { type AgentConfig } from '../config/config'
import { rootLogger } from '../shared/logger'
import { ActionQueue } from '../shared/action-queue'
import { WsAuthError, extractWsAccessToken, verifyWsToken } from '../shared/ws-auth'
import {
  applyRunStreamEvent,
  failedCheckpointPayload,
  type RunStreamState,
} from './run-stream-effects'
import { TOKEN_COALESCE_MS, StreamTextCoalescer } from './token-coalesce'
import { WorkflowTemplateService } from '../workflow/templates/workflow-template.service'
import { extractFillSlots } from '../workflow/graph/fill-slots'
import { SshRemoteService } from '../business/remote/ssh-remote.service'
import { SchedulerService } from '../business/scheduler/scheduler.service'
import { WorkspaceProjectsStore } from '../business/workspaces/workspace-projects.store'
import {
  multiWorkspaceEnabled,
  resolveExecutionRoots,
} from '../business/workspaces/resolve-execution-roots'
import {
  buildGoalAuditPrompt,
  buildGoalClarifyPrompt,
  buildGoalPursueAfterConfirmPrompt,
  parseUpdateGoalComplete,
  SessionGoalService,
  validateGoalObjective,
} from '../business/goals/session-goal.service'
import {
  SessionPlanService,
  buildPlanContinuationPrompt,
} from '../business/plans/session-plan.service'
import { schedulePlanApprovalTimeout } from '../business/plans/plan-approval-policy'
import { decidePursuitContinuation } from '../business/pursuit/decide-pursuit-continuation'
import { applyPlanControl } from './apply-plan-control'
import { PLAN_TOOL_NAMES } from '../business/tools/plan.tools'
import { enrichInputForLlm, toUserLlmMessage } from '../business/ocr/enrich-input-for-llm'
import { runReadImageOcr } from '../business/ocr/run-read-image-ocr'
import { ocrSettingsLoaderForHub } from '../business/ocr/resolve-ocr-settings'
import { FORCE_OCR_OFF } from '../business/ocr/ocr-mode'
import {
  READ_IMAGE_TOOL_NAME,
  SessionToolDisableStore,
} from '../business/tools/session-tool-disables'

const log = rootLogger.child({ module: 'agent-gateway' })
/** 流式半截助手落盘防抖：token 很密，不必每帧写 Redis/PG */
const IN_PROGRESS_PERSIST_MS = 400
/** run 内硬上限：累积消息超模型窗口该比例时，终止本轮并压缩上下文续跑（保护单 run 不超模型上下文） */
const CONTEXT_HARD_LIMIT_RATIO = 0.9

interface AuthedSocket extends WebSocket {
  userId?: string
  email?: string
  /** WS 握手 access token，代拉用户上传附件用 */
  accessToken?: string
}

interface ActiveRun {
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

@WebSocketGateway({ path: '/agent' })
export class AgentGateway implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit {
  @WebSocketServer()
  server!: Server

  private readonly activeRuns = new Map<string, ActiveRun>()
  private readonly pendingHtl = new Map<string, (response: string) => void>()
  /** callId → 会话定位：断线后 hitl_response 仍可写入 checkpoint */
  private readonly hitlIndex = new Map<
    string,
    { userId: string; sessionId: string; requestId: string }
  >()
  /** socket → 其活跃 requestId，断线时定位 */
  private readonly socketRuns = new Map<AuthedSocket, Set<string>>()
  /** sessionId → 异步上下文压缩任务（模型压缩未完成时下次 run 等待） */
  private readonly compressionTasks = new Map<
    string,
    { promise: Promise<{ summary: string; compressed: boolean } | null>; startedAt: number }
  >()

  constructor(
    private readonly runner: AgentRunner,
    @Inject(LlmHubService) private readonly llmHub: LlmHubService,
    @Inject(ToolRegistry) private readonly registry: ToolRegistry,
    @Inject(PluginHubService) private readonly pluginHub: PluginHubService,
    @Inject(WorkspaceSettingsService) private readonly workspaceSettings: WorkspaceSettingsService,
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
    @Inject('AgentConfig') private readonly cfg: AgentConfig,
    @Inject(SessionRunService) private readonly runs: SessionRunService,
    @Inject(WorkflowTemplateService) private readonly workflowTemplates: WorkflowTemplateService,
    @Inject(SshRemoteService) private readonly remote: SshRemoteService,
    @Inject(WorkspaceProjectsStore) private readonly workspaces: WorkspaceProjectsStore,
    @Inject(SchedulerService) private readonly scheduler: SchedulerService,
    @Inject(SessionToolDisableStore) private readonly toolDisables: SessionToolDisableStore,
  ) {}

  /** 供 controller 查询：返回该用户当前所有活跃 run 的 sessionId（对话结束即消失，供前端对齐运行态） */
  listActiveRunSessions(userId: string): string[] {
    const out = new Set<string>()
    for (const run of this.activeRuns.values()) {
      if (run.userId === userId && run.sessionId) out.add(run.sessionId)
    }
    return [...out]
  }

  /** GET /sessions/:id/context：刷新后 REST 也能续本轮计时、带上 run 冻结窗口 */
  peekActiveRunClock(
    userId: string,
    sessionId: string,
  ): {
    requestId: string
    startedAt: string
    limitTokens?: number
    thresholdTokens?: number
  } | null {
    const live = this.findActiveRun(userId, sessionId)
    if (!live) return null
    return {
      requestId: live.requestId,
      startedAt: new Date(live.run.startedAt).toISOString(),
      limitTokens: live.run.limitTokens,
      thresholdTokens: live.run.thresholdTokens,
    }
  }

  private goals(): SessionGoalService {
    return new SessionGoalService(this.memory)
  }

  private plans(): SessionPlanService {
    return new SessionPlanService(this.memory, this.workspaceSettings)
  }

  afterInit(): void {
    // 注册插件变更广播：PluginHubService 变更工具集合后，向所有已连接前端推送，令其刷新 plugin-hub
    setPluginsUpdatedBroadcast((payload) => {
      if (!this.server) return
      for (const client of this.server.clients as Iterable<WebSocket>) {
        if (client.readyState === OPEN) {
          try {
            client.send(
              JSON.stringify({ type: 'plugins_updated', ts: payload.ts, reason: payload.reason }),
            )
          } catch {
            // 单客户端推送失败不影响其它
          }
        }
      }
    })
    setSessionUpdatedBroadcast((payload) => {
      if (!this.server) return
      for (const client of this.server.clients as Iterable<WebSocket>) {
        const sock = client as AuthedSocket
        if (client.readyState !== OPEN || sock.userId !== payload.userId) continue
        try {
          client.send(
            JSON.stringify({
              type: 'session_updated',
              sessionId: payload.sessionId,
              title: payload.title,
            }),
          )
        } catch {
          // ignore
        }
      }
    })
    // workflow run 状态/进度变更广播：推给 run 所属会话的在线 WS（替代前端轮询 getRun）
    setWorkflowRunBroadcast((payload) => {
      if (!this.server) return
      for (const client of this.server.clients as Iterable<WebSocket>) {
        const sock = client as AuthedSocket
        if (client.readyState !== OPEN || sock.userId !== payload.userId) continue
        try {
          client.send(
            JSON.stringify({
              type: 'workflow_run_updated',
              sessionId: payload.sessionId,
              runId: payload.runId,
              status: payload.status,
            }),
          )
        } catch {
          // ignore
        }
      }
    })
    // plan 变更广播：模型经 cmd::plan::* 修改后推给所属会话 WS（前端面板据此刷新，替代 800ms 轮询）
    setPlanUpdatedBroadcast((payload) => {
      if (!this.server) return
      for (const client of this.server.clients as Iterable<WebSocket>) {
        const sock = client as AuthedSocket
        if (client.readyState !== OPEN || sock.userId !== payload.userId) continue
        try {
          client.send(
            JSON.stringify({
              type: 'plan_updated',
              sessionId: payload.sessionId,
              plan: this.plans().get(payload.sessionId, payload.userId),
            }),
          )
        } catch {
          // ignore
        }
      }
    })
    // 注册 subagent 后台完成广播：gateway 决定入队插队或直接起新 run 唤醒对话
    setSubagentWakeBroadcast((payload) => {
      void this.handleSubagentWake(payload)
    })
    // 注册 scheduler 到点回调：经接口直接唤醒对话执行目标任务（不用用户气泡）
    this.scheduler.setTickCallback(({ job }) => {
      void this.handleSchedulerTick(job)
    })
  }

  handleConnection(client: AuthedSocket, extra?: IncomingMessage): void {
    try {
      const user = verifyWsToken(extra?.url, this.cfg.jwtSecret)
      client.userId = user.sub
      client.email = user.email
      client.accessToken = extractWsAccessToken(extra?.url)
      this.socketRuns.set(client, new Set())
      log.info({ userId: user.sub, email: user.email }, 'ws connected')
    } catch (err) {
      const reason = err instanceof WsAuthError ? err.message : 'auth failed'
      log.warn({ reason }, 'ws connection rejected')
      client.close(4001, reason)
    }
  }

  handleDisconnect(client: AuthedSocket): void {
    log.info({ userId: client.userId, email: client.email }, 'ws disconnected')
    const ids = this.socketRuns.get(client)
    if (ids) {
      for (const requestId of ids) {
        const run = this.activeRuns.get(requestId)
        if (run && run.delivery === client) {
          run.delivery = null
          this.persistInProgressNow(requestId, run)
          log.info(
            { requestId, sessionId: run.sessionId, userId: run.userId },
            'run detached from ws; continuing in background',
          )
        }
      }
      this.socketRuns.delete(client)
    }
  }

  @SubscribeMessage('agent')
  async handleAgent(client: AuthedSocket, payload: AgentControlMessage): Promise<void> {
    if (!client.userId) {
      log.warn('message from unauthorized socket, ignored')
      this.send(client, { type: 'error', message: 'unauthorized', requestId: '' })
      return
    }

    if (payload.type === 'queue') {
      const { sessionId, input, attachments } = payload
      const live = this.findActiveRun(client.userId, sessionId)
      if (!live) {
        // 无活跃 run：排队消息作为普通对话下一轮发送
        this.send(client, {
          type: 'error',
          message: '当前无运行中的对话，请直接发送',
          requestId: '',
        })
        return
      }
      if (!live.run.actionQueue) {
        this.send(client, { type: 'error', message: '运行队列不可用', requestId: '' })
        return
      }
      const enriched = await this.enrichForSession(
        sessionId,
        input,
        attachments,
        client.accessToken,
      )
      const seq = live.run.actionQueue.pushUser(enriched.text, attachments, enriched.imageParts)
      log.info({ sessionId, userId: client.userId, seq }, 'queued user input')
      this.send(client, {
        type: 'queued',
        sessionId,
        seq,
        text: input,
      })
      return
    }

    if (payload.type === 'interrupt') {
      const mapped = this.activeRuns.get(payload.requestId)
      const fallbackId = mapped
        ? payload.requestId
        : [...(this.socketRuns.get(client) ?? [])].find((id) => this.activeRuns.has(id))
      const requestId = mapped ? payload.requestId : fallbackId
      const run = mapped ?? (requestId ? this.activeRuns.get(requestId) : undefined)
      if (run && requestId) {
        run.reason = 'user_interrupt'
        log.info({ requestId, via: mapped ? 'requestId' : 'socket-fallback' }, 'interrupt received')
        run.ac.abort()
        if (run.pendingHitl) {
          const resolve = this.pendingHtl.get(run.pendingHitl.callId)
          resolve?.('')
          this.pendingHtl.delete(run.pendingHitl.callId)
        }
      } else {
        log.warn({ requestId: payload.requestId }, 'interrupt: no active run')
        const sid = payload.sessionId?.trim()
        if (sid && client.userId) {
          this.publishStalledGoal(sid, client.userId, 'interrupt')
        }
      }
      return
    }

    if (payload.type === 'hitl_response') {
      const resolve = this.pendingHtl.get(payload.callId)
      if (resolve) {
        log.info({ callId: payload.callId }, 'hitl_response received')
        void this.resolveHitlResponse(client, payload)
      } else {
        this.applyHitlToCheckpoint(client.userId, payload.callId, payload.response)
      }
      return
    }

    if (payload.type === 'sync') {
      await this.handleSync(client, payload.sessionId, payload.limit)
      return
    }

    if (payload.type === 'history_load') {
      await this.handleHistoryLoad(client, payload)
      return
    }

    if (payload.type === 'resume') {
      await this.handleResume(client, payload)
      return
    }

    if (payload.type === 'regenerate') {
      await this.handleRegenerate(client, payload)
      return
    }

    if (payload.type === 'goal_control') {
      await this.handleGoalControl(client, payload)
      return
    }

    if (payload.type === 'plan_control') {
      await this.handlePlanControl(client, payload)
      return
    }

    if (payload.type !== 'run') {
      log.warn({ msgType: (payload as { type?: string }).type }, 'unknown control message')
      return
    }

    await this.handleRun(client, payload)
  }

  private async handleSync(client: AuthedSocket, sessionId: string, limit?: number): Promise<void> {
    const userId = client.userId!
    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(sessionId, userId)
    }
    const session = await this.sessions.get(userId, sessionId)
    if (!session && sessionId !== 'new') {
      log.info({ sessionId, userId }, 'sync: session meta missing, returning memory if any')
    }
    const effectiveId = session?.id ?? sessionId
    const cp = this.memory.getCheckpoint(effectiveId, userId)
    let summary = cp ? this.memory.toSummary(cp) : null
    const sessionMeta = await this.buildSessionMeta(session, effectiveId, userId)
    const live = this.findActiveRun(userId, effectiveId)
    // 无活跃 run：先把遗留的 in-progress 草稿定稿（关闭 streaming thinking / running 工具块），
    // 否则重启/异常终止后 memory_sync 会把「仍在计时」的半截草稿原样下发给前端。
    if (!live) this.memory.finalizeStaleInProgress(effectiveId, userId)
    const all = this.memory.getUiMessages(effectiveId, userId)
    const prepared = prepareUiMessagesForWire(all, { limit })
    if (live) {
      this.attachRunDelivery(live.requestId, live.run, client)
      // 在线 run 已过 HITL 但 checkpoint 尚未刷掉时，勿再下发 awaiting_hitl
      if (!live.run.pendingHitl && summary?.status === 'awaiting_hitl') {
        summary = null
      } else if (live.run.pendingHitl) {
        summary = {
          requestId: live.requestId,
          status: 'awaiting_hitl',
          pendingHitl: live.run.pendingHitl,
          updatedAt: new Date().toISOString(),
        }
      }
    }
    this.send(client, {
      type: 'memory_sync',
      sessionId: effectiveId,
      messages: prepared.messages,
      checkpoint: summary,
      activeRun: live
        ? {
            requestId: live.requestId,
            startedAt: new Date(live.run.startedAt).toISOString(),
            text: live.run.partialUiText || live.run.partialAssistantText || undefined,
            blocks: live.run.uiBlocks.length ? live.run.uiBlocks : undefined,
          }
        : null,
      sessionMeta,
      goal: this.goals().get(effectiveId, userId),
      plan: this.plans().get(effectiveId, userId),
      hasMoreOlder: prepared.hasMoreOlder,
      totalCount: prepared.totalCount,
    })
    log.info(
      {
        sessionId: effectiveId,
        userId,
        msgCount: prepared.messages.length,
        totalCount: prepared.totalCount,
        hasMoreOlder: prepared.hasMoreOlder,
        hasCp: !!summary,
        activeRun: live?.requestId ?? null,
      },
      'memory_sync sent',
    )
  }

  private async handleHistoryLoad(
    client: AuthedSocket,
    payload: Extract<AgentControlMessage, { type: 'history_load' }>,
  ): Promise<void> {
    const userId = client.userId!
    const sessionId = payload.sessionId
    if (!sessionId || sessionId === 'new') {
      this.send(client, { type: 'error', message: 'history_load requires session', requestId: '' })
      return
    }
    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(sessionId, userId)
    }
    // 历史分页同样可能翻到遗留的 in-progress 草稿：无活跃 run 时先定稿再下发。
    if (!this.findActiveRun(userId, sessionId)) {
      this.memory.finalizeStaleInProgress(sessionId, userId)
    }
    const all = this.memory.getUiMessages(sessionId, userId)
    const pageSize = resolveHistoryWindow(payload.limit, DEFAULT_CHAT_HISTORY_PAGE)
    const page = sliceUiMessagesBefore(all, payload.beforeMessageId, pageSize)
    this.send(client, {
      type: 'history_page',
      sessionId,
      messages: slimUiMessagesForWire(page.messages),
      hasMoreOlder: page.hasMoreOlder,
      beforeMessageId: payload.beforeMessageId,
    })
    log.info(
      {
        sessionId,
        userId,
        beforeMessageId: payload.beforeMessageId,
        sent: page.messages.length,
        hasMoreOlder: page.hasMoreOlder,
      },
      'history_page sent',
    )
  }

  private async handleGoalControl(
    client: AuthedSocket,
    payload: Extract<AgentControlMessage, { type: 'goal_control' }>,
  ): Promise<void> {
    const userId = client.userId!
    const goals = this.goals()
    const sessionId = payload.sessionId?.trim()
    if (!sessionId || sessionId === 'new') {
      this.send(client, {
        type: 'error',
        message: 'goal_control requires an existing session',
        requestId: '',
      })
      return
    }
    const sess = await this.sessions.get(userId, sessionId)
    if (!sess) {
      this.send(client, { type: 'error', message: 'session not found', requestId: '' })
      return
    }
    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(sessionId, userId)
    }

    let goal = goals.get(sessionId, userId)
    let startRunPrompt: string | null = null

    try {
      switch (payload.action) {
        case 'get':
          break
        case 'set': {
          const objective = validateGoalObjective(payload.objective ?? '')
          goal = goals.setObjective(sessionId, userId, objective)
          break
        }
        case 'pause': {
          const live = this.findActiveRun(userId, sessionId)
          if (live) {
            live.run.reason = 'user_interrupt'
            live.run.ac.abort()
          }
          goal = goals.pause(sessionId, userId, 'user')
          break
        }
        case 'resume':
        case 'confirm': {
          const cur = goals.get(sessionId, userId)
          if (!cur || cur.status === 'complete' || cur.status === 'cleared') {
            this.send(client, {
              type: 'error',
              message: 'no resumable goal',
              requestId: '',
            })
            return
          }
          if (payload.action === 'confirm' && cur.status !== 'awaiting_confirm') {
            this.send(client, {
              type: 'error',
              message: 'goal is not awaiting confirm',
              requestId: '',
            })
            return
          }
          if (
            payload.action === 'resume' &&
            cur.status !== 'paused' &&
            cur.status !== 'interrupted' &&
            cur.status !== 'awaiting_confirm' &&
            cur.status !== 'clarifying' &&
            cur.status !== 'active'
          ) {
            this.send(client, {
              type: 'error',
              message: `goal status ${cur.status} cannot resume`,
              requestId: '',
            })
            return
          }
          if (
            cur.status === 'clarifying' ||
            (cur.status === 'interrupted' && cur.pursuitPhase === 'clarify')
          ) {
            goal = goals.patch(sessionId, userId, {
              status: 'clarifying',
              pauseReason: undefined,
            })
            startRunPrompt = buildGoalClarifyPrompt(goal?.objective ?? cur.objective)
          } else if (cur.status === 'awaiting_confirm') {
            goal = goals.activateForResume(sessionId, userId)
            startRunPrompt = goal ? buildGoalPursueAfterConfirmPrompt(goal) : null
          } else {
            goal = goals.activateForResume(sessionId, userId)
            startRunPrompt = goal ? buildGoalAuditPrompt(goal) : null
          }
          break
        }
        case 'clear':
          goals.clear(sessionId, userId)
          goal = null
          break
        default:
          this.send(client, {
            type: 'error',
            message: `unknown goal action: ${String(payload.action)}`,
            requestId: '',
          })
          return
      }
    } catch (err) {
      this.send(client, {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        requestId: '',
      })
      return
    }

    this.send(client, { type: 'goal_updated', sessionId, goal })
    log.info({ sessionId, userId, action: payload.action }, 'goal_control')

    if (startRunPrompt && !this.findActiveRun(userId, sessionId)) {
      const history = this.memory.getLlmMessages(sessionId, userId)
      await this.executeRun(client, {
        sessionId,
        userId,
        history: [],
        resumeMessages: [...history, { role: 'user', content: startRunPrompt }],
      })
    }
  }

  private async handlePlanControl(
    client: AuthedSocket,
    payload: Extract<AgentControlMessage, { type: 'plan_control' }>,
  ): Promise<void> {
    const userId = client.userId!
    const plans = this.plans()
    const sessionId = payload.sessionId?.trim()
    if (!sessionId || sessionId === 'new') {
      this.send(client, {
        type: 'error',
        message: 'plan_control requires an existing session',
        requestId: '',
      })
      return
    }
    const sess = await this.sessions.get(userId, sessionId)
    if (!sess) {
      this.send(client, { type: 'error', message: 'session not found', requestId: '' })
      return
    }
    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(sessionId, userId)
    }

    let plan: ReturnType<typeof plans.get> = null
    try {
      plan = applyPlanControl(plans, sessionId, userId, payload)
    } catch (err) {
      this.send(client, {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        requestId: '',
      })
      return
    }

    this.send(client, { type: 'plan_updated', sessionId, plan })
    log.info({ sessionId, userId, action: payload.action }, 'plan_control')
  }

  private async handleRun(
    client: AuthedSocket,
    payload: Extract<AgentControlMessage, { type: 'run' }>,
  ): Promise<void> {
    const { sessionId: sessionIdRaw, input, attachments, modelId, reasoningEffort } = payload
    const userId = client.userId!
    const existed = await this.sessions.get(userId, sessionIdRaw)
    const session = existed ?? (await this.sessions.create(userId))
    if (payload.goalObjective?.trim()) {
      try {
        const objective = validateGoalObjective(payload.goalObjective)
        const goal = this.goals().setObjective(session.id, userId, objective)
        this.send(client, { type: 'goal_updated', sessionId: session.id, goal })
      } catch (err) {
        this.send(client, {
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
          requestId: '',
        })
        return
      }
    }
    const hubModelId =
      modelId ?? session.activeModelId ?? (await this.llmHub.snapshot()).activeModelId ?? undefined
    const modelEntry = hubModelId ? await this.llmHub.getModelEntry(hubModelId) : null
    const resolvedReasoning = await this.llmHub.resolveReasoningEffort(
      hubModelId ?? '',
      session.reasoningEffort,
      reasoningEffort,
    )
    if (this.sessions.updateSessionMeta && hubModelId) {
      await this.sessions.updateSessionMeta(userId, session.id, {
        activeModelId: hubModelId,
        reasoningEffort: resolvedReasoning,
      })
    }
    // 标题改由模型 set_session_title；新建会话保持「新会话」占位直至工具设定
    await this.sessions.touch(userId, session.id)
    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(session.id, userId)
    }
    const already = this.findActiveRun(userId, session.id)
    if (already) {
      this.attachRunDelivery(already.requestId, already.run, client)
      this.send(client, {
        type: 'error',
        message: '该会话仍有后台运行中的任务，请等待结束或点中断后再发送',
        requestId: already.requestId,
      })
      // 仍下发 active 提示，便于前端恢复 busy
      this.send(client, {
        type: 'run_started',
        requestId: already.requestId,
        startedAt: new Date(already.run.startedAt).toISOString(),
        sessionId: session.id,
        limitTokens: already.run.limitTokens,
        thresholdTokens: already.run.thresholdTokens,
      })
      this.send(client, {
        type: 'tool_call',
        tool: 'session',
        args: { sessionId: session.id, requestId: already.requestId, background: true },
        callId: 'session',
        requestId: already.requestId,
      })
      return
    }
    const history = this.memory.getLlmMessages(session.id, userId)
    const enriched = await this.enrichForSession(session.id, input, attachments, client.accessToken)
    this.memory.appendUiMessage(session.id, userId, {
      role: 'user',
      text: input || (attachments?.map((a) => a.filename).join(', ') ?? '(附件)'),
      attachments,
    })
    this.memory.clearCheckpoint(session.id, userId)

    let runMessages: LlmMessage[] = [...history, toUserLlmMessage(enriched)]
    let compressed = false
    if (modelEntry) {
      // 若该 session 已有异步模型压缩任务（上次 run 触发、本次尚未完成）：等待其完成并合并
      const pendingTask = this.compressionTasks.get(session.id)
      if (pendingTask) {
        this.send(client, {
          type: 'context_stats',
          requestId: '',
          sessionId: session.id,
          usedTokens: estimateMessageTokens(runMessages),
          limitTokens: modelEntry.contextTokens,
          thresholdTokens: modelEntry.compressThresholdTokens,
          compressed: false,
          compressing: true,
        })
        const merged = await pendingTask.promise
        this.compressionTasks.delete(session.id)
        if (merged && merged.compressed && merged.summary) {
          // 压缩后上下文 = 压缩摘要 + system prompt + 最新用户输入（超出阈值完整上下文）
          const reminder = buildPostCompactSystemReminder({
            registry: this.registry,
            toolSurface: this.toolSurfaceForSession(session.id),
          })
          runMessages = [
            { role: 'user', content: `[上下文压缩]\n${merged.summary}` },
            { role: 'user', content: reminder },
            ...runMessages.slice(-1), // 保留最新一条（当前用户输入/超出阈值完整上下文）
          ]
          compressed = true
        }
        // 合并后 context 未压缩成功时，用原完整上下文继续
      } else {
        // 达阈值：启动异步模型压缩（取完整阈值 older 段），当前对话不阻塞，用未压缩上下文继续
        const totalTokens = estimateMessageTokens(runMessages)
        if (
          totalTokens > modelEntry.compressThresholdTokens &&
          !this.compressionTasks.has(session.id)
        ) {
          // 按 token 切分 recent（保留下限）与 older（交给压缩），避免仅条数多/单条巨大时 -8 失效
          const recentTokens = Math.max(1, Math.floor(modelEntry.compressThresholdTokens * 0.2))
          let acc = 0
          let recentStart = runMessages.length
          for (let i = runMessages.length - 1; i >= 0; i--) {
            acc += estimateMessageTokens([runMessages[i]!])
            if (acc >= recentTokens) {
              recentStart = i
              break
            }
          }
          const older = runMessages.slice(0, recentStart)
          if (older.length > 0) {
            this.send(client, {
              type: 'context_stats',
              requestId: '',
              sessionId: session.id,
              usedTokens: totalTokens,
              limitTokens: modelEntry.contextTokens,
              thresholdTokens: modelEntry.compressThresholdTokens,
              compressed: false,
              compressing: true,
            })
            const promise = modelCompressContext(this.llmHub, older, {
              hubModelId: modelEntry.id,
            }).then(
              (r) => (r.compressed ? { summary: r.summary, compressed: true } : null),
              () => null,
            )
            this.compressionTasks.set(session.id, { promise, startedAt: Date.now() })
          }
        }
      }
    }

    await this.executeRun(client, {
      sessionId: session.id,
      userId,
      resumeMessages: runMessages,
      llmOptions: {
        hubModelId,
        reasoningEffort: resolvedReasoning,
      },
      contextStats: modelEntry
        ? {
            usedTokens: estimateMessageTokens(runMessages),
            limitTokens: modelEntry.contextTokens,
            thresholdTokens: modelEntry.compressThresholdTokens,
            compressed,
          }
        : undefined,
    })
  }

  private async handleResume(
    client: AuthedSocket,
    payload: Extract<AgentControlMessage, { type: 'resume' }>,
  ): Promise<void> {
    const { sessionId, requestId: requestIdHint, modelId, reasoningEffort } = payload
    const userId = client.userId!
    const session = await this.sessions.get(userId, sessionId)
    if (!session) {
      this.send(client, {
        type: 'error',
        message: 'session not found',
        requestId: requestIdHint ?? '',
      })
      return
    }
    const cp = this.memory.getCheckpoint(session.id, userId)
    if (!cp || (requestIdHint && cp.requestId !== requestIdHint)) {
      this.send(client, {
        type: 'error',
        message: 'no resumable checkpoint',
        requestId: requestIdHint ?? '',
      })
      return
    }

    const llmOpts = await this.resolveLlmOptionsForRun(userId, session.id, {
      hubModelId: modelId,
      reasoningEffort,
      persistMeta: true,
    })

    if (cp.status === 'awaiting_hitl' && cp.pendingHitl) {
      // 仍在等 HITL：重新下发 prompt；用户回复后把 tool 结果拼进 messages 再续跑
      const requestId = cp.requestId
      this.send(client, {
        type: 'tool_call',
        tool: 'session',
        args: { sessionId: session.id, requestId, resumable: true },
        callId: 'session',
        requestId,
      })
      this.send(client, {
        type: 'human_in_the_loop',
        prompt: cp.pendingHitl.prompt,
        callId: cp.pendingHitl.callId,
        requestId,
        sessionId: session.id,
        kind: cp.pendingHitl.kind,
        shell: cp.pendingHitl.shell,
        workspace: cp.pendingHitl.workspace,
        plan: cp.pendingHitl.plan,
        present: cp.pendingHitl.present,
      })
      this.hitlIndex.set(cp.pendingHitl.callId, {
        userId,
        sessionId: session.id,
        requestId,
      })
      const callId = cp.pendingHitl.callId
      const response = await new Promise<string>((resolve) => {
        this.pendingHtl.set(callId, resolve)
      })
      this.hitlIndex.delete(callId)
      if (!response) {
        // 再次断线/中断：保持 awaiting_hitl checkpoint
        return
      }
      this.broadcastToUser(userId, {
        type: 'hitl_resolved',
        callId,
        sessionId: session.id,
        requestId,
      })
      presentArtifactStore.scheduleDrop(callId)
      const messages: LlmMessage[] = [
        ...cp.messages,
        { role: 'tool', tool_call_id: callId, content: response },
      ]
      this.memory.appendUiMessage(session.id, userId, {
        role: 'assistant',
        text: `→ ${response}`,
      })
      this.memory.clearCheckpoint(session.id, userId)
      await this.executeRun(client, {
        sessionId: session.id,
        userId,
        history: [],
        input: undefined,
        resumeMessages: messages,
        requestId,
        llmOptions: llmOpts.llmOptions,
        contextStats: llmOpts.contextStats,
      })
      return
    }

    if (cp.status === 'interrupted') {
      let messages = [...cp.messages]
      if (cp.partialAssistantText) {
        messages = [...messages, { role: 'assistant', content: cp.partialAssistantText }]
        this.memory.appendUiMessage(session.id, userId, {
          role: 'assistant',
          text: `${cp.partialAssistantText}\n[已中断，续跑中…]`,
        })
      }
      this.memory.clearCheckpoint(session.id, userId)
      // 续跑：在已有上下文上让模型继续（追加一条 system/user 提示）
      const continueHint = '[系统] 上次生成被中断，请基于已有上下文继续完成回答。'
      messages.push({ role: 'user', content: continueHint })
      this.memory.appendUiMessage(session.id, userId, { role: 'system', text: continueHint })
      await this.executeRun(client, {
        sessionId: session.id,
        userId,
        history: [],
        input: undefined,
        resumeMessages: messages,
        requestId: cp.requestId,
        llmOptions: llmOpts.llmOptions,
        contextStats: llmOpts.contextStats,
      })
      return
    }

    this.send(client, {
      type: 'error',
      message: `checkpoint status not resumable: ${cp.status}`,
      requestId: cp.requestId,
    })
  }

  private async handleRegenerate(
    client: AuthedSocket,
    payload: Extract<AgentControlMessage, { type: 'regenerate' }>,
  ): Promise<void> {
    const { sessionId, modelId, reasoningEffort } = payload
    const userId = client.userId!
    if (!sessionId || sessionId === 'new') {
      this.send(client, {
        type: 'error',
        message: 'regenerate requires an existing session',
        requestId: '',
      })
      return
    }
    const session = await this.sessions.get(userId, sessionId)
    if (!session) {
      this.send(client, { type: 'error', message: 'session not found', requestId: '' })
      return
    }
    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(session.id, userId)
    }
    await this.abortSessionRun(userId, session.id, 'regenerate')

    const llmTrimmed = trimToLastUserTurn(this.memory.getLlmMessages(session.id, userId))
    const uiTrimmed = trimToLastUserTurn(this.memory.getUiMessages(session.id, userId))
    if (!llmTrimmed) {
      this.send(client, { type: 'error', message: '没有可重新生成的用户消息', requestId: '' })
      return
    }
    this.memory.setLlmMessages(session.id, userId, llmTrimmed)
    if (uiTrimmed) this.memory.setUiMessages(session.id, userId, uiTrimmed)
    this.memory.clearCheckpoint(session.id, userId)

    const hubModelId =
      modelId ?? session.activeModelId ?? (await this.llmHub.snapshot()).activeModelId ?? undefined
    const modelEntry = hubModelId ? await this.llmHub.getModelEntry(hubModelId) : null
    const resolvedReasoning = await this.llmHub.resolveReasoningEffort(
      hubModelId ?? '',
      session.reasoningEffort,
      reasoningEffort,
    )
    if (this.sessions.updateSessionMeta && hubModelId) {
      await this.sessions.updateSessionMeta(userId, session.id, {
        activeModelId: hubModelId,
        reasoningEffort: resolvedReasoning,
      })
    }
    await this.sessions.touch(userId, session.id)

    let runMessages = llmTrimmed
    let compressed = false
    if (modelEntry) {
      const compressSurface = this.toolSurfaceForSession(session.id)
      const result = compressContextIfNeeded(runMessages, {
        thresholdTokens: modelEntry.compressThresholdTokens,
        contextLimitTokens: modelEntry.contextTokens,
        agentsMdReminder:
          buildAgentsMdReminderForWorkspace(
            multiWorkspaceEnabled() && session.workspaceId
              ? ((await this.workspaces.get(userId, session.workspaceId))?.primaryRoot ??
                  this.workspaceSettings.peekWorkspaceRoot())
              : this.workspaceSettings.peekWorkspaceRoot(),
          ) ?? undefined,
        systemReminder: buildPostCompactSystemReminder({
          registry: this.registry,
          toolSurface: compressSurface,
        }),
      })
      runMessages = result.messages
      compressed = result.compressed
    }

    log.info({ sessionId: session.id, userId, llmLen: runMessages.length }, 'regenerate last turn')
    await this.executeRun(client, {
      sessionId: session.id,
      userId,
      resumeMessages: runMessages,
      llmOptions: {
        hubModelId,
        reasoningEffort: resolvedReasoning,
      },
      contextStats: modelEntry
        ? {
            usedTokens: estimateMessageTokens(runMessages),
            limitTokens: modelEntry.contextTokens,
            thresholdTokens: modelEntry.compressThresholdTokens,
            compressed,
          }
        : undefined,
    })
  }

  /** 后台 subagent 完成回调：自动唤醒主对话。
   * - 会话有活跃 run → 入队 ActionQueue（排队插队、绝不覆盖），等当前 run 轮次消费；
   * - 无活跃 run → 以目标任务的提示直接起新 run 续跑（经服务端接口直接发送，不用用户气泡）。
   */
  private async handleSubagentWake(payload: {
    userId: string
    sessionId: string
    runId: string
    results: Array<{ id: string; ok: boolean; text?: string; error?: string }>
    submittedAt: number
    finishedAt: number
  }): Promise<void> {
    const { userId, sessionId } = payload
    if (!userId || !sessionId) {
      log.warn({ userId, sessionId }, 'subagent wake: missing userId/sessionId, skipped')
      return
    }
    const okCount = payload.results.filter((r) => r.ok).length
    const failCount = payload.results.length - okCount
    const summary =
      payload.results.length === 0
        ? '后台 subagent 任务无结果'
        : `后台 subagent 任务已完成（${okCount} 成功${failCount > 0 ? `，${failCount} 失败` : ''}）。`
    const wakePrompt = `（后台 subagent 已完成：${okCount} 成功${failCount > 0 ? `，${failCount} 失败` : ''}）请基于子任务结果继续处理。`
    // 子任务结果摘要：并入 LLM 上下文（入队时随消息进入模型；直接续跑时走 systemPrompt 注入）。
    // 均不落 UI 消息列表，前端不展示摘要/指令气泡。
    const summaryForLlm = summary
      ? `[后台子任务结果，仅供模型参考，勿向用户复述本段]\n${summary}`
      : ''
    const live = this.findActiveRun(userId, sessionId)
    if (live && live.run.actionQueue) {
      // 会话正在运行：入队插队（绝不覆盖、不丢失），等当前 run 轮次消费
      live.run.actionQueue.pushUser(
        summaryForLlm ? `${wakePrompt}\n\n${summaryForLlm}` : wakePrompt,
      )
      log.info(
        {
          userId,
          sessionId,
          runId: payload.runId,
          event: 'subagent.wake.queued',
          okCount,
          failCount,
        },
        'subagent wake: queued into active run',
      )
      return
    }
    // 无活跃 run：直接起新 run 续跑（经服务端接口直接发送），子任务结果仅注入 LLM、不落 UI 用户气泡
    log.info(
      { userId, sessionId, runId: payload.runId, event: 'subagent.wake.run', okCount, failCount },
      'subagent wake: starting new run',
    )
    await this.runDirect(userId, sessionId, wakePrompt, { injectOnly: summary })
  }

  /** scheduler 到点回调：经服务端接口直接唤醒对话执行目标任务（不用用户气泡）。
   * 若该会话已有 run 在跑 → 入队排队（绝不覆盖），等当前 run 轮次消费。
   */
  private async handleSchedulerTick(job: {
    id: string
    userId: string
    sessionId: string
    task: string
    runAt: number
    intervalMs?: number
    createdAt: number
  }): Promise<void> {
    const { userId, sessionId, task } = job
    if (!userId || !sessionId || !task) {
      log.warn({ jobId: job.id, userId, sessionId }, 'scheduler tick: missing fields, skipped')
      return
    }
    const prompt = `（定时任务到点）请执行目标任务：${task}`
    const live = this.findActiveRun(userId, sessionId)
    if (live && live.run.actionQueue) {
      // 到点该会话已有 run 在跑：入队排队（绝不覆盖、不丢失）
      live.run.actionQueue.pushUser(prompt)
      log.info(
        { userId, sessionId, jobId: job.id, event: 'scheduler.tick.queued' },
        'scheduler tick: queued into active run',
      )
      return
    }
    log.info(
      { userId, sessionId, jobId: job.id, event: 'scheduler.tick.run' },
      'scheduler tick: starting new run',
    )
    // 与 subagent 唤醒一致：目标指令仅注入 LLM、不落 UI 用户气泡（不掩盖对话，只展示主对话苏醒后的回复）
    await this.runDirect(userId, sessionId, prompt, {
      injectOnly: '定时任务已到点，等待主对话执行目标任务。',
    })
  }

  /** 经服务端接口直接执行一轮对话（无客户端 WS 触发），相当于用户已发送 input。
   *  opts.injectOnly：仅把该文本注入 LLM 上下文（不落 UI 用户气泡、不展示给前端）；
   *  用于 subagent 唤醒——子任务结果只在主对话苏醒后的回复中体现，不回显系统指令气泡。
   */
  private async runDirect(
    userId: string,
    sessionId: string,
    input: string,
    opts?: { injectOnly?: string },
  ): Promise<void> {
    try {
      const existed = await this.sessions.get(userId, sessionId)
      const session = existed ?? (await this.sessions.create(userId))
      if (this.memory instanceof PrismaConversationMemory) {
        await this.memory.hydrate(session.id, userId)
      }
      const llmOpts = await this.resolveLlmOptionsForRun(userId, session.id, { persistMeta: false })
      const history = this.memory.getLlmMessages(session.id, userId)
      const runMessages: LlmMessage[] = [...history, { role: 'user' as const, content: input }]
      // 唤醒注入（subagent 结果摘要 / 定时任务目标）作为 system 指令传给 executeRun，
      // 由 buildAgentSystemPrompt 拼进本轮 system prompt——模型可见、绝不落 UI 消息列表。
      // injectOnly 模式：唤醒指令只进 LLM 上下文、不落 UI 用户气泡（前端不展示 subagent 带回的消息/系统指令，
      // 只展示主对话苏醒后正常生成的一条助手回复）。非 injectOnly（罕见兜底）仍照常落一条 user 气泡。
      if (!opts?.injectOnly) {
        this.memory.appendUiMessage(session.id, userId, {
          role: 'user',
          text: input,
        })
      }
      this.memory.clearCheckpoint(session.id, userId)
      const delivery = this.findUserSocket(userId)
      await this.executeRun(delivery, {
        sessionId: session.id,
        userId,
        resumeMessages: runMessages,
        llmOptions: llmOpts.llmOptions,
        contextStats: llmOpts.contextStats,
        wakeInject: opts?.injectOnly
          ? `[内部指令·仅供模型参考，请勿向用户复述或展示本段]\n${opts.injectOnly}`
          : undefined,
      })
    } catch (err) {
      log.error(
        { userId, sessionId, err: err instanceof Error ? err.message : String(err) },
        'runDirect failed',
      )
    }
  }

  /** 找该用户任意在线 socket 作为 delivery（无在线则 null，后台续跑）。 */
  private findUserSocket(userId: string): AuthedSocket | null {
    if (!this.server) return null
    for (const client of this.server.clients as Iterable<WebSocket>) {
      const sock = client as AuthedSocket
      if (client.readyState === OPEN && sock.userId === userId) return sock
    }
    return null
  }

  private async abortSessionRun(
    userId: string,
    sessionId: string,
    reason: ActiveRun['reason'],
  ): Promise<void> {
    const live = this.findActiveRun(userId, sessionId)
    if (!live) return
    live.run.reason = reason
    live.run.ac.abort()
    if (live.run.pendingHitl) {
      const resolve = this.pendingHtl.get(live.run.pendingHitl.callId)
      resolve?.('')
      this.pendingHtl.delete(live.run.pendingHitl.callId)
    }
    const start = Date.now()
    while (this.findActiveRun(userId, sessionId) && Date.now() - start < 8000) {
      await new Promise((r) => setTimeout(r, 30))
    }
  }

  private async executeRun(
    client: AuthedSocket | null,
    opts: {
      sessionId: string
      userId: string
      history?: LlmMessage[]
      input?: string
      resumeMessages?: LlmMessage[]
      requestId?: string
      llmOptions?: import('../business/llm-provider').LlmStreamOptions
      contextStats?: {
        usedTokens: number
        limitTokens: number
        thresholdTokens: number
        compressed: boolean
      }
      /** 唤醒注入（subagent/scheduler）：作为额外 system 指令注入本轮 LLM 上下文，不落 UI 消息列表 */
      wakeInject?: string
    },
  ): Promise<void> {
    const requestId = opts.requestId ?? crypto.randomUUID()
    const startedAt = Date.now()
    const ac = new AbortController()
    const resolved = await this.resolveLlmOptionsForRun(opts.userId, opts.sessionId, {
      hubModelId: opts.llmOptions?.hubModelId,
      reasoningEffort: opts.llmOptions?.reasoningEffort,
      persistMeta: false,
    })
    const mergedLlm = {
      ...opts.llmOptions,
      hubModelId: resolved.llmOptions.hubModelId,
      reasoningEffort: resolved.llmOptions.reasoningEffort,
    }
    const initialMessages: LlmMessage[] = opts.resumeMessages ?? [
      ...(opts.history ?? []),
      ...(opts.input ? [{ role: 'user' as const, content: opts.input }] : []),
    ]
    const modelEntry = mergedLlm.hubModelId
      ? await this.llmHub.getModelEntry(mergedLlm.hubModelId)
      : null
    /** run 期间冻结的上下文限制（对话结束前不随模型配置变更） */
    const contextSnapshot = modelEntry
      ? {
          limitTokens: modelEntry.contextTokens,
          thresholdTokens: modelEntry.compressThresholdTokens,
          compressed: opts.contextStats?.compressed ?? false,
        }
      : opts.contextStats
        ? {
            limitTokens: opts.contextStats.limitTokens,
            thresholdTokens: opts.contextStats.thresholdTokens,
            compressed: opts.contextStats.compressed,
          }
        : null
    const contextStats = contextSnapshot
      ? {
          usedTokens: estimateMessageTokens(initialMessages),
          ...contextSnapshot,
        }
      : (opts.contextStats ?? resolved.contextStats)
    const run: ActiveRun = {
      ac,
      sessionId: opts.sessionId,
      userId: opts.userId,
      startedAt,
      limitTokens: contextSnapshot?.limitTokens,
      thresholdTokens: contextSnapshot?.thresholdTokens,
      messages: initialMessages,
      partialAssistantText: '',
      partialUiText: '',
      uiBlocks: [],
      actionQueue: new ActionQueue(),
      reason: 'client_abort',
      delivery: client,
      liveDraft: true,
    }
    this.activeRuns.set(requestId, run)
    if (client) this.socketRuns.get(client)?.add(requestId)

    const pendingCallIds = new Set<string>()
    /** done 事件是否已到达（到达时 run-stream-effects 已落 outcome=done，finally 不再补落） */
    let hadDone = false
    /** run 内硬上限（上下文超窗口 90%）触发标记：finally 据此走压缩续跑 */
    let contextHardLimited = false
    log.info(
      {
        requestId,
        sessionId: opts.sessionId,
        userId: opts.userId,
        historyLen: opts.history?.length ?? 0,
        resume: !!opts.resumeMessages,
        reasoningEffort: mergedLlm.reasoningEffort,
        hubModelId: mergedLlm.hubModelId,
      },
      'run started',
    )

    this.runs.startRun({
      sessionId: opts.sessionId,
      userId: opts.userId,
      requestId,
      contextLimit: contextStats?.limitTokens,
    })

    this.sendToDelivery(run, {
      type: 'run_started',
      requestId,
      startedAt: new Date(startedAt).toISOString(),
      sessionId: opts.sessionId,
      limitTokens: contextSnapshot?.limitTokens,
      thresholdTokens: contextSnapshot?.thresholdTokens,
    })
    const emitContextStats = (): void => {
      if (!contextSnapshot) return
      this.sendToDelivery(run, {
        type: 'context_stats',
        requestId,
        sessionId: opts.sessionId,
        usedTokens: estimateMessageTokens(run.messages),
        limitTokens: contextSnapshot.limitTokens,
        thresholdTokens: contextSnapshot.thresholdTokens,
        compressed: contextSnapshot.compressed,
      })
    }
    const emitRecalculatedContextStats = async (): Promise<void> => {
      // 策略：limit/threshold 在 run 开始时已冻结（contextSnapshot），对话内不再随模型配置变更；
      // 改模型配置需新开对话才生效。故此处仅刷新 usedTokens/compressed，limit/threshold 保持冻结值。
      if (!this.liveDelivery(run)) return
      const messages = this.memory.getLlmMessages(opts.sessionId, opts.userId)
      this.sendToDelivery(run, {
        type: 'context_stats',
        requestId,
        sessionId: opts.sessionId,
        usedTokens: estimateMessageTokens(messages),
        limitTokens: contextSnapshot?.limitTokens ?? 0,
        thresholdTokens: contextSnapshot?.thresholdTokens ?? 0,
        compressed: contextSnapshot?.compressed ?? false,
      })
    }
    emitContextStats()

    this.sendToDelivery(run, {
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: opts.sessionId, requestId },
      callId: 'session',
      requestId,
    })

    let assistantUi = ''
    let uiBlocks: SessionAssistantBlock[] = []
    let completed = false
    const coalescer = new StreamTextCoalescer('token', TOKEN_COALESCE_MS, (ev) => {
      this.sendToDelivery(run, ev)
    })
    const thinkingCoalescer = new StreamTextCoalescer('thinking', TOKEN_COALESCE_MS, (ev) => {
      this.sendToDelivery(run, ev)
    })
    run.tokenCoalescer = coalescer
    run.thinkingCoalescer = thinkingCoalescer

    const sessionRec = await this.sessions.get(opts.userId, opts.sessionId)
    const project =
      sessionRec?.workspaceId && multiWorkspaceEnabled()
        ? await this.workspaces.get(opts.userId, sessionRec.workspaceId)
        : undefined
    const execRoots = resolveExecutionRoots({
      enabled: multiWorkspaceEnabled(),
      globalRoot: this.workspaceSettings.peekWorkspaceRoot(),
      project: project
        ? {
            id: project.id,
            name: project.name,
            primaryRoot: project.primaryRoot,
            extraRoots: project.extraRoots,
            remoteTargetId: project.remoteTargetId,
          }
        : null,
      sessionRemoteTargetId: sessionRec?.remoteTargetId,
    })
    const effectiveRemoteId = execRoots.remoteTargetId
    const remoteWorkspaceRoot = effectiveRemoteId
      ? this.remote.getTarget(effectiveRemoteId)?.remoteWorkspaceRoot
      : undefined
    const boundId = sessionRec?.boundWorkflowTemplateId?.trim()
    const boundTemplate = boundId ? await this.workflowTemplates.get(opts.userId, boundId) : null
    const fillSlots = boundTemplate ? await extractFillSlots(boundTemplate.prompt) : []
    const toolSurface = this.toolSurfaceForSession(opts.sessionId)
    const execCwd = remoteWorkspaceRoot ?? execRoots.primaryRoot
    const wsSettings = await this.workspaceSettings.get()
    const allowCustomCwd = Boolean(wsSettings.shell.allowCustomCwd)
    const getTools = () =>
      annotateShellExecTools(
        filterToolsForSession(toolSurface.toOpenAiTools(), {
          bound: Boolean(boundTemplate),
          fillSlots,
          templateName: boundTemplate?.name,
        }),
        { defaultCwd: execCwd, allowCustomCwd },
      )
    const agentsMdReminder = buildAgentsMdReminderForWorkspace(execCwd)
    const systemPrompt = await buildAgentSystemPrompt({
      registry: this.registry,
      toolSurface,
      boundTemplate,
      fillSlots,
      contextCompressed: contextSnapshot?.compressed ?? false,
      sessionTitle: sessionRec?.title,
      primaryRoot: execCwd,
      writableRoots: remoteWorkspaceRoot ? [remoteWorkspaceRoot] : execRoots.writableRoots,
      remoteLabel: effectiveRemoteId ? `remote:${effectiveRemoteId}` : undefined,
      allowCustomCwd,
      agentsMdReminder: agentsMdReminder ?? undefined,
      // 唤醒注入：仅模型可见的内部指令（subagent 结果 / 定时任务目标），绝不作为会话消息展示
      extraSystem: opts.wakeInject,
    })

    try {
      const goals = this.goals()
      let pursuitMessages: LlmMessage[] | undefined = opts.resumeMessages
      let pursuitInput: string | undefined = opts.resumeMessages ? undefined : opts.input
      let pursuitHistory: LlmMessage[] | undefined = opts.resumeMessages ? undefined : opts.history
      let pursuitIteration = 0
      let goalCompleted = false
      let tokensAtIterationStart = estimateMessageTokens(run.messages)

      const forwardEvent = (event: AgentStreamEvent, deferDone: boolean): void => {
        const streamState: RunStreamState = { assistantUi, uiBlocks, completed }
        const outcome = applyRunStreamEvent(event, streamState, {
          requestId,
          sessionId: opts.sessionId,
          userId: opts.userId,
          startedAt,
          run,
          contextCompressed: contextSnapshot?.compressed,
          memory: this.memory,
          runs: this.runs,
          deferDone,
          persistInterruptedCheckpoint: () => this.persistInterruptedCheckpoint(requestId, run),
          saveFailedCheckpoint: () =>
            this.saveCheckpoint(
              failedCheckpointPayload(requestId, opts.sessionId, opts.userId, run.messages),
            ),
        })
        assistantUi = streamState.assistantUi
        uiBlocks = streamState.uiBlocks
        completed = streamState.completed
        run.partialUiText = assistantUi
        run.uiBlocks = uiBlocks
        if (run.liveDraft && (assistantUi || uiBlocks.length)) {
          this.scheduleInProgressPersist(requestId, run)
        }

        if (outcome.action === 'skip_send') return

        if (outcome.event.type === 'token') {
          thinkingCoalescer.flush()
          coalescer.push(outcome.event)
          return
        }

        if (outcome.event.type === 'thinking') {
          coalescer.flush()
          thinkingCoalescer.push(outcome.event)
          return
        }

        thinkingCoalescer.flush()
        coalescer.flush()
        const toSend =
          outcome.event.type === 'human_in_the_loop'
            ? { ...outcome.event, sessionId: opts.sessionId }
            : outcome.event
        this.sendToDelivery(run, toSend)
        if (outcome.after === 'run_timing') {
          const elapsedMs = Date.now() - startedAt
          this.sendToDelivery(run, {
            type: 'run_timing',
            requestId,
            elapsedMs,
            endedAt: new Date().toISOString(),
          })
        }
      }

      /** run 内硬上限触发：终止本轮循环（runner 不再投 done/error），在 finally 走正常中断收尾 → 压缩 → 同会话自动续跑 */
      const triggerContextHardLimit = (): void => {
        contextHardLimited = true
        run.reason = 'client_abort'
        ac.abort()
      }

      pursuitLoop: while (true) {
        let roundToolCalls = 0
        let gotDone = false

        for await (const event of this.runner.run({
          input: pursuitInput,
          history: pursuitHistory,
          messages: pursuitMessages,
          requestId,
          sessionId: opts.sessionId,
          userId: opts.userId,
          signal: ac.signal,
          tools: getTools,
          toolSurface,
          actionQueue: run.actionQueue,
          interruptReason: run.reason,
          sandboxRoot: remoteWorkspaceRoot ?? execRoots.primaryRoot,
          writableRoots: remoteWorkspaceRoot ? [remoteWorkspaceRoot] : execRoots.writableRoots,
          remoteTargetId: effectiveRemoteId,
          remoteWorkspaceRoot,
          shellProxy: wsSettings.shellProxy,
          llmOptions: {
            ...mergedLlm,
            systemPrompt,
          },
          onMessagesUpdate: (msgs) => {
            run.messages = msgs
            this.memory.setLlmMessages(opts.sessionId, opts.userId, msgs)
            emitContextStats()
          },
          onPartialText: (text) => {
            run.partialAssistantText = text
          },
          onContextLimit: () => {
            // 超过模型窗口 90%：强行终止后端发送，走中断收尾（不抛错、不投 error/done）。
            // 压缩后（contextSnapshot.compressed=true）不再触发，避免压缩无效时无限递归。
            if (
              contextSnapshot &&
              !contextSnapshot.compressed &&
              estimateMessageTokens(run.messages) >
                contextSnapshot.limitTokens * CONTEXT_HARD_LIMIT_RATIO
            ) {
              triggerContextHardLimit()
            }
          },
          onHtl: (hitl) => {
            const hitlWithSession: PendingHitl = {
              ...hitl,
              sessionId: opts.sessionId,
            }
            run.pendingHitl = hitlWithSession
            this.hitlIndex.set(hitl.callId, {
              userId: opts.userId,
              sessionId: opts.sessionId,
              requestId,
            })
            this.saveCheckpoint({
              requestId,
              sessionId: opts.sessionId,
              userId: opts.userId,
              status: 'awaiting_hitl',
              messages: run.messages,
              pendingHitl: hitlWithSession,
              updatedAt: new Date().toISOString(),
            })
            return new Promise<string>((resolve) => {
              pendingCallIds.add(hitl.callId)
              let settled = false
              let cancelPlanTimer: (() => void) | undefined
              const finish = (response: string) => {
                if (settled) return
                settled = true
                cancelPlanTimer?.()
                run.pendingHitl = undefined
                this.hitlIndex.delete(hitl.callId)
                this.pendingHtl.delete(hitl.callId)
                this.notifyHitlResolved({
                  userId: opts.userId,
                  sessionId: opts.sessionId,
                  requestId,
                  callId: hitl.callId,
                  messages: run.messages,
                })
                resolve(response)
              }
              this.pendingHtl.set(hitl.callId, finish)
              if (hitl.kind === 'plan_approval') {
                const ms = hitl.plan?.timeoutMs ?? PLAN_HITL_TIMEOUT_MS
                cancelPlanTimer = schedulePlanApprovalTimeout({
                  timeoutMs: ms,
                  onApprove: (response) => {
                    log.info({ callId: hitl.callId, ms }, 'plan_approval timeout → auto approve')
                    finish(response)
                  },
                })
              }
            })
          },
        })) {
          // 硬上限续跑：忽略 interrupted 事件（不 forward），保持前端原 streaming 气泡继续
          if (contextHardLimited && event.type === 'interrupted') continue
          if (event.type === 'tool_call' && event.tool !== 'session') roundToolCalls++
          if (event.type === 'tool_result') {
            goalCompleted = goalCompleted || parseUpdateGoalComplete(event.result)
            const linked = [...run.messages]
              .reverse()
              .find((m) => m.role === 'assistant')
              ?.tool_calls?.find((t) => t.id === event.callId)
            if (linked && (PLAN_TOOL_NAMES as readonly string[]).includes(linked.function.name)) {
              this.sendToDelivery(run, {
                type: 'plan_updated',
                sessionId: opts.sessionId,
                plan: this.plans().get(opts.sessionId, opts.userId),
              })
            }
            if (linked && linked.function.name.startsWith('cmd::goal::')) {
              this.sendToDelivery(run, {
                type: 'goal_updated',
                sessionId: opts.sessionId,
                goal: goals.get(opts.sessionId, opts.userId),
              })
            }
          }

          if (event.type === 'done') {
            gotDone = true
            const tokensNow = estimateMessageTokens(run.messages)
            goals.recordTurn(
              opts.sessionId,
              opts.userId,
              tokensNow - tokensAtIterationStart,
              startedAt,
            )
            tokensAtIterationStart = tokensNow

            const activeGoal = goals.get(opts.sessionId, opts.userId)
            const activePlan = this.plans().get(opts.sessionId, opts.userId)
            const decision = decidePursuitContinuation({
              goal: activeGoal,
              plan: activePlan,
              iteration: pursuitIteration,
              roundToolCalls,
              goalCompleted,
              aborted: ac.signal.aborted,
              recordGoalIteration: () => goals.recordIteration(opts.sessionId, opts.userId),
              setGoalPursuitPhase: (phase) =>
                goals.setPursuitPhase(opts.sessionId, opts.userId, phase),
            })

            if (decision.kind === 'goal') {
              forwardEvent(event, true)
              if (decision.updatedGoal) {
                this.sendToDelivery(run, {
                  type: 'goal_updated',
                  sessionId: opts.sessionId,
                  goal: decision.updatedGoal,
                })
                this.sendToDelivery(run, {
                  type: 'goal_iteration',
                  requestId,
                  iteration: decision.updatedGoal.iterationCount,
                })
              }
              pursuitIteration++
              pursuitMessages = [...run.messages, { role: 'user', content: decision.prompt }]
              pursuitInput = undefined
              pursuitHistory = undefined
              continue pursuitLoop
            }

            if (decision.kind === 'plan') {
              forwardEvent(event, true)
              const latestPlan = this.plans().get(opts.sessionId, opts.userId) ?? decision.plan
              this.sendToDelivery(run, {
                type: 'plan_updated',
                sessionId: opts.sessionId,
                plan: latestPlan,
              })
              pursuitIteration++
              pursuitMessages = [
                ...run.messages,
                { role: 'user', content: buildPlanContinuationPrompt(latestPlan) },
              ]
              pursuitInput = undefined
              pursuitHistory = undefined
              continue pursuitLoop
            }

            if (goalCompleted && activeGoal) {
              const completedGoal = goals.get(opts.sessionId, opts.userId)
              this.sendToDelivery(run, {
                type: 'goal_updated',
                sessionId: opts.sessionId,
                goal: completedGoal,
              })
            }

            if (decision.kind === 'stop' && decision.interruptGoal) {
              const stalled = goals.markInterrupted(
                opts.sessionId,
                opts.userId,
                decision.interruptGoal,
              )
              this.sendToDelivery(run, {
                type: 'goal_updated',
                sessionId: opts.sessionId,
                goal: stalled,
              })
            }

            // 最终 done 已经 run-stream-effects 落 outcome=done；标记后 finally 不再补落
            hadDone = true
            forwardEvent(event, false)
            break pursuitLoop
          }

          forwardEvent(event, false)
        }

        if (!gotDone) break pursuitLoop
        break
      }
      thinkingCoalescer.flush()
      coalescer.flush()
      log.info({ requestId, completed, contextHardLimited }, 'run finished')
    } catch (err) {
      thinkingCoalescer.flush()
      coalescer.flush()
      log.error({ requestId, err: err instanceof Error ? err.message : String(err) }, 'run failed')
    } finally {
      this.clearInProgressTimer(run)
      if (run.liveDraft) this.persistInProgressNow(requestId, run)
      await emitRecalculatedContextStats()
      // 对话主动触发：run 收尾（无论 done/interrupted/error 均在此）广播 run_ended，
      // 带 sessionId，让该会话所有相关调用收尾 + 前端运行态无条件转换（不依赖请求绑定/切换）
      // 意外中断判定：仅当 run 被中止 且 非用户 UI 按键中断（user_interrupt）才算意外（红）；
      // 用户主动按键中断视为正常收尾（灰）；正常完成亦为 done。此处与广播一致，持久化该结局。
      const runOutcome: 'done' | 'interrupted' =
        ac.signal.aborted && run.reason !== 'user_interrupt' ? 'interrupted' : 'done'
      if (!hadDone) {
        // 未走 done 事件收尾（中断/异常/断线）：补落一次结局，保证「正常结束 vs 意外中断」可持久查询
        this.runs.finishRun({
          requestId,
          durationMs: Date.now() - startedAt,
          contextTokensUsed: estimateMessageTokens(run.messages),
          compressed: contextSnapshot?.compressed ?? false,
          outcome: runOutcome,
        })
      }
      if (!contextHardLimited) {
        this.broadcastToUser(run.userId, {
          type: 'run_ended',
          sessionId: run.sessionId,
          requestId,
          outcome: runOutcome,
        })
      }
      if (!contextHardLimited) {
        this.publishStalledGoal(
          run.sessionId,
          run.userId,
          run.reason === 'disconnect' ? 'disconnect' : 'interrupt',
        )
      }
      // 对话结束：清空运行动作队列
      run.actionQueue?.clear()
      this.activeRuns.delete(requestId)
      const sock = run.delivery ?? client
      if (sock) this.socketRuns.get(sock)?.delete(requestId)
      if (client) this.socketRuns.get(client)?.delete(requestId)
      for (const cid of pendingCallIds) {
        this.pendingHtl.delete(cid)
      }
      // 硬上限触发：同一会话自动续跑 —— 压缩全量 memory → 落 checkpoint → 复用原 requestId/delivery
      // 继续执行。压缩上下文与「断开的上下文」一起作为下一段输入的 LLM 上下文，前端对话无缝继续。
      if (contextHardLimited) {
        await this.rolloverAfterContextLimit(client ?? run.delivery, opts, requestId, run)
      }
    }
  }

  /**
   * 硬上限续跑：上下文超窗口 90% 后调用。
   * 1) 以全量 memory 做抽取式压缩（不调 LLM、不阻塞；keepRecent 按窗口比例动态放大，
   *    保证摘要 + recent 落在 ~45% 窗口内，为后续输出留空间）；
   * 2) 压缩上下文（摘要 + 断点续跑提示）写回 memory + checkpoint（status=interrupted，
   *    前端可见断点条；压缩后 LLM 上下文已在 memory，resume 不丢失）；
   * 3) 复用原 requestId / 同一 delivery，以压缩后的消息续跑 executeRun —— 前端请求绑定、
   *    busy、assistant 气泡全部延续，不产生新请求绑定错乱。
   */
  private async rolloverAfterContextLimit(
    client: AuthedSocket | null,
    opts: Parameters<AgentGateway['executeRun']>[1],
    requestId: string,
    run: ActiveRun,
  ): Promise<void> {
    const userId = opts.userId
    const sessionId = opts.sessionId
    const modelEntry = opts.llmOptions?.hubModelId
      ? await this.llmHub.getModelEntry(opts.llmOptions.hubModelId)
      : null
    const limitTokens = modelEntry?.contextTokens ?? contextSnapshotLimitTokens(opts)
    const thresholdTokens = modelEntry?.compressThresholdTokens ?? Math.floor(limitTokens * 0.8)
    log.info(
      {
        sessionId,
        userId,
        requestId,
        limitTokens,
        contextTokensUsed: estimateMessageTokens(run.messages),
        event: 'context.hardlimit.rollover.start',
      },
      'context hard limit reached; compressing and continuing',
    )
    this.sendToDelivery(run, {
      type: 'context_stats',
      requestId,
      sessionId,
      usedTokens: estimateMessageTokens(run.messages),
      limitTokens,
      thresholdTokens,
      compressed: false,
      compressing: true,
    })

    const fullMessages = this.memory.getLlmMessages(sessionId, userId)
    // 压缩 recent 保留下限：随窗口线性放大，避免窗口大时只留 8 条导致上下文过短
    const keepRecent = Math.max(8, Math.min(64, Math.floor(limitTokens * 0.01)))
    const sessRec = await this.sessions.get(userId, sessionId)
    const compressRoot =
      multiWorkspaceEnabled() && sessRec?.workspaceId
        ? ((await this.workspaces.get(userId, sessRec.workspaceId))?.primaryRoot ??
          this.workspaceSettings.peekWorkspaceRoot())
        : this.workspaceSettings.peekWorkspaceRoot()
    const result = compressContextIfNeeded(fullMessages, {
      thresholdTokens,
      contextLimitTokens: limitTokens,
      keepRecentMessages: keepRecent,
      agentsMdReminder: buildAgentsMdReminderForWorkspace(compressRoot) ?? undefined,
      systemReminder: buildPostCompactSystemReminder({
        registry: this.registry,
        toolSurface: this.toolSurfaceForSession(sessionId),
      }),
    })

    // 压缩后上下文：摘要（含断点提示）→ 工具规范 reminder
    const rolloverMessages: LlmMessage[] = result.messages
    // 清掉 finally 可能写入的半截草稿（interrupted 未 forward 时草稿未被 run-stream-effects 移除）
    this.memory.removeInProgressAssistant(sessionId, userId, requestId)
    this.memory.setLlmMessages(sessionId, userId, rolloverMessages)
    this.memory.appendUiMessage(sessionId, userId, {
      role: 'assistant',
      text: '*上下文已自动压缩，对话继续。*\n（此前工具输出已被折叠为摘要，任务未中断）',
    })
    this.saveCheckpoint({
      requestId,
      sessionId,
      userId,
      status: 'interrupted',
      messages: rolloverMessages,
      updatedAt: new Date().toISOString(),
    })

    log.info(
      {
        sessionId,
        userId,
        requestId,
        before: estimateMessageTokens(fullMessages),
        after: estimateMessageTokens(rolloverMessages),
        compressed: result.compressed,
        event: 'context.hardlimit.rollover.done',
      },
      'context hard limit rollover prepared',
    )

    // 复用原 run 的 requestId / delivery 续跑：前端请求绑定、busy、气泡全部延续。
    // 续跑段 done 事件到达时 run-stream-effects 会按 requestId 补落 outcome=done，无需此处再落。
    const delivery = run.delivery ?? client
    await this.executeRun(delivery, {
      ...opts,
      resumeMessages: rolloverMessages,
      requestId,
      contextStats: {
        usedTokens: estimateMessageTokens(rolloverMessages),
        limitTokens,
        thresholdTokens,
        compressed: true,
      },
    })
  }

  private findActiveRun(
    userId: string,
    sessionId: string,
  ): { requestId: string; run: ActiveRun } | undefined {
    for (const [requestId, run] of this.activeRuns) {
      if (run.userId === userId && run.sessionId === sessionId) {
        return { requestId, run }
      }
    }
    return undefined
  }

  private attachRunDelivery(requestId: string, run: ActiveRun, client: AuthedSocket): void {
    if (run.delivery && run.delivery !== client) {
      this.socketRuns.get(run.delivery)?.delete(requestId)
    }
    run.delivery = client
    run.tokenCoalescer?.discard()
    run.thinkingCoalescer?.discard()
    let set = this.socketRuns.get(client)
    if (!set) {
      set = new Set()
      this.socketRuns.set(client, set)
    }
    set.add(requestId)
    log.info({ requestId, sessionId: run.sessionId, userId: run.userId }, 'run delivery reattached')
  }

  private liveDelivery(run: ActiveRun): AuthedSocket | null {
    const sock = run.delivery
    if (sock && sock.readyState === OPEN) return sock
    return null
  }

  private sendToDelivery(run: ActiveRun, event: AgentStreamEvent): void {
    const sock = this.liveDelivery(run)
    if (sock) this.send(sock, event)
  }

  /** run 已结束但仍停在 active/clarifying 的 Goal：标 interrupted 并广播，避免前端一直显示「进行中」 */
  private publishStalledGoal(
    sessionId: string,
    userId: string,
    reason: 'interrupt' | 'disconnect' | 'max_iterations',
  ): void {
    const stalled = this.goals().markInterrupted(sessionId, userId, reason)
    if (!stalled || stalled.status !== 'interrupted') return
    this.broadcastToUser(userId, { type: 'goal_updated', sessionId, goal: stalled })
    log.info({ sessionId, userId, reason }, 'goal stalled after run stop')
  }

  /** 向同一用户所有在线 socket 推送（多标签 HITL 同步等） */
  private broadcastToUser(userId: string, event: AgentStreamEvent): void {
    if (!this.server) return
    for (const client of this.server.clients as Iterable<WebSocket>) {
      const sock = client as AuthedSocket
      if (client.readyState !== OPEN || sock.userId !== userId) continue
      try {
        this.send(sock, event)
      } catch {
        // ignore
      }
    }
  }

  /** HITL 结束：清 awaiting checkpoint + 广播收起弹窗 */
  private notifyHitlResolved(opts: {
    userId: string
    sessionId: string
    requestId: string
    callId: string
    messages: LlmMessage[]
  }): void {
    this.saveCheckpoint({
      requestId: opts.requestId,
      sessionId: opts.sessionId,
      userId: opts.userId,
      status: 'running',
      messages: opts.messages,
      pendingHitl: undefined,
      updatedAt: new Date().toISOString(),
    })
    this.broadcastToUser(opts.userId, {
      type: 'hitl_resolved',
      callId: opts.callId,
      sessionId: opts.sessionId,
      requestId: opts.requestId,
    })
    presentArtifactStore.scheduleDrop(opts.callId)
  }

  private clearInProgressTimer(run: ActiveRun): void {
    if (!run.persistTimer) return
    clearTimeout(run.persistTimer)
    run.persistTimer = undefined
  }

  private scheduleInProgressPersist(requestId: string, run: ActiveRun): void {
    this.clearInProgressTimer(run)
    run.persistTimer = setTimeout(() => {
      run.persistTimer = undefined
      this.persistInProgressNow(requestId, run)
    }, IN_PROGRESS_PERSIST_MS)
  }

  private persistInProgressNow(requestId: string, run: ActiveRun): void {
    this.clearInProgressTimer(run)
    if (!run.liveDraft) return
    if (!run.partialUiText && !run.partialAssistantText && run.uiBlocks.length === 0) return
    this.memory.upsertInProgressAssistant(run.sessionId, run.userId, {
      requestId,
      text: run.partialUiText || run.partialAssistantText,
      blocks: run.uiBlocks,
    })
  }

  private persistInterruptedCheckpoint(requestId: string, run: ActiveRun): void {
    this.saveCheckpoint({
      requestId,
      sessionId: run.sessionId,
      userId: run.userId,
      status: run.pendingHitl ? 'awaiting_hitl' : 'interrupted',
      messages: run.messages,
      partialAssistantText: run.partialAssistantText || undefined,
      pendingHitl: run.pendingHitl,
      updatedAt: new Date().toISOString(),
    })
    log.info(
      {
        requestId,
        sessionId: run.sessionId,
        reason: run.reason,
        status: run.pendingHitl ? 'awaiting_hitl' : 'interrupted',
      },
      'checkpoint saved',
    )
  }

  private toolSurfaceForSession(sessionId: string): RunToolSurface {
    const surface = new RunToolSurface(this.registry, this.pluginHub)
    this.applySessionToolDisables(sessionId, surface)
    return surface
  }

  private applySessionToolDisables(sessionId: string, surface: RunToolSurface): void {
    for (const name of this.toolDisables.list(sessionId)) surface.disable(name)
    if (FORCE_OCR_OFF) surface.disable(READ_IMAGE_TOOL_NAME)
  }

  private async enrichForSession(
    sessionId: string,
    input: string,
    attachments: import('@waw/shared-types').AttachmentRef[] | undefined,
    accessToken: string | undefined,
  ) {
    return enrichInputForLlm({
      input,
      attachments,
      sessionId,
      accessToken,
      ocrEnabled: FORCE_OCR_OFF ? false : !this.toolDisables.isReadImageDisabled(sessionId),
      runOcr: (ocrInput) =>
        runReadImageOcr({
          ...ocrInput,
          loadSettings: ocrSettingsLoaderForHub(this.llmHub),
        }),
    })
  }

  private saveCheckpoint(cp: RunCheckpoint): void {
    this.memory.saveCheckpoint(cp)
  }

  /** 在线 hitl_response：若附带图片附件，先经 enrichInputForLlm（read-image OCR）注入回复文本，再解锁 onHtl。 */
  private async resolveHitlResponse(
    client: AuthedSocket,
    payload: Extract<AgentControlMessage, { type: 'hitl_response' }>,
  ): Promise<void> {
    const resolve = this.pendingHtl.get(payload.callId)
    if (!resolve) return
    let response = payload.response
    if (payload.attachments && payload.attachments.length > 0) {
      const loc = this.hitlIndex.get(payload.callId)
      try {
        response = (
          await this.enrichForSession(
            loc?.sessionId ?? '',
            payload.response,
            payload.attachments,
            client.accessToken,
          )
        ).text
        log.info(
          { callId: payload.callId, attachments: payload.attachments.length },
          'hitl attachments OCR injected',
        )
      } catch (err) {
        log.warn(
          { callId: payload.callId, err: err instanceof Error ? err.message : String(err) },
          'hitl attachment OCR failed, using plain response',
        )
      }
    }
    resolve(response)
    this.pendingHtl.delete(payload.callId)
    this.hitlIndex.delete(payload.callId)
  }

  /** 断线后 hitl_response：把回复写入 checkpoint，状态改为 interrupted（messages 已含 tool），前端再 resume 即可续跑。 */
  private applyHitlToCheckpoint(userId: string, callId: string, response: string): void {
    const loc = this.hitlIndex.get(callId)
    if (!loc || loc.userId !== userId) {
      log.warn({ userId, callId }, 'hitl_response orphaned, ignored')
      return
    }
    const cp = this.memory.getCheckpoint(loc.sessionId, userId)
    if (!cp || cp.status !== 'awaiting_hitl' || !cp.pendingHitl) {
      log.warn(
        { userId, callId, sessionId: loc.sessionId },
        'hitl_response: no awaiting checkpoint',
      )
      return
    }
    const messages: LlmMessage[] = [
      ...cp.messages,
      { role: 'tool', tool_call_id: callId, content: response },
    ]
    this.memory.setLlmMessages(loc.sessionId, userId, messages)
    this.memory.appendUiMessage(loc.sessionId, userId, { role: 'assistant', text: `→ ${response}` })
    this.saveCheckpoint({
      ...cp,
      status: 'interrupted',
      messages,
      pendingHitl: undefined,
      updatedAt: new Date().toISOString(),
    })
    this.hitlIndex.delete(callId)
    this.broadcastToUser(userId, {
      type: 'hitl_resolved',
      callId,
      sessionId: loc.sessionId,
      requestId: cp.requestId,
    })
    presentArtifactStore.scheduleDrop(callId)
    log.info(
      { userId, callId, sessionId: loc.sessionId },
      'hitl applied offline → checkpoint interrupted',
    )
  }

  private async resolveLlmOptionsForRun(
    userId: string,
    sessionId: string,
    overrides: {
      hubModelId?: string
      reasoningEffort?: import('@waw/shared-types').LlmReasoningEffort
      persistMeta?: boolean
    } = {},
  ): Promise<{
    llmOptions: import('../business/llm-provider').LlmStreamOptions
    contextStats?: {
      usedTokens: number
      limitTokens: number
      thresholdTokens: number
      compressed: boolean
    }
  }> {
    const session = await this.sessions.get(userId, sessionId)
    const hubModelId =
      overrides.hubModelId ??
      session?.activeModelId ??
      (await this.llmHub.snapshot()).activeModelId ??
      undefined
    const reasoningEffort = await this.llmHub.resolveReasoningEffort(
      hubModelId ?? '',
      session?.reasoningEffort,
      overrides.reasoningEffort,
    )
    if (overrides.persistMeta && this.sessions.updateSessionMeta && hubModelId) {
      await this.sessions.updateSessionMeta(userId, sessionId, {
        activeModelId: hubModelId,
        reasoningEffort,
      })
    }
    return {
      llmOptions: { hubModelId, reasoningEffort },
      contextStats: undefined,
    }
  }

  private async buildSessionMeta(
    session: import('../business/session-store').SessionRecord | undefined,
    sessionId: string,
    userId: string,
  ): Promise<SessionRuntimeMeta | undefined> {
    const hubModelId =
      session?.activeModelId ?? (await this.llmHub.snapshot()).activeModelId ?? undefined
    const model = hubModelId ? await this.llmHub.getModelEntry(hubModelId) : null
    const reasoning =
      session?.reasoningEffort ??
      (hubModelId ? await this.llmHub.resolveReasoningEffort(hubModelId) : undefined)
    const llmMessages = this.memory.getLlmMessages(sessionId, userId)
    const display =
      model && llmMessages.length ? computeContextDisplayStats(llmMessages, model) : null
    const limitTokens = display?.limitTokens ?? model?.contextTokens ?? 128000
    const thresholdTokens =
      display?.thresholdTokens ?? model?.compressThresholdTokens ?? Math.floor(limitTokens * 0.8)

    const project =
      session?.workspaceId && multiWorkspaceEnabled()
        ? await this.workspaces.get(userId, session.workspaceId)
        : undefined
    const execRoots = resolveExecutionRoots({
      enabled: multiWorkspaceEnabled(),
      globalRoot: this.workspaceSettings.peekWorkspaceRoot(),
      project: project
        ? {
            id: project.id,
            name: project.name,
            primaryRoot: project.primaryRoot,
            extraRoots: project.extraRoots,
            remoteTargetId: project.remoteTargetId,
          }
        : null,
      sessionRemoteTargetId: session?.remoteTargetId,
    })
    const effectiveRemoteId = execRoots.remoteTargetId
    return {
      activeModelId: hubModelId,
      reasoningEffort: reasoning,
      defaultReasoningEffort: model?.defaultReasoningEffort,
      supportedReasoningEfforts: model?.supportedReasoningEfforts,
      gitBranch: session?.gitBranch,
      gitRemote: session?.gitRemote,
      workspaceId: execRoots.workspaceId,
      workspaceName: execRoots.workspaceName,
      primaryRoot: execRoots.primaryRoot,
      writableRoots: execRoots.writableRoots,
      remoteTargetId: effectiveRemoteId,
      remoteLabel: effectiveRemoteId
        ? (() => {
            const t = this.remote.getTarget(effectiveRemoteId)
            if (!t) return effectiveRemoteId
            const st = this.remote.connectionStatus(t.id)
            return `${t.name}${st.hostname ? ` @ ${st.hostname}` : ''}`
          })()
        : undefined,
      remoteWorkspaceRoot: effectiveRemoteId
        ? this.remote.getTarget(effectiveRemoteId)?.remoteWorkspaceRoot
        : undefined,
      remoteStatus: effectiveRemoteId
        ? this.remote.connectionStatus(effectiveRemoteId).status
        : undefined,
      usedTokens: display?.usedTokens ?? 0,
      limitTokens,
      thresholdTokens,
      compressed: display?.wouldCompress ?? false,
    }
  }

  private send(client: WebSocket, event: AgentStreamEvent): void {
    if (client.readyState === OPEN) {
      client.send(JSON.stringify(event))
    }
  }
}

const OPEN = 1

/** 从 executeRun 入参回退出 limitTokens（contextStats 携带时优先）。 */
function contextSnapshotLimitTokens(opts: Parameters<AgentGateway['executeRun']>[1]): number {
  return opts.contextStats?.limitTokens ?? 128000
}
