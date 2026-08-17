// 会话元数据变更广播（标题等）：gateway 订阅后推给对应用户的 WS。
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
}

export function emitSessionUpdated(payload: SessionUpdatedPayload): void {
  if (broadcast) {
    try {
      broadcast(payload)
    } catch {
      // 广播失败不影响工具成功路径
    }
  }
}
