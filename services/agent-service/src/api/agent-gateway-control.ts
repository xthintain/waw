import { OPEN } from '../business/agent-gateway/shared'
import type { WebSocket } from 'ws'
import { executeRun } from '../business/agent-gateway/run-loop'
import { toolSurfaceForSession } from '../business/agent-gateway/delivery'
import { buildPostCompactSystemReminder } from '../business/prompts/builtin-tools-prompt'
import { validateGoalObjective } from '../business/goals/session-goal.service'
import { attachRunDelivery, findActiveRun } from '../business/agent-gateway/delivery'
// 连接控制面：同步、历史分页、run 入口与中断。
import { type AgentControlMessage } from '@waw/shared-types'
import { applyModelSummary, estimateMessageTokens } from '../business/context/context-compressor'
import { modelCompressContext } from '../business/context/model-context-compressor'
import { PrismaConversationMemory } from '../business/session/prisma-conversation-memory'
import {
  DEFAULT_CHAT_HISTORY_PAGE,
  prepareUiMessagesForWire,
  resolveHistoryWindow,
  sliceUiMessagesBefore,
  slimUiMessagesForWire,
} from '../business/session/slim-ui-messages'
import type { LlmMessage } from '../business/llm-provider'
import { toUserLlmMessage } from '../business/ocr/enrich-input-for-llm'
import { log, type ActiveRun, type AuthedSocket } from '../business/agent-gateway/shared'
import type { AgentGatewayHost as AgentGateway } from './agent-gateway-context'

export async function handleSync(
  svc: AgentGateway,
  client: AuthedSocket,
  sessionId: string,
  limit?: number,
): Promise<void> {
  const userId = client.userId!
  if (svc.deps.memory instanceof PrismaConversationMemory) {
    await svc.deps.memory.hydrate(sessionId, userId)
  }
  const session = await svc.deps.sessions.get(userId, sessionId)
  if (!session && sessionId !== 'new') {
    log.info({ sessionId, userId }, 'sync: session meta missing, returning memory if any')
  }
  const effectiveId = session?.id ?? sessionId
  const cp = svc.deps.memory.getCheckpoint(effectiveId, userId)
  let summary = cp ? svc.deps.memory.toSummary(cp) : null
  const sessionMeta = await svc.buildSessionMeta(session, effectiveId, userId)
  const live = findActiveRun(svc, userId, effectiveId)
  // 无活跃 run：先把遗留的 in-progress 草稿定稿（关闭 streaming thinking / running 工具块），
  // 否则重启/异常终止后 memory_sync 会把「仍在计时」的半截草稿原样下发给前端。
  if (!live) svc.deps.memory.finalizeStaleInProgress(effectiveId, userId)
  const all = svc.deps.memory.getUiMessages(effectiveId, userId)
  const prepared = prepareUiMessagesForWire(all, { limit })
  if (live) {
    attachRunDelivery(svc, live.requestId, live.run, client)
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
  svc.send(client, {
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
    goal: svc.goals().get(effectiveId, userId),
    plan: svc.plans().get(effectiveId, userId),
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

export async function handleHistoryLoad(
  svc: AgentGateway,

  client: AuthedSocket,
  payload: Extract<AgentControlMessage, { type: 'history_load' }>,
): Promise<void> {
  const userId = client.userId!
  const sessionId = payload.sessionId
  if (!sessionId || sessionId === 'new') {
    svc.send(client, { type: 'error', message: 'history_load requires session', requestId: '' })
    return
  }
  if (svc.deps.memory instanceof PrismaConversationMemory) {
    await svc.deps.memory.hydrate(sessionId, userId)
  }
  // 历史分页同样可能翻到遗留的 in-progress 草稿：无活跃 run 时先定稿再下发。
  if (!findActiveRun(svc, userId, sessionId)) {
    svc.deps.memory.finalizeStaleInProgress(sessionId, userId)
  }
  const all = svc.deps.memory.getUiMessages(sessionId, userId)
  const pageSize = resolveHistoryWindow(payload.limit, DEFAULT_CHAT_HISTORY_PAGE)
  const page = sliceUiMessagesBefore(all, payload.beforeMessageId, pageSize)
  svc.send(client, {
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

export async function handleRun(
  svc: AgentGateway,

  client: AuthedSocket,
  payload: Extract<AgentControlMessage, { type: 'run' }>,
): Promise<void> {
  const { sessionId: sessionIdRaw, input, attachments, modelId, reasoningEffort } = payload
  // What the person typed, not the instruction the shell expanded it into.
  const displayText = payload.displayText?.trim() || input
  const userId = client.userId!
  const existed = await svc.deps.sessions.get(userId, sessionIdRaw)
  const session = existed ?? (await svc.deps.sessions.create(userId))
  if (payload.goalObjective?.trim()) {
    try {
      const objective = validateGoalObjective(payload.goalObjective)
      const goal = svc.goals().setObjective(session.id, userId, objective)
      svc.send(client, { type: 'goal_updated', sessionId: session.id, goal })
    } catch (err) {
      svc.send(client, {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        requestId: '',
      })
      return
    }
  }
  // 显式 modelId（Hub id / 上游名 / label）优先；否则会话绑定 → Hub active。
  // 显式指定的模型找不到时必须报错：旧实现把它交给 stream，后者静默回退到
  // active 模型，表现为「选了 A，请求却落到 B」。
  const resolvedModel = await svc.deps.llmHub.resolveRunModelRef(modelId, session.activeModelId)
  if (resolvedModel.missingRequested) {
    svc.send(client, {
      type: 'error',
      message: `模型不存在：${resolvedModel.missingRequested}。请在模型选择器中重新选择。`,
      requestId: '',
    })
    return
  }
  if (resolvedModel.staleSessionModel) {
    log.warn(
      {
        sessionId: session.id,
        userId,
        staleModelId: resolvedModel.staleSessionModel,
        fallbackModelId: resolvedModel.hubModelId,
      },
      'session-bound model no longer exists; falling back to hub active model',
    )
  }
  const hubModelId = resolvedModel.hubModelId
  const modelEntry = hubModelId ? await svc.deps.llmHub.getModelEntry(hubModelId) : null
  const resolvedReasoning = await svc.deps.llmHub.resolveReasoningEffort(
    hubModelId ?? '',
    session.reasoningEffort,
    reasoningEffort,
  )
  if (svc.deps.sessions.updateSessionMeta && hubModelId) {
    await svc.deps.sessions.updateSessionMeta(userId, session.id, {
      activeModelId: hubModelId,
      reasoningEffort: resolvedReasoning,
    })
  }
  // 标题改由模型 set_session_title；新建会话保持「新会话」占位直至工具设定
  await svc.deps.sessions.touch(userId, session.id)
  if (svc.deps.memory instanceof PrismaConversationMemory) {
    await svc.deps.memory.hydrate(session.id, userId)
  }
  const already = findActiveRun(svc, userId, session.id)
  if (already) {
    attachRunDelivery(svc, already.requestId, already.run, client)
    svc.send(client, {
      type: 'error',
      message: '该会话仍有后台运行中的任务，请等待结束或点中断后再发送',
      requestId: already.requestId,
    })
    // 仍下发 active 提示，便于前端恢复 busy
    svc.send(client, {
      type: 'run_started',
      requestId: already.requestId,
      startedAt: new Date(already.run.startedAt).toISOString(),
      sessionId: session.id,
      limitTokens: already.run.limitTokens,
      thresholdTokens: already.run.thresholdTokens,
    })
    svc.send(client, {
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: session.id, requestId: already.requestId, background: true },
      callId: 'session',
      requestId: already.requestId,
    })
    return
  }
  const history = svc.deps.memory.getLlmMessages(session.id, userId)
  const enriched = await svc.enrichForSession(session.id, input, attachments, client.accessToken)
  svc.deps.memory.appendUiMessage(session.id, userId, {
    role: 'user',
    text: displayText || (attachments?.map((a) => a.filename).join(', ') ?? '(附件)'),
    attachments,
  })
  svc.deps.memory.clearCheckpoint(session.id, userId)

  let runMessages: LlmMessage[] = [...history, toUserLlmMessage(enriched)]
  let compressed = false
  if (modelEntry) {
    // 若该 session 已有异步模型压缩任务（上次 run 触发、本次尚未完成）：等待其完成并合并
    const pendingTask = svc.compressionTasks.get(session.id)
    if (pendingTask) {
      svc.send(client, {
        type: 'context_stats',
        requestId: '',
        sessionId: session.id,
        usedTokens: estimateMessageTokens(runMessages),
        limitTokens: modelEntry.contextTokens,
        thresholdTokens: modelEntry.compressThresholdTokens,
        compressed: false,
        compressing: true,
        blocking: true,
      })
      const merged = await pendingTask.promise
      svc.compressionTasks.delete(session.id)
      if (merged && merged.compressed && merged.summary) {
        // 摘要替换 [0, described)，之后的消息保持原文；超窗口时推进切分并把
        // 跨过的消息折进摘要（旧实现只留最后一条，其余静默消失）。
        const reminder = buildPostCompactSystemReminder({
          registry: svc.deps.registry,
          toolSurface: toolSurfaceForSession(svc, session.id),
        })
        const applied = applyModelSummary(runMessages, merged.summary, {
          described: pendingTask.described,
          contextLimitTokens: modelEntry.contextTokens,
          systemReminder: reminder,
        })
        if (applied) {
          runMessages = applied.messages
          compressed = true
        }
      }
      // 合并后 context 未压缩成功时，用原完整上下文继续。
      // 显式收尾「压缩中/等待」：客户端按增量更新状态，缺省字段不会清掉旧值。
      svc.send(client, {
        type: 'context_stats',
        requestId: '',
        sessionId: session.id,
        usedTokens: estimateMessageTokens(runMessages),
        limitTokens: modelEntry.contextTokens,
        thresholdTokens: modelEntry.compressThresholdTokens,
        compressed,
        compressing: false,
        blocking: false,
      })
    } else {
      // 达阈值：启动异步模型压缩（取完整阈值 older 段），当前对话不阻塞，用未压缩上下文继续
      const totalTokens = estimateMessageTokens(runMessages)
      if (
        totalTokens > modelEntry.compressThresholdTokens &&
        !svc.compressionTasks.has(session.id)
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
          svc.send(client, {
            type: 'context_stats',
            requestId: '',
            sessionId: session.id,
            usedTokens: totalTokens,
            limitTokens: modelEntry.contextTokens,
            thresholdTokens: modelEntry.compressThresholdTokens,
            compressed: false,
            compressing: true,
          })
          const promise = modelCompressContext(svc.deps.llmHub, older, {
            hubModelId: modelEntry.id,
          }).then(
            (r) => (r.compressed ? { summary: r.summary, compressed: true } : null),
            () => null,
          )
          svc.compressionTasks.set(session.id, {
            promise,
            startedAt: Date.now(),
            described: recentStart,
          })
        }
      }
    }
  }

  await executeRun(svc, client, {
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

export async function runDirect(
  svc: AgentGateway,

  userId: string,
  sessionId: string,
  input: string,
  opts?: { injectOnly?: string },
): Promise<void> {
  try {
    const existed = await svc.deps.sessions.get(userId, sessionId)
    const session = existed ?? (await svc.deps.sessions.create(userId))
    if (svc.deps.memory instanceof PrismaConversationMemory) {
      await svc.deps.memory.hydrate(session.id, userId)
    }
    const llmOpts = await svc.resolveLlmOptionsForRun(userId, session.id, { persistMeta: false })
    const history = svc.deps.memory.getLlmMessages(session.id, userId)
    const runMessages: LlmMessage[] = [...history, { role: 'user' as const, content: input }]
    // 唤醒注入（subagent 结果摘要 / 定时任务目标）作为 system 指令传给 executeRun，
    // 由 buildAgentSystemPrompt 拼进本轮 system prompt——模型可见、绝不落 UI 消息列表。
    // injectOnly 模式：唤醒指令只进 LLM 上下文、不落 UI 用户气泡（前端不展示 subagent 带回的消息/系统指令，
    // 只展示主对话苏醒后正常生成的一条助手回复）。非 injectOnly（罕见兜底）仍照常落一条 user 气泡。
    if (!opts?.injectOnly) {
      svc.deps.memory.appendUiMessage(session.id, userId, {
        role: 'user',
        text: input,
      })
    }
    svc.deps.memory.clearCheckpoint(session.id, userId)
    const delivery = findUserSocket(svc, userId)
    await executeRun(svc, delivery, {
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

export function findUserSocket(svc: AgentGateway, userId: string): AuthedSocket | null {
  if (!svc.server) return null
  for (const client of svc.server.clients as Iterable<WebSocket>) {
    const sock = client as AuthedSocket
    if (client.readyState === OPEN && sock.userId === userId) return sock
  }
  return null
}

export async function abortSessionRun(
  svc: AgentGateway,

  userId: string,
  sessionId: string,
  reason: ActiveRun['reason'],
): Promise<void> {
  const live = findActiveRun(svc, userId, sessionId)
  if (!live) return
  live.run.reason = reason
  live.run.ac.abort()
  if (live.run.pendingHitl) {
    const resolve = svc.pendingHtl.get(live.run.pendingHitl.callId)
    resolve?.('')
    svc.pendingHtl.delete(live.run.pendingHitl.callId)
  }
  const start = Date.now()
  while (findActiveRun(svc, userId, sessionId) && Date.now() - start < 8000) {
    await new Promise((r) => setTimeout(r, 30))
  }
}
