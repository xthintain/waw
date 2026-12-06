import { toolSurfaceForSession } from '../business/agent-gateway/delivery'
import { multiWorkspaceEnabled } from '../business/workspaces/resolve-execution-roots'
import { buildPostCompactSystemReminder } from '../business/prompts/builtin-tools-prompt'
import { executeRun } from '../business/agent-gateway/run-loop'
import { abortSessionRun } from './agent-gateway-control'
import { broadcastToUser } from '../business/agent-gateway/delivery'
import { PrismaConversationMemory } from '../business/session/prisma-conversation-memory'
// 续跑与重生成：从 checkpoint / 上一轮用户输入重新起一轮 run。
import { type AgentControlMessage } from '@waw/shared-types'
import { trimToLastUserTurn } from '../business/session/trim-last-turn'
import {
  compressContextIfNeeded,
  estimateMessageTokens,
} from '../business/context/context-compressor'
import { buildAgentsMdReminderForWorkspace } from '../business/prompts/agents-md'
import { presentArtifactStore } from '../business/tools/builtin/present-artifact.store'
import type { LlmMessage } from '../business/llm-provider'
import { log, type AuthedSocket } from '../business/agent-gateway/shared'
import type { AgentGatewayHost as AgentGateway } from './agent-gateway-context'

export async function handleResume(
  svc: AgentGateway,

  client: AuthedSocket,
  payload: Extract<AgentControlMessage, { type: 'resume' }>,
): Promise<void> {
  const { sessionId, requestId: requestIdHint, modelId, reasoningEffort } = payload
  const userId = client.userId!
  const session = await svc.deps.sessions.get(userId, sessionId)
  if (!session) {
    svc.send(client, {
      type: 'error',
      message: 'session not found',
      requestId: requestIdHint ?? '',
    })
    return
  }
  const cp = svc.deps.memory.getCheckpoint(session.id, userId)
  if (!cp || (requestIdHint && cp.requestId !== requestIdHint)) {
    svc.send(client, {
      type: 'error',
      message: 'no resumable checkpoint',
      requestId: requestIdHint ?? '',
    })
    return
  }

  // 与 handleRun 同一条解析规则：显式模型找不到就报错，绝不静默改投 active。
  const resolvedModel = await svc.deps.llmHub.resolveRunModelRef(modelId, session.activeModelId)
  if (resolvedModel.missingRequested) {
    svc.send(client, {
      type: 'error',
      message: `模型不存在：${resolvedModel.missingRequested}。请在模型选择器中重新选择。`,
      requestId: requestIdHint ?? '',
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
  const llmOpts = await svc.resolveLlmOptionsForRun(userId, session.id, {
    hubModelId: resolvedModel.hubModelId,
    reasoningEffort,
    persistMeta: true,
  })

  if (cp.status === 'awaiting_hitl' && cp.pendingHitl) {
    // 仍在等 HITL：重新下发 prompt；用户回复后把 tool 结果拼进 messages 再续跑
    const requestId = cp.requestId
    svc.send(client, {
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: session.id, requestId, resumable: true },
      callId: 'session',
      requestId,
    })
    svc.send(client, {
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
    svc.hitlIndex.set(cp.pendingHitl.callId, {
      userId,
      sessionId: session.id,
      requestId,
    })
    const callId = cp.pendingHitl.callId
    const response = await new Promise<string>((resolve) => {
      svc.pendingHtl.set(callId, resolve)
    })
    svc.hitlIndex.delete(callId)
    if (!response) {
      // 再次断线/中断：保持 awaiting_hitl checkpoint
      return
    }
    broadcastToUser(svc, userId, {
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
    svc.deps.memory.appendUiMessage(session.id, userId, {
      role: 'assistant',
      text: `→ ${response}`,
    })
    svc.deps.memory.clearCheckpoint(session.id, userId)
    await executeRun(svc, client, {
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
      svc.deps.memory.appendUiMessage(session.id, userId, {
        role: 'assistant',
        text: `${cp.partialAssistantText}\n[已中断，续跑中…]`,
      })
    }
    svc.deps.memory.clearCheckpoint(session.id, userId)
    // 续跑：在已有上下文上让模型继续（追加一条 system/user 提示）
    const continueHint = '[系统] 上次生成被中断，请基于已有上下文继续完成回答。'
    messages.push({ role: 'user', content: continueHint })
    svc.deps.memory.appendUiMessage(session.id, userId, { role: 'system', text: continueHint })
    await executeRun(svc, client, {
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

  svc.send(client, {
    type: 'error',
    message: `checkpoint status not resumable: ${cp.status}`,
    requestId: cp.requestId,
  })
}

export async function handleRegenerate(
  svc: AgentGateway,

  client: AuthedSocket,
  payload: Extract<AgentControlMessage, { type: 'regenerate' }>,
): Promise<void> {
  const { sessionId, modelId, reasoningEffort } = payload
  const userId = client.userId!
  if (!sessionId || sessionId === 'new') {
    svc.send(client, {
      type: 'error',
      message: 'regenerate requires an existing session',
      requestId: '',
    })
    return
  }
  const session = await svc.deps.sessions.get(userId, sessionId)
  if (!session) {
    svc.send(client, { type: 'error', message: 'session not found', requestId: '' })
    return
  }
  if (svc.deps.memory instanceof PrismaConversationMemory) {
    await svc.deps.memory.hydrate(session.id, userId)
  }
  await abortSessionRun(svc, userId, session.id, 'regenerate')

  const llmTrimmed = trimToLastUserTurn(svc.deps.memory.getLlmMessages(session.id, userId))
  const uiTrimmed = trimToLastUserTurn(svc.deps.memory.getUiMessages(session.id, userId))
  if (!llmTrimmed) {
    svc.send(client, { type: 'error', message: '没有可重新生成的用户消息', requestId: '' })
    return
  }
  svc.deps.memory.setLlmMessages(session.id, userId, llmTrimmed)
  if (uiTrimmed) svc.deps.memory.setUiMessages(session.id, userId, uiTrimmed)
  svc.deps.memory.clearCheckpoint(session.id, userId)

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
  await svc.deps.sessions.touch(userId, session.id)

  let runMessages = llmTrimmed
  let compressed = false
  if (modelEntry) {
    const compressSurface = toolSurfaceForSession(svc, session.id)
    const result = compressContextIfNeeded(runMessages, {
      thresholdTokens: modelEntry.compressThresholdTokens,
      contextLimitTokens: modelEntry.contextTokens,
      agentsMdReminder:
        buildAgentsMdReminderForWorkspace(
          multiWorkspaceEnabled() && session.workspaceId
            ? ((await svc.deps.workspaces.get(userId, session.workspaceId))?.primaryRoot ??
                svc.deps.workspaceSettings.peekWorkspaceRoot())
            : svc.deps.workspaceSettings.peekWorkspaceRoot(),
        ) ?? undefined,
      systemReminder: buildPostCompactSystemReminder({
        registry: svc.deps.registry,
        toolSurface: compressSurface,
      }),
    })
    runMessages = result.messages
    compressed = result.compressed
  }

  log.info({ sessionId: session.id, userId, llmLen: runMessages.length }, 'regenerate last turn')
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
