// 路由模块共享的宿主上下文：进程级会话、事件 hub 与响应工具。
import type { ServerResponse } from 'node:http'
import type { loadRemoteBridge } from './bridge.js'
import type { EventHub, HostFrame } from './event-hub.js'
import type { createHostSession } from './session.js'

export interface HostDeps {
  session: ReturnType<typeof createHostSession>
  hub: EventHub
  sseClients: Set<ServerResponse>
  INSTANCE: string
  configDir: string
  /**
   * The workspace the kernel runs in. Plans and goals are persisted under it
   * (`.waw/plans`, `.waw/goals`), so a connecting client's snapshot must read
   * the same root the plan/goal plugins write — not a guess.
   */
  workspaceRoot: string
  broadcastPing: (event: unknown) => void
  writeSse: (res: ServerResponse, event: unknown, seq?: number) => void
  writeFrame: (res: ServerResponse, frame: HostFrame) => void
  loadRemoteBridge: typeof loadRemoteBridge
}
