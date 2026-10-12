// Workflow run 变更广播：workflow-runner 在状态/进度变化时 emit，
// gateway 订阅后推送给 run 所属 session 的 WS（替代前端高频轮询 getRun）。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workflow-run-bus', 'ws', 'basic')

export interface WorkflowRunEventPayload {
  userId: string
  sessionId: string
  runId: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
}

let broadcast: ((payload: WorkflowRunEventPayload) => void) | null = null

export function setWorkflowRunBroadcast(
  fn: ((payload: WorkflowRunEventPayload) => void) | null,
): void {
  broadcast = fn
  log.info({ hasBroadcast: !!fn }, 'workflow-run-bus.setBroadcast')
}

export function emitWorkflowRun(payload: WorkflowRunEventPayload): void {
  if (broadcast) {
    try {
      broadcast(payload)
      log.info(
        {
          userId: payload.userId,
          sessionId: payload.sessionId,
          runId: payload.runId,
          status: payload.status,
        },
        'workflow-run-bus.emit.done',
      )
    } catch (err) {
      log.warn(
        { runId: payload.runId, status: payload.status, err: String(err) },
        'workflow-run-bus.emit.failed',
      )
    }
  } else {
    log.debug(
      { userId: payload.userId, sessionId: payload.sessionId, runId: payload.runId },
      'workflow-run-bus.emit.no-broadcast',
    )
  }
}
