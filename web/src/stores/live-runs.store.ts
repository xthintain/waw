// 全局「会话运行态 + 上下文状态栏」：按 sessionId 隔离。
// - running：sessionId → 三态（running/done/interrupted）
// - context：sessionId → 上下文状态栏数据（tokens/elapsed/remote 等），切会话各自保留
// 状态转换由「对话主动触发」驱动（服务端 run_ended 广播 + run_started/context_stats 事件带 sessionId），
// 不依赖请求绑定反查、不依赖切换对话、不轮询。
import { create } from 'zustand'
import type { ChatRunStatus } from '../components/chat/ChatStatusBar'

export type SessionRunState = 'running' | 'done' | 'interrupted'

export interface LiveRunInfo {
  state: SessionRunState
  requestId: string
  startedAt: string
}

interface LiveRunsState {
  /** sessionId → 运行态快照 */
  running: Record<string, LiveRunInfo>
  /** sessionId → 上下文状态栏数据（按会话隔离） */
  context: Record<string, ChatRunStatus>
  /** 单调版本号：侧栏只订阅它 */
  nonce: number
  markRunning: (sessionId: string, requestId: string, startedAt?: string) => void
  markFinished: (sessionId: string, opts?: { interrupted?: boolean; endedAt?: string }) => void
  stateFor: (sessionId: string) => SessionRunState | null
  anyRunning: (sessionIds: string[]) => boolean
  /** 按会话写上下文状态（run_started 初始化 / context_stats 刷新） */
  setContext: (sessionId: string, status: ChatRunStatus) => void
  patchContext: (sessionId: string, patch: Partial<ChatRunStatus>) => void
  /** 按会话取上下文状态（切回时恢复） */
  getContext: (sessionId: string) => ChatRunStatus | null
  /** 清除某会话的上下文状态 */
  clearContext: (sessionId: string) => void
  /** 服务端权威对齐：把「服务端已不在活跃 run 列表」的本地 running 会话标记为结束（意外中断兜底）。 */
  alignWithServer: (runningSessionIds: string[]) => void
  resetRunning: (running: Record<string, LiveRunInfo>) => void
}

export const useLiveRunsStore = create<LiveRunsState>((set, get) => ({
  running: {},
  context: {},
  nonce: 0,
  markRunning: (sessionId, requestId, startedAt) => {
    if (!sessionId || sessionId === 'new') return
    set((s) => ({
      running: {
        ...s.running,
        [sessionId]: {
          state: 'running',
          requestId,
          startedAt: startedAt ?? new Date().toISOString(),
        },
      },
      nonce: s.nonce + 1,
    }))
  },
  markFinished: (sessionId, opts) => {
    if (!sessionId || sessionId === 'new') return
    set((s) => {
      const prev = s.running[sessionId]
      const startedAt = prev?.startedAt ?? new Date().toISOString()
      const state: SessionRunState = opts?.interrupted ? 'interrupted' : 'done'
      const running = {
        ...s.running,
        [sessionId]: { state, requestId: prev?.requestId ?? '', startedAt },
      }
      return { running, nonce: s.nonce + 1 }
    })
  },
  stateFor: (sessionId) => get().running[sessionId]?.state ?? null,
  anyRunning: (sessionIds) => sessionIds.some((id) => get().running[id]?.state === 'running'),
  setContext: (sessionId, status) => {
    if (!sessionId || sessionId === 'new') return
    set((s) => ({ context: { ...s.context, [sessionId]: status }, nonce: s.nonce + 1 }))
  },
  patchContext: (sessionId, patch) => {
    if (!sessionId || sessionId === 'new') return
    set((s) => {
      const prev = s.context[sessionId]
      if (!prev) return s
      return { context: { ...s.context, [sessionId]: { ...prev, ...patch } }, nonce: s.nonce + 1 }
    })
  },
  getContext: (sessionId) => get().context[sessionId] ?? null,
  clearContext: (sessionId) => {
    if (!sessionId || sessionId === 'new') return
    set((s) => {
      if (!s.context[sessionId]) return s
      const context = { ...s.context }
      delete context[sessionId]
      return { context, nonce: s.nonce + 1 }
    })
  },
  resetRunning: (running) => set({ running, nonce: get().nonce + 1 }),
  alignWithServer: (runningSessionIds) => {
    set((s) => {
      const set = new Set(runningSessionIds)
      let changed = false
      const running = { ...s.running }
      for (const sid of Object.keys(running)) {
        if (running[sid]!.state === 'running' && !set.has(sid)) {
          running[sid] = {
            ...running[sid]!,
            state: 'interrupted',
            startedAt: new Date().toISOString(),
          }
          changed = true
        }
      }
      if (!changed) return s
      return { running, nonce: s.nonce + 1 }
    })
  },
}))

/** 测试/热更新用 */
export function resetLiveRunsStore(): void {
  useLiveRunsStore.setState({ running: {}, context: {}, nonce: 0 })
}
