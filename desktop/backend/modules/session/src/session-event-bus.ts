// 会话元数据变更广播（标题等）：gateway 订阅后推给对应用户的 WS。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('session-event-bus', 'ws', 'basic')

export interface SessionUpdatedPayload {
  sessionId: string
  title: string
  userId: string
}

let broadcast: ((payload: SessionUpdatedPayload) => void) | null = null

export function setSessionUpdatedBroadcast(
  fn: ((payload: SessionUpdatedPayload) => void) | null,
): void {
  broadcast = fn
  log.info({ hasBroadcast: !!fn }, 'session.event-bus.setBroadcast')
}

export function emitSessionUpdated(payload: SessionUpdatedPayload): void {
  if (broadcast) {
    try {
      broadcast(payload)
      log.info(
        { userId: payload.userId, sessionId: payload.sessionId, title: payload.title },
        'session.event-bus.emit.done',
      )
    } catch (err) {
      // 广播失败不影响工具成功路径
      log.warn(
        { userId: payload.userId, sessionId: payload.sessionId, err: String(err) },
        'session.event-bus.emit.failed',
      )
    }
  } else {
    log.debug(
      { userId: payload.userId, sessionId: payload.sessionId },
      'session.event-bus.emit.no-broadcast',
    )
  }
}
