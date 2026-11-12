import { IN_PROGRESS_PERSIST_MS } from './agent-gateway-shared'
import { OPEN } from './agent-gateway-shared'
import type { WebSocket } from 'ws'
// 推送与落盘：投递 socket、HITL 通知、进行中草稿与中断 checkpoint。
import { type AgentStreamEvent } from '@waw/shared-types'
import { presentArtifactStore } from '../business/tools/present-artifact.store'
import type { LlmMessage } from '../business/llm-provider'
import { RunToolSurface } from '../business/tools/run-tool-surface'
import { log, type ActiveRun, type AuthedSocket } from './agent-gateway-shared'
import type { AgentGateway } from './agent.gateway'

export function findActiveRun(
  svc: AgentGateway,

  userId: string,
  sessionId: string,
): { requestId: string; run: ActiveRun } | undefined {
  for (const [requestId, run] of svc.activeRuns) {
    if (run.userId === userId && run.sessionId === sessionId) {
      return { requestId, run }
    }
  }
  return undefined
}

export function attachRunDelivery(
  svc: AgentGateway,
  requestId: string,
  run: ActiveRun,
  client: AuthedSocket,
): void {
  if (run.delivery && run.delivery !== client) {
    svc.socketRuns.get(run.delivery)?.delete(requestId)
  }
  run.delivery = client
  run.tokenCoalescer?.discard()
  run.thinkingCoalescer?.discard()
  let set = svc.socketRuns.get(client)
  if (!set) {
    set = new Set()
    svc.socketRuns.set(client, set)
  }
  set.add(requestId)
  log.info({ requestId, sessionId: run.sessionId, userId: run.userId }, 'run delivery reattached')
}

export function liveDelivery(_svc: AgentGateway, run: ActiveRun): AuthedSocket | null {
  const sock = run.delivery
  if (sock && sock.readyState === OPEN) return sock
  return null
}

export function sendToDelivery(svc: AgentGateway, run: ActiveRun, event: AgentStreamEvent): void {
  const sock = liveDelivery(svc, run)
  if (sock) svc.send(sock, event)
}

export function publishStalledGoal(
  svc: AgentGateway,

  sessionId: string,
  userId: string,
  reason: 'interrupt' | 'disconnect',
): void {
  const stalled = svc.goals().markInterrupted(sessionId, userId, reason)
  if (!stalled || stalled.status !== 'interrupted') return
  broadcastToUser(svc, userId, { type: 'goal_updated', sessionId, goal: stalled })
  log.info({ sessionId, userId, reason }, 'goal stalled after run stop')
}

export function broadcastToUser(svc: AgentGateway, userId: string, event: AgentStreamEvent): void {
  if (!svc.server) return
  for (const client of svc.server.clients as Iterable<WebSocket>) {
    const sock = client as AuthedSocket
    if (client.readyState !== OPEN || sock.userId !== userId) continue
    try {
      svc.send(sock, event)
    } catch {
      // ignore
    }
  }
}

export function notifyHitlResolved(
  svc: AgentGateway,
  opts: {
    userId: string
    sessionId: string
    requestId: string
    callId: string
    messages: LlmMessage[]
  },
): void {
  svc.saveCheckpoint({
    requestId: opts.requestId,
    sessionId: opts.sessionId,
    userId: opts.userId,
    status: 'running',
    messages: opts.messages,
    pendingHitl: undefined,
    updatedAt: new Date().toISOString(),
  })
  broadcastToUser(svc, opts.userId, {
    type: 'hitl_resolved',
    callId: opts.callId,
    sessionId: opts.sessionId,
    requestId: opts.requestId,
  })
  presentArtifactStore.scheduleDrop(opts.callId)
}

export function clearInProgressTimer(_svc: AgentGateway, run: ActiveRun): void {
  if (!run.persistTimer) return
  clearTimeout(run.persistTimer)
  run.persistTimer = undefined
}

export function scheduleInProgressPersist(
  svc: AgentGateway,
  requestId: string,
  run: ActiveRun,
): void {
  clearInProgressTimer(svc, run)
  run.persistTimer = setTimeout(() => {
    run.persistTimer = undefined
    persistInProgressNow(svc, requestId, run)
  }, IN_PROGRESS_PERSIST_MS)
}

export function persistInProgressNow(svc: AgentGateway, requestId: string, run: ActiveRun): void {
  clearInProgressTimer(svc, run)
  if (!run.liveDraft) return
  if (!run.partialUiText && !run.partialAssistantText && run.uiBlocks.length === 0) return
  svc.deps.memory.upsertInProgressAssistant(run.sessionId, run.userId, {
    requestId,
    text: run.partialUiText || run.partialAssistantText,
    blocks: run.uiBlocks,
  })
}

export function persistInterruptedCheckpoint(
  svc: AgentGateway,
  requestId: string,
  run: ActiveRun,
): void {
  svc.saveCheckpoint({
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

export function toolSurfaceForSession(svc: AgentGateway, sessionId: string): RunToolSurface {
  const surface = new RunToolSurface(svc.deps.registry, svc.deps.pluginHub)
  svc.applySessionToolDisables(sessionId, surface)
  return surface
}
