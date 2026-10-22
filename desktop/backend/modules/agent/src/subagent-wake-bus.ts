// subagent-wake-bus：subagent 后台完成 → gateway 的广播总线。
// 用 setter 注册回调（零循环依赖，与 session-event-bus / plugin-event-bus 一致）。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('subagent-wake-bus', 'ws', 'basic')

export interface SubagentWakePayload {
  userId: string
  sessionId: string
  /** 后台 subagent runId */
  runId: string
  /** 子任务聚合结果 */
  results: Array<{ id: string; ok: boolean; text?: string; error?: string }>
  submittedAt: number
  finishedAt: number
}

let broadcast: ((payload: SubagentWakePayload) => void) | null = null

export function setSubagentWakeBroadcast(
  fn: ((payload: SubagentWakePayload) => void) | null,
): void {
  broadcast = fn
  log.info({ hasBroadcast: !!fn }, 'subagent.wake-bus.setBroadcast')
}

export function emitSubagentWake(payload: SubagentWakePayload): void {
  if (!broadcast) {
    log.debug(
      { userId: payload.userId, sessionId: payload.sessionId, runId: payload.runId },
      'subagent.wake-bus.emit.no-broadcast',
    )
    return
  }
  try {
    broadcast(payload)
    log.info(
      { userId: payload.userId, sessionId: payload.sessionId, runId: payload.runId },
      'subagent.wake-bus.emit.done',
    )
  } catch (err) {
    // 广播失败不影响 subagent 工具成功路径
    log.warn(
      {
        userId: payload.userId,
        sessionId: payload.sessionId,
        runId: payload.runId,
        err: String(err),
      },
      'subagent.wake-bus.emit.failed',
    )
  }
}
