// Plan 变更广播：模型经 cmd::plan::* 工具修改 plan 后 emit，gateway 订阅推给所属会话 WS，
// 前端面板据此刷新（替代 PlanPanel 的 800ms 本地轮询）。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('plan-event-bus', 'ws', 'basic')

export interface PlanUpdatedPayload {
  sessionId: string
  userId: string
}

let broadcast: ((payload: PlanUpdatedPayload) => void) | null = null

export function setPlanUpdatedBroadcast(fn: ((payload: PlanUpdatedPayload) => void) | null): void {
  broadcast = fn
  log.info({ hasBroadcast: !!fn }, 'plan-event-bus.setBroadcast')
}

export function emitPlanUpdated(payload: PlanUpdatedPayload): void {
  if (broadcast) {
    try {
      broadcast(payload)
      log.info({ userId: payload.userId, sessionId: payload.sessionId }, 'plan-event-bus.emit.done')
    } catch (err) {
      log.warn({ sessionId: payload.sessionId, err: String(err) }, 'plan-event-bus.emit.failed')
    }
  } else {
    log.debug(
      { userId: payload.userId, sessionId: payload.sessionId },
      'plan-event-bus.emit.no-broadcast',
    )
  }
}
