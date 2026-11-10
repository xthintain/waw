import { buildPostCompactSystemReminder } from '../agents/builtin-tools-prompt'
import {
  clearInProgressTimer,
  notifyHitlResolved,
  persistInProgressNow,
  persistInterruptedCheckpoint,
  publishStalledGoal,
  scheduleInProgressPersist,
  toolSurfaceForSession,
  broadcastToUser,
} from './agent-gateway-delivery'
import { PLAN_TOOL_NAMES } from '../business/tools/plan.tools'
import { liveDelivery, sendToDelivery } from './agent-gateway-delivery'
import { ActionQueue } from '../shared/action-queue'
// 单次 run 的执行体：工具循环、HITL、中断、落盘与上下文超限滚动。
import {
  PLAN_HITL_TIMEOUT_MS,
  type AgentStreamEvent,
  type PendingHitl,
  type SessionAssistantBlock,
} from '@waw/shared-types'
import {
  compressContextIfNeeded,
  estimateMessageTokens,
} from '../business/context/context-compressor'
import { buildAgentSystemPrompt } from '../agents/build-agent-system-prompt'
import { buildAgentsMdReminderForWorkspace } from '../agents/agents-md'
import type { LlmMessage } from '../business/llm-provider'
import { annotateShellExecTools } from '../business/tools/annotate-shell-exec-tools'
import { filterToolsForSession } from '../business/tools/workflow-session-tools'
import {
  applyRunStreamEvent,
  failedCheckpointPayload,
  type RunStreamState,
} from './run-stream-effects'
import { TOKEN_COALESCE_MS, StreamTextCoalescer } from './token-coalesce'
import { extractFillSlots } from '../workflow/graph/fill-slots'
import {
  multiWorkspaceEnabled,
  resolveExecutionRoots,
} from '../business/workspaces/resolve-execution-roots'
import { parseUpdateGoalComplete } from '../business/goals/session-goal.service'
import { buildPlanContinuationPrompt } from '../business/plans/session-plan.service'
import { buildPlanIdleRetryPrompt } from '@waw/plan-core'
import { schedulePlanApprovalTimeout } from '../business/plans/plan-approval-policy'
import { decidePursuitContinuation } from '../business/pursuit/decide-pursuit-continuation'
import {
  CONTEXT_HARD_LIMIT_RATIO,
  log,
  type ActiveRun,
  type AgentGateway,
  type AuthedSocket,
} from './agent.gateway'

export async function executeRun(
  svc: AgentGateway,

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
  const resolved = await svc.resolveLlmOptionsForRun(opts.userId, opts.sessionId, {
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
    ? await svc.deps.llmHub.getModelEntry(mergedLlm.hubModelId)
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
  svc.activeRuns.set(requestId, run)
  if (client) svc.socketRuns.get(client)?.add(requestId)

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

  svc.deps.runs.startRun({
    sessionId: opts.sessionId,
    userId: opts.userId,
    requestId,
    contextLimit: contextStats?.limitTokens,
  })

  sendToDelivery(svc, run, {
    type: 'run_started',
    requestId,
    startedAt: new Date(startedAt).toISOString(),
    sessionId: opts.sessionId,
    limitTokens: contextSnapshot?.limitTokens,
    thresholdTokens: contextSnapshot?.thresholdTokens,
  })
  const emitContextStats = (): void => {
    if (!contextSnapshot) return
    sendToDelivery(svc, run, {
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
    if (!liveDelivery(svc, run)) return
    const messages = svc.deps.memory.getLlmMessages(opts.sessionId, opts.userId)
    sendToDelivery(svc, run, {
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

  sendToDelivery(svc, run, {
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
    sendToDelivery(svc, run, ev)
  })
  const thinkingCoalescer = new StreamTextCoalescer('thinking', TOKEN_COALESCE_MS, (ev) => {
    sendToDelivery(svc, run, ev)
  })
  run.tokenCoalescer = coalescer
  run.thinkingCoalescer = thinkingCoalescer

  const sessionRec = await svc.deps.sessions.get(opts.userId, opts.sessionId)
  const project =
    sessionRec?.workspaceId && multiWorkspaceEnabled()
      ? await svc.deps.workspaces.get(opts.userId, sessionRec.workspaceId)
      : undefined
  const execRoots = resolveExecutionRoots({
    enabled: multiWorkspaceEnabled(),
    globalRoot: svc.deps.workspaceSettings.peekWorkspaceRoot(),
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
    ? svc.deps.remote.getTarget(effectiveRemoteId)?.remoteWorkspaceRoot
    : undefined
  const boundId = sessionRec?.boundWorkflowTemplateId?.trim()
  const boundTemplate = boundId ? await svc.deps.workflowTemplates.get(opts.userId, boundId) : null
  const fillSlots = boundTemplate ? await extractFillSlots(boundTemplate.prompt) : []
  const toolSurface = toolSurfaceForSession(svc, opts.sessionId)
  const execCwd = remoteWorkspaceRoot ?? execRoots.primaryRoot
  const wsSettings = await svc.deps.workspaceSettings.get()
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
    registry: svc.deps.registry,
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
    const goals = svc.goals()
    let pursuitMessages: LlmMessage[] | undefined = opts.resumeMessages
    let pursuitInput: string | undefined = opts.resumeMessages ? undefined : opts.input
    let pursuitHistory: LlmMessage[] | undefined = opts.resumeMessages ? undefined : opts.history
    let pursuitIteration = 0
    // Plan's prose-only corrections per run. Work resets it; a retry spends it.
    let planIdleRetries = 0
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
        memory: svc.deps.memory,
        runs: svc.deps.runs,
        deferDone,
        persistInterruptedCheckpoint: () => persistInterruptedCheckpoint(svc, requestId, run),
        saveFailedCheckpoint: () =>
          svc.saveCheckpoint(
            failedCheckpointPayload(requestId, opts.sessionId, opts.userId, run.messages),
          ),
      })
      assistantUi = streamState.assistantUi
      uiBlocks = streamState.uiBlocks
      completed = streamState.completed
      run.partialUiText = assistantUi
      run.uiBlocks = uiBlocks
      if (run.liveDraft && (assistantUi || uiBlocks.length)) {
        scheduleInProgressPersist(svc, requestId, run)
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
      sendToDelivery(svc, run, toSend)
      if (outcome.after === 'run_timing') {
        const elapsedMs = Date.now() - startedAt
        sendToDelivery(svc, run, {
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

      for await (const event of svc.deps.runner.run({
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
          svc.deps.memory.setLlmMessages(opts.sessionId, opts.userId, msgs)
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
          svc.hitlIndex.set(hitl.callId, {
            userId: opts.userId,
            sessionId: opts.sessionId,
            requestId,
          })
          svc.saveCheckpoint({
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
              svc.hitlIndex.delete(hitl.callId)
              svc.pendingHtl.delete(hitl.callId)
              notifyHitlResolved(svc, {
                userId: opts.userId,
                sessionId: opts.sessionId,
                requestId,
                callId: hitl.callId,
                messages: run.messages,
              })
              resolve(response)
            }
            svc.pendingHtl.set(hitl.callId, finish)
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
            sendToDelivery(svc, run, {
              type: 'plan_updated',
              sessionId: opts.sessionId,
              plan: svc.plans().get(opts.sessionId, opts.userId),
            })
          }
          if (linked && linked.function.name.startsWith('cmd::goal::')) {
            sendToDelivery(svc, run, {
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
          const activePlan = svc.plans().get(opts.sessionId, opts.userId)
          // A turn that did work ends any prose-only streak; the decision below
          // spends the correction budget only when it repeats that streak.
          if (roundToolCalls > 0) planIdleRetries = 0
          const decision = decidePursuitContinuation({
            goal: activeGoal,
            plan: activePlan,
            iteration: pursuitIteration,
            roundToolCalls,
            idleRetries: planIdleRetries,
            goalCompleted,
            aborted: ac.signal.aborted,
            recordGoalIteration: () => goals.recordIteration(opts.sessionId, opts.userId),
            setGoalPursuitPhase: (phase) =>
              goals.setPursuitPhase(opts.sessionId, opts.userId, phase),
          })

          if (decision.kind === 'goal') {
            forwardEvent(event, true)
            if (decision.updatedGoal) {
              sendToDelivery(svc, run, {
                type: 'goal_updated',
                sessionId: opts.sessionId,
                goal: decision.updatedGoal,
              })
              sendToDelivery(svc, run, {
                type: 'goal_iteration',
                requestId,
                iteration: decision.updatedGoal.iterationCount,
              })
            }
            pursuitIteration++
            planIdleRetries = 0
            pursuitMessages = [...run.messages, { role: 'user', content: decision.prompt }]
            pursuitInput = undefined
            pursuitHistory = undefined
            continue pursuitLoop
          }

          if (decision.kind === 'plan' || decision.kind === 'plan_close') {
            forwardEvent(event, true)
            const latestPlan = svc.plans().get(opts.sessionId, opts.userId) ?? decision.plan
            sendToDelivery(svc, run, {
              type: 'plan_updated',
              sessionId: opts.sessionId,
              plan: latestPlan,
            })
            pursuitIteration++
            if (decision.kind === 'plan' && decision.retry) planIdleRetries++
            else planIdleRetries = 0
            pursuitMessages = [
              ...run.messages,
              {
                role: 'user',
                content:
                  decision.kind === 'plan_close'
                    ? decision.prompt
                    : decision.retry
                      ? `${buildPlanIdleRetryPrompt(latestPlan)}\n\n${buildPlanContinuationPrompt(latestPlan)}`
                      : buildPlanContinuationPrompt(latestPlan),
              },
            ]
            pursuitInput = undefined
            pursuitHistory = undefined
            continue pursuitLoop
          }

          if (goalCompleted && activeGoal) {
            const completedGoal = goals.get(opts.sessionId, opts.userId)
            sendToDelivery(svc, run, {
              type: 'goal_updated',
              sessionId: opts.sessionId,
              goal: completedGoal,
            })
          }

          // Why a live plan stopped, before the run closes: the client shows it
          // as a system note, so "plan at 0/N, run ended" is not mistaken for a
          // crash. Same text as the TUI host's meta block.
          if (decision.kind === 'stop' && decision.notice) {
            sendToDelivery(svc, run, {
              type: 'notice',
              sessionId: opts.sessionId,
              requestId,
              message: decision.notice,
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
    clearInProgressTimer(svc, run)
    if (run.liveDraft) persistInProgressNow(svc, requestId, run)
    await emitRecalculatedContextStats()
    // 对话主动触发：run 收尾（无论 done/interrupted/error 均在此）广播 run_ended，
    // 带 sessionId，让该会话所有相关调用收尾 + 前端运行态无条件转换（不依赖请求绑定/切换）
    // 意外中断判定：仅当 run 被中止 且 非用户 UI 按键中断（user_interrupt）才算意外（红）；
    // 用户主动按键中断视为正常收尾（灰）；正常完成亦为 done。此处与广播一致，持久化该结局。
    const runOutcome: 'done' | 'interrupted' =
      ac.signal.aborted && run.reason !== 'user_interrupt' ? 'interrupted' : 'done'
    if (!hadDone) {
      // 未走 done 事件收尾（中断/异常/断线）：补落一次结局，保证「正常结束 vs 意外中断」可持久查询
      svc.deps.runs.finishRun({
        requestId,
        durationMs: Date.now() - startedAt,
        contextTokensUsed: estimateMessageTokens(run.messages),
        compressed: contextSnapshot?.compressed ?? false,
        outcome: runOutcome,
      })
    }
    if (!contextHardLimited) {
      broadcastToUser(svc, run.userId, {
        type: 'run_ended',
        sessionId: run.sessionId,
        requestId,
        outcome: runOutcome,
      })
    }
    if (!contextHardLimited) {
      publishStalledGoal(
        svc,
        run.sessionId,
        run.userId,
        run.reason === 'disconnect' ? 'disconnect' : 'interrupt',
      )
    }
    // 对话结束：清空运行动作队列
    run.actionQueue?.clear()
    svc.activeRuns.delete(requestId)
    const sock = run.delivery ?? client
    if (sock) svc.socketRuns.get(sock)?.delete(requestId)
    if (client) svc.socketRuns.get(client)?.delete(requestId)
    for (const cid of pendingCallIds) {
      svc.pendingHtl.delete(cid)
    }
    // 硬上限触发：同一会话自动续跑 —— 压缩全量 memory → 落 checkpoint → 复用原 requestId/delivery
    // 继续执行。压缩上下文与「断开的上下文」一起作为下一段输入的 LLM 上下文，前端对话无缝继续。
    if (contextHardLimited) {
      await rolloverAfterContextLimit(svc, client ?? run.delivery, opts, requestId, run)
    }
  }
}

export async function rolloverAfterContextLimit(
  svc: AgentGateway,

  client: AuthedSocket | null,
  opts: Parameters<typeof executeRun>[2],
  requestId: string,
  run: ActiveRun,
): Promise<void> {
  const userId = opts.userId
  const sessionId = opts.sessionId
  const modelEntry = opts.llmOptions?.hubModelId
    ? await svc.deps.llmHub.getModelEntry(opts.llmOptions.hubModelId)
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
  sendToDelivery(svc, run, {
    type: 'context_stats',
    requestId,
    sessionId,
    usedTokens: estimateMessageTokens(run.messages),
    limitTokens,
    thresholdTokens,
    compressed: false,
    compressing: true,
  })

  const fullMessages = svc.deps.memory.getLlmMessages(sessionId, userId)
  // 压缩 recent 保留下限：随窗口线性放大，避免窗口大时只留 8 条导致上下文过短
  const keepRecent = Math.max(8, Math.min(64, Math.floor(limitTokens * 0.01)))
  const sessRec = await svc.deps.sessions.get(userId, sessionId)
  const compressRoot =
    multiWorkspaceEnabled() && sessRec?.workspaceId
      ? ((await svc.deps.workspaces.get(userId, sessRec.workspaceId))?.primaryRoot ??
        svc.deps.workspaceSettings.peekWorkspaceRoot())
      : svc.deps.workspaceSettings.peekWorkspaceRoot()
  const result = compressContextIfNeeded(fullMessages, {
    thresholdTokens,
    contextLimitTokens: limitTokens,
    keepRecentMessages: keepRecent,
    agentsMdReminder: buildAgentsMdReminderForWorkspace(compressRoot) ?? undefined,
    systemReminder: buildPostCompactSystemReminder({
      registry: svc.deps.registry,
      toolSurface: toolSurfaceForSession(svc, sessionId),
    }),
  })

  // 压缩后上下文：摘要（含断点提示）→ 工具规范 reminder
  const rolloverMessages: LlmMessage[] = result.messages
  // 清掉 finally 可能写入的半截草稿（interrupted 未 forward 时草稿未被 run-stream-effects 移除）
  svc.deps.memory.removeInProgressAssistant(sessionId, userId, requestId)
  svc.deps.memory.setLlmMessages(sessionId, userId, rolloverMessages)
  svc.deps.memory.appendUiMessage(sessionId, userId, {
    role: 'assistant',
    text: '*上下文已自动压缩，对话继续。*\n（此前工具输出已被折叠为摘要，任务未中断）',
  })
  svc.saveCheckpoint({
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
  await executeRun(svc, delivery, {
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

/** 从 executeRun 入参回退出 limitTokens（contextStats 携带时优先）。 */
export function contextSnapshotLimitTokens(opts: Parameters<typeof executeRun>[2]): number {
  return opts.contextStats?.limitTokens ?? 128000
}
