// WebSocket 双向 gateway：
// - run：会话 memory 回喂 + 工具循环；落 checkpoint
// - interrupt / disconnect：固化 interrupted checkpoint（断点续联）
// - sync：重连后下发 memory_sync（UI messages + checkpoint）
// - resume：从 checkpoint 续跑（HITL 或中断后的上下文）
// - hitl_response：解锁 HITL；断线后仍可经 resume 恢复等待态
import type { Server, WebSocket } from 'ws'
import { Inject } from '@nestjs/common'
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets'
import type {
  AgentControlMessage,
  AgentStreamEvent,
  PendingHitl,
  SessionAssistantBlock,
  SessionRuntimeMeta,
} from '@waw/shared-types'
import type { IncomingMessage } from 'node:http'
import { AgentRunner } from '../agents/agent-runner'
import {
  compressContextIfNeeded,
  estimateMessageTokens,
} from '../business/context/context-compressor'
import { type ConversationMemory, type RunCheckpoint } from '../business/conversation-memory'
import { LlmHubService } from '../business/llm-hub/llm-hub.service'
import { PrismaConversationMemory } from '../business/session/prisma-conversation-memory'
import { SessionRunService } from '../business/session/session-run.service'
import type { LlmMessage } from '../business/llm-provider'
import { PluginHubService } from '../business/plugin-hub/plugin-hub.service'
import { RunToolSurface } from '../business/tools/run-tool-surface'
import { ToolRegistry } from '../business/tools/tool-registry'
import {
  buildSystemPromptForSession,
  filterToolsForSession,
} from '../business/tools/workflow-session-tools'
import { type SessionStore } from '../business/session-store'
import { type AgentConfig } from '../config/config'
import { rootLogger } from '../shared/logger'
import { WsAuthError, verifyWsToken } from '../shared/ws-auth'
import {
  applyRunStreamEvent,
  failedCheckpointPayload,
  type RunStreamState,
} from './run-stream-effects'
import { TOKEN_COALESCE_MS, StreamTextCoalescer } from './token-coalesce'
import { WorkflowTemplateService } from '../workflow/templates/workflow-template.service'
import { extractFillSlots } from '../workflow/graph/fill-slots'

const log = rootLogger.child({ module: 'agent-gateway' })

interface AuthedSocket extends WebSocket {
  userId?: string
  email?: string
}

interface ActiveRun {
  ac: AbortController
  sessionId: string
  userId: string
  /** 最新 LLM messages（onMessagesUpdate 维护） */
  messages: LlmMessage[]
  partialAssistantText: string
  pendingHitl?: PendingHitl
  reason: 'user_interrupt' | 'disconnect' | 'client_abort'
}

@WebSocketGateway({ path: '/agent' })
export class AgentGateway implements OnGatewayConnection, OnGatewayDisconnect {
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

  constructor(
    private readonly runner: AgentRunner,
    @Inject(LlmHubService) private readonly llmHub: LlmHubService,
    @Inject(ToolRegistry) private readonly registry: ToolRegistry,
    @Inject(PluginHubService) private readonly pluginHub: PluginHubService,
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
    @Inject('AgentConfig') private readonly cfg: AgentConfig,
    @Inject(SessionRunService) private readonly runs: SessionRunService,
    @Inject(WorkflowTemplateService) private readonly workflowTemplates: WorkflowTemplateService,
  ) {}

  handleConnection(client: AuthedSocket, extra?: IncomingMessage): void {
    try {
      const user = verifyWsToken(extra?.url, this.cfg.jwtSecret)
      client.userId = user.sub
      client.email = user.email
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
        if (run) {
          run.reason = 'disconnect'
          this.persistInterruptedCheckpoint(requestId, run)
          run.ac.abort()
          // 解锁 HITL Promise，让 runner 感知 aborted 并退出
          if (run.pendingHitl) {
            const resolve = this.pendingHtl.get(run.pendingHitl.callId)
            resolve?.('')
            this.pendingHtl.delete(run.pendingHitl.callId)
          }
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

    if (payload.type === 'interrupt') {
      const run = this.activeRuns.get(payload.requestId)
      if (run) {
        run.reason = 'user_interrupt'
        log.info({ requestId: payload.requestId }, 'interrupt received')
        run.ac.abort()
        if (run.pendingHitl) {
          const resolve = this.pendingHtl.get(run.pendingHitl.callId)
          resolve?.('')
          this.pendingHtl.delete(run.pendingHitl.callId)
        }
      }
      return
    }

    if (payload.type === 'hitl_response') {
      const resolve = this.pendingHtl.get(payload.callId)
      if (resolve) {
        log.info({ callId: payload.callId }, 'hitl_response received')
        resolve(payload.response)
        this.pendingHtl.delete(payload.callId)
        this.hitlIndex.delete(payload.callId)
      } else {
        this.applyHitlToCheckpoint(client.userId, payload.callId, payload.response)
      }
      return
    }

    if (payload.type === 'sync') {
      await this.handleSync(client, payload.sessionId)
      return
    }

    if (payload.type === 'resume') {
      await this.handleResume(client, payload.sessionId, payload.requestId)
      return
    }

    if (payload.type !== 'run') {
      log.warn({ msgType: (payload as { type?: string }).type }, 'unknown control message')
      return
    }

    await this.handleRun(client, payload)
  }

  private async handleSync(client: AuthedSocket, sessionId: string): Promise<void> {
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
    const summary = cp ? this.memory.toSummary(cp) : null
    const sessionMeta = await this.buildSessionMeta(session, effectiveId, userId)
    this.send(client, {
      type: 'memory_sync',
      sessionId: effectiveId,
      messages: this.memory.getUiMessages(effectiveId, userId),
      checkpoint: summary,
      sessionMeta,
    })
    log.info(
      {
        sessionId: effectiveId,
        userId,
        msgCount: this.memory.getUiMessages(effectiveId, userId).length,
        hasCp: !!summary,
      },
      'memory_sync sent',
    )
  }

  private async handleRun(
    client: AuthedSocket,
    payload: Extract<AgentControlMessage, { type: 'run' }>,
  ): Promise<void> {
    const { sessionId: sessionIdRaw, input, attachments, modelId, reasoningEffort } = payload
    const userId = client.userId!
    const existed = await this.sessions.get(userId, sessionIdRaw)
    const session = existed ?? (await this.sessions.create(userId))
    const hubModelId =
      modelId ?? session.activeModelId ?? (await this.llmHub.snapshot()).activeModelId ?? undefined
    const modelEntry = hubModelId ? await this.llmHub.getModelEntry(hubModelId) : null
    const resolvedReasoning = this.llmHub.resolveReasoningEffort(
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
    if (!existed && input.trim()) {
      await this.sessions.rename(userId, session.id, input.trim().slice(0, 24))
    } else {
      await this.sessions.touch(userId, session.id)
    }
    if (this.memory instanceof PrismaConversationMemory) {
      await this.memory.hydrate(session.id, userId)
    }
    const history = this.memory.getLlmMessages(session.id, userId)
    const enriched = enrichInputWithAttachments(input, attachments)
    this.memory.appendUiMessage(session.id, userId, {
      role: 'user',
      text: input || (attachments?.map((a) => a.filename).join(', ') ?? '(附件)'),
      attachments,
    })
    this.memory.clearCheckpoint(session.id, userId)

    let runMessages: LlmMessage[] = [...history, { role: 'user' as const, content: enriched }]
    let compressed = false
    if (modelEntry) {
      const result = compressContextIfNeeded(runMessages, {
        thresholdTokens: modelEntry.compressThresholdTokens,
        contextLimitTokens: modelEntry.contextTokens,
      })
      runMessages = result.messages
      compressed = result.compressed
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
    sessionId: string,
    requestIdHint?: string,
  ): Promise<void> {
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
        kind: cp.pendingHitl.kind,
        shell: cp.pendingHitl.shell,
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
      })
      return
    }

    this.send(client, {
      type: 'error',
      message: `checkpoint status not resumable: ${cp.status}`,
      requestId: cp.requestId,
    })
  }

  private async executeRun(
    client: AuthedSocket,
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
    },
  ): Promise<void> {
    const requestId = opts.requestId ?? crypto.randomUUID()
    const startedAt = Date.now()
    const ac = new AbortController()
    const run: ActiveRun = {
      ac,
      sessionId: opts.sessionId,
      userId: opts.userId,
      messages: opts.resumeMessages ?? [
        ...(opts.history ?? []),
        ...(opts.input ? [{ role: 'user' as const, content: opts.input }] : []),
      ],
      partialAssistantText: '',
      reason: 'client_abort',
    }
    this.activeRuns.set(requestId, run)
    this.socketRuns.get(client)?.add(requestId)

    const pendingCallIds = new Set<string>()
    log.info(
      {
        requestId,
        sessionId: opts.sessionId,
        userId: opts.userId,
        historyLen: opts.history?.length ?? 0,
        resume: !!opts.resumeMessages,
      },
      'run started',
    )

    this.runs.startRun({
      sessionId: opts.sessionId,
      userId: opts.userId,
      requestId,
      contextLimit: opts.contextStats?.limitTokens,
    })

    this.send(client, {
      type: 'run_started',
      requestId,
      startedAt: new Date(startedAt).toISOString(),
    })
    if (opts.contextStats) {
      this.send(client, {
        type: 'context_stats',
        requestId,
        usedTokens: opts.contextStats.usedTokens,
        limitTokens: opts.contextStats.limitTokens,
        thresholdTokens: opts.contextStats.thresholdTokens,
        compressed: opts.contextStats.compressed,
      })
    }

    this.send(client, {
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
      if (client.readyState === OPEN) this.send(client, ev)
    })
    const thinkingCoalescer = new StreamTextCoalescer('thinking', TOKEN_COALESCE_MS, (ev) => {
      if (client.readyState === OPEN) this.send(client, ev)
    })

    const sessionRec = await this.sessions.get(opts.userId, opts.sessionId)
    const boundId = sessionRec?.boundWorkflowTemplateId?.trim()
    const boundTemplate = boundId ? await this.workflowTemplates.get(opts.userId, boundId) : null
    const fillSlots = boundTemplate ? extractFillSlots(boundTemplate.prompt) : []
    const toolSurface = new RunToolSurface(this.registry, this.pluginHub)
    const getTools = () =>
      filterToolsForSession(toolSurface.toOpenAiTools(), {
        bound: Boolean(boundTemplate),
        fillSlots,
        templateName: boundTemplate?.name,
      })
    const systemPrompt =
      buildSystemPromptForSession({
        boundTemplate,
        fillSlots,
      }) + toolSurface.formatCatalogForPrompt()

    try {
      for await (const event of this.runner.run({
        input: opts.resumeMessages ? undefined : opts.input,
        history: opts.resumeMessages ? undefined : opts.history,
        messages: opts.resumeMessages,
        requestId,
        sessionId: opts.sessionId,
        userId: opts.userId,
        signal: ac.signal,
        tools: getTools,
        toolSurface,
        interruptReason: run.reason,
        llmOptions: {
          ...opts.llmOptions,
          systemPrompt,
        },
        onMessagesUpdate: (msgs) => {
          run.messages = msgs
          this.memory.setLlmMessages(opts.sessionId, opts.userId, msgs)
        },
        onPartialText: (text) => {
          run.partialAssistantText = text
        },
        onHtl: (hitl) => {
          run.pendingHitl = hitl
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
            pendingHitl: hitl,
            updatedAt: new Date().toISOString(),
          })
          return new Promise<string>((resolve) => {
            pendingCallIds.add(hitl.callId)
            this.pendingHtl.set(hitl.callId, (response) => {
              run.pendingHitl = undefined
              this.hitlIndex.delete(hitl.callId)
              resolve(response)
            })
          })
        },
      })) {
        const streamState: RunStreamState = { assistantUi, uiBlocks, completed }
        const outcome = applyRunStreamEvent(event, streamState, {
          requestId,
          sessionId: opts.sessionId,
          userId: opts.userId,
          startedAt,
          run,
          contextCompressed: opts.contextStats?.compressed,
          memory: this.memory,
          runs: this.runs,
          persistInterruptedCheckpoint: () => this.persistInterruptedCheckpoint(requestId, run),
          saveFailedCheckpoint: () =>
            this.saveCheckpoint(
              failedCheckpointPayload(requestId, opts.sessionId, opts.userId, run.messages),
            ),
        })
        assistantUi = streamState.assistantUi
        uiBlocks = streamState.uiBlocks
        completed = streamState.completed

        if (outcome.action === 'skip_send') continue

        if (outcome.event.type === 'token') {
          if (client.readyState !== OPEN && !ac.signal.aborted) {
            thinkingCoalescer.flush()
            coalescer.flush()
            run.reason = 'disconnect'
            ac.abort()
            continue
          }
          thinkingCoalescer.flush()
          coalescer.push(outcome.event)
          continue
        }

        if (outcome.event.type === 'thinking') {
          if (client.readyState !== OPEN && !ac.signal.aborted) {
            thinkingCoalescer.flush()
            coalescer.flush()
            run.reason = 'disconnect'
            ac.abort()
            continue
          }
          coalescer.flush()
          thinkingCoalescer.push(outcome.event)
          continue
        }

        thinkingCoalescer.flush()
        coalescer.flush()
        if (client.readyState === OPEN) {
          this.send(client, outcome.event)
          if (outcome.after === 'run_timing') {
            const elapsedMs = Date.now() - startedAt
            this.send(client, {
              type: 'run_timing',
              requestId,
              elapsedMs,
              endedAt: new Date().toISOString(),
            })
          }
        } else if (!ac.signal.aborted) {
          run.reason = 'disconnect'
          ac.abort()
        }
      }
      thinkingCoalescer.flush()
      coalescer.flush()
      log.info({ requestId, completed }, 'run finished')
    } catch (err) {
      thinkingCoalescer.flush()
      coalescer.flush()
      log.error({ requestId, err: err instanceof Error ? err.message : String(err) }, 'run failed')
    } finally {
      this.activeRuns.delete(requestId)
      this.socketRuns.get(client)?.delete(requestId)
      for (const cid of pendingCallIds) {
        this.pendingHtl.delete(cid)
      }
    }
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

  private saveCheckpoint(cp: RunCheckpoint): void {
    this.memory.saveCheckpoint(cp)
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
    log.info(
      { userId, callId, sessionId: loc.sessionId },
      'hitl applied offline → checkpoint interrupted',
    )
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
      (hubModelId ? this.llmHub.resolveReasoningEffort(hubModelId) : undefined)
    const llmMessages = this.memory.getLlmMessages(sessionId, userId)
    const usedTokens = llmMessages.length ? estimateMessageTokens(llmMessages) : 0
    const limitTokens = model?.contextTokens ?? 128000
    const thresholdTokens = model?.compressThresholdTokens ?? Math.floor(limitTokens * 0.8)
    return {
      activeModelId: hubModelId,
      reasoningEffort: reasoning,
      defaultReasoningEffort: model?.defaultReasoningEffort,
      supportedReasoningEfforts: model?.supportedReasoningEfforts,
      gitBranch: session?.gitBranch,
      gitRemote: session?.gitRemote,
      usedTokens,
      limitTokens,
      thresholdTokens,
      compressed: false,
    }
  }

  private send(client: WebSocket, event: AgentStreamEvent): void {
    if (client.readyState === OPEN) {
      client.send(JSON.stringify(event))
    }
  }
}

const OPEN = 1

function enrichInputWithAttachments(
  input: string,
  attachments?: import('@waw/shared-types').AttachmentRef[],
): string {
  if (!attachments?.length) {
    return input
  }
  const lines = attachments.map(
    (a) =>
      `- ${a.filename} (${a.contentType}, ${a.size} bytes)${a.url ? ` url=${a.url}` : ''} id=${a.id}`,
  )
  return `${input}\n\n[用户附件]\n${lines.join('\n')}`
}
