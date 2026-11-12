import { broadcastToUser, findActiveRun } from './agent-gateway-delivery'
import { handleGoalControl } from './agent-gateway-hitl'
import { handleHistoryLoad } from './agent-gateway-control'
import { handlePlanControl } from './agent-gateway-hitl'
import { handleRegenerate } from './agent-gateway-resume'
import { handleResume } from './agent-gateway-resume'
import { handleRun } from './agent-gateway-control'
import { handleSchedulerTick } from './agent-gateway-jobs'
import { handleSubagentWake } from './agent-gateway-jobs'
import { handleSync } from './agent-gateway-control'
import { persistInProgressNow } from './agent-gateway-delivery'
import { publishStalledGoal } from './agent-gateway-delivery'
import { extractWsAccessToken, verifyWsToken, WsAuthError } from '../shared/ws-auth'
import { Inject } from '@nestjs/common'
// WebSocket 双向 gateway：
// - run：会话 memory 回喂 + 工具循环；落 checkpoint
// - interrupt：用户主动中止，固化 interrupted checkpoint
// - disconnect：仅卸下推送 socket，run 在后台继续（重连 sync 再挂上）
// - sync：重连后下发 memory_sync（UI messages + checkpoint + activeRun）
// - resume：从 checkpoint 续跑（HITL 或中断后的上下文）
// - hitl_response：解锁 HITL；断线后仍可经 resume 恢复等待态
import type { Server, WebSocket } from 'ws'
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets'
import {
  type AgentControlMessage,
  type AgentStreamEvent,
  type PendingHitl,
  type SessionAssistantBlock,
  type SessionRuntimeMeta,
} from '@waw/shared-types'
import type { IncomingMessage } from 'node:http'
import { AgentRunner } from '../agents/agent-runner'
import { computeContextDisplayStats } from '../business/context/context-compressor'
import { type ConversationMemory, type RunCheckpoint } from '../business/conversation-memory'
import { presentArtifactStore } from '../business/tools/present-artifact.store'
import { LlmHubService } from '../business/llm-hub/llm-hub.service'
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
import { ToolRegistry } from '../business/tools/tool-registry'
import { type SessionStore } from '../business/session-store'
import { type AgentConfig } from '../config/config'
import { rootLogger } from '../shared/logger'
import { ActionQueue } from '../shared/action-queue'
import { StreamTextCoalescer } from './token-coalesce'
import { WorkflowTemplateService } from '../workflow/templates/workflow-template.service'
import { SshRemoteService } from '../business/remote/ssh-remote.service'
import { SchedulerService } from '../business/scheduler/scheduler.service'
import { WorkspaceProjectsStore } from '../business/workspaces/workspace-projects.store'
import {
  multiWorkspaceEnabled,
  resolveExecutionRoots,
} from '../business/workspaces/resolve-execution-roots'
import { SessionGoalService } from '../business/goals/session-goal.service'
import { SessionPlanService } from '../business/plans/session-plan.service'
import { enrichInputForLlm } from '../business/ocr/enrich-input-for-llm'
import { runReadImageOcr } from '../business/ocr/run-read-image-ocr'
import { ocrSettingsLoaderForHub } from '../business/ocr/resolve-ocr-settings'
import { FORCE_OCR_OFF } from '../business/ocr/ocr-mode'
import {
  READ_IMAGE_TOOL_NAME,
  SessionToolDisableStore,
} from '../business/tools/session-tool-disables'

export const log = rootLogger.child({ module: 'agent-gateway' })
/** 流式半截助手落盘防抖：token 很密，不必每帧写 Redis/PG */
export const IN_PROGRESS_PERSIST_MS = 400
/** run 内硬上限：累积消息超模型窗口该比例时，终止本轮并压缩上下文续跑（保护单 run 不超模型上下文） */
export const CONTEXT_HARD_LIMIT_RATIO = 0.9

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

@WebSocketGateway({ path: '/agent' })
export class AgentGateway implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit {
  @WebSocketServer()
  server!: Server

  readonly activeRuns = new Map<string, ActiveRun>()
  readonly pendingHtl = new Map<string, (response: string) => void>()
  /** callId → 会话定位：断线后 hitl_response 仍可写入 checkpoint */
  readonly hitlIndex = new Map<string, { userId: string; sessionId: string; requestId: string }>()
  /** socket → 其活跃 requestId，断线时定位 */
  readonly socketRuns = new Map<AuthedSocket, Set<string>>()
  /** sessionId → 异步上下文压缩任务（模型压缩未完成时下次 run 等待） */
  readonly compressionTasks = new Map<
    string,
    {
      promise: Promise<{ summary: string; compressed: boolean } | null>
      startedAt: number
      /** 摘要覆盖边界：任务启动时 runMessages[0, described) 被交给模型摘要 */
      described: number
    }
  >()

  /** 拆分到 api/agent-gateway-*.ts 的方法通过这里访问构造注入的依赖。 */
  get deps(): {
    llmHub: LlmHubService
    registry: ToolRegistry
    pluginHub: PluginHubService
    workspaceSettings: WorkspaceSettingsService
    sessions: SessionStore
    memory: ConversationMemory
    cfg: AgentConfig
    runs: SessionRunService
    workflowTemplates: WorkflowTemplateService
    remote: SshRemoteService
    workspaces: WorkspaceProjectsStore
    runner: AgentRunner
  } {
    return {
      llmHub: this.llmHub,
      registry: this.registry,
      pluginHub: this.pluginHub,
      workspaceSettings: this.workspaceSettings,
      sessions: this.sessions,
      memory: this.memory,
      cfg: this.cfg,
      runs: this.runs,
      workflowTemplates: this.workflowTemplates,
      remote: this.remote,
      workspaces: this.workspaces,
      runner: this.runner,
    }
  }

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
    const live = findActiveRun(this, userId, sessionId)
    if (!live) return null
    return {
      requestId: live.requestId,
      startedAt: new Date(live.run.startedAt).toISOString(),
      limitTokens: live.run.limitTokens,
      thresholdTokens: live.run.thresholdTokens,
    }
  }

  goals(): SessionGoalService {
    return new SessionGoalService(this.memory)
  }

  plans(): SessionPlanService {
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
      void handleSubagentWake(this, payload)
    })
    // 注册 scheduler 到点回调：经接口直接唤醒对话执行目标任务（不用用户气泡）
    this.scheduler.setTickCallback(({ job }) => {
      void handleSchedulerTick(this, job)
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
          persistInProgressNow(this, requestId, run)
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
      const live = findActiveRun(this, client.userId, sessionId)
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
          publishStalledGoal(this, sid, client.userId, 'interrupt')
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
      await handleSync(this, client, payload.sessionId, payload.limit)
      return
    }

    if (payload.type === 'history_load') {
      await handleHistoryLoad(this, client, payload)
      return
    }

    if (payload.type === 'resume') {
      await handleResume(this, client, payload)
      return
    }

    if (payload.type === 'regenerate') {
      await handleRegenerate(this, client, payload)
      return
    }

    if (payload.type === 'goal_control') {
      await handleGoalControl(this, client, payload)
      return
    }

    if (payload.type === 'plan_control') {
      await handlePlanControl(this, client, payload)
      return
    }

    if (payload.type !== 'run') {
      log.warn({ msgType: (payload as { type?: string }).type }, 'unknown control message')
      return
    }

    await handleRun(this, client, payload)
  }

  /** 后台 subagent 完成回调：自动唤醒主对话。
   * - 会话有活跃 run → 入队 ActionQueue（排队插队、绝不覆盖），等当前 run 轮次消费；
   * - 无活跃 run → 以目标任务的提示直接起新 run 续跑（经服务端接口直接发送，不用用户气泡）。
   */

  /** scheduler 到点回调：经服务端接口直接唤醒对话执行目标任务（不用用户气泡）。
   * 若该会话已有 run 在跑 → 入队排队（绝不覆盖），等当前 run 轮次消费。
   */

  /** 经服务端接口直接执行一轮对话（无客户端 WS 触发），相当于用户已发送 input。
   *  opts.injectOnly：仅把该文本注入 LLM 上下文（不落 UI 用户气泡、不展示给前端）；
   *  用于 subagent 唤醒——子任务结果只在主对话苏醒后的回复中体现，不回显系统指令气泡。
   */

  /** 找该用户任意在线 socket 作为 delivery（无在线则 null，后台续跑）。 */

  /**
   * 硬上限续跑：上下文超窗口 90% 后调用。
   * 1) 以全量 memory 做抽取式压缩（不调 LLM、不阻塞；keepRecent 按窗口比例动态放大，
   *    保证摘要 + recent 落在 ~45% 窗口内，为后续输出留空间）；
   * 2) 压缩上下文（摘要 + 断点续跑提示）写回 memory + checkpoint（status=interrupted，
   *    前端可见断点条；压缩后 LLM 上下文已在 memory，resume 不丢失）；
   * 3) 复用原 requestId / 同一 delivery，以压缩后的消息续跑 executeRun —— 前端请求绑定、
   *    busy、assistant 气泡全部延续，不产生新请求绑定错乱。
   */

  /** run 已结束但仍停在 active/clarifying 的 Goal：标 interrupted 并广播，避免前端一直显示「进行中」 */

  /** 向同一用户所有在线 socket 推送（多标签 HITL 同步等） */

  /** HITL 结束：清 awaiting checkpoint + 广播收起弹窗 */

  applySessionToolDisables(sessionId: string, surface: RunToolSurface): void {
    for (const name of this.toolDisables.list(sessionId)) surface.disable(name)
    if (FORCE_OCR_OFF) surface.disable(READ_IMAGE_TOOL_NAME)
  }

  async enrichForSession(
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

  saveCheckpoint(cp: RunCheckpoint): void {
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
    broadcastToUser(this, userId, {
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

  async resolveLlmOptionsForRun(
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

  async buildSessionMeta(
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

  send(client: WebSocket, event: AgentStreamEvent): void {
    if (client.readyState === OPEN) {
      client.send(JSON.stringify(event))
    }
  }
}

export const OPEN = 1
