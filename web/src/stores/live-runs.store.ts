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
  /** 仍在跑的本轮 startedAt（ISO）；切会话/刷新后用来续状态栏计时 */
  startedAtFor: (sessionId: string) => string | undefined
  /** 清除某会话的上下文状态 */
  clearContext: (sessionId: string) => void
  /** 服务端权威对齐：把「服务端已不在活跃 run 列表」的本地 running 会话标记为结束（意外中断兜底）。 */
  alignWithServer: (runningSessionIds: string[]) => void
  /**
   * 全量对账（统一绑定层）：以「当前可见全会话 id + 服务端活跃 run 列表」整体重建 running，
   * 缺失会话补 done(灰)，服务端活跃的强制 running，服务端已不在活跃的本地 running 转 interrupted(红)。
   * 由侧栏 reload / 统一绑定入口调用，组件不自建分支。
   */
  reconcileAll: (
    allSessionIds: string[],
    opts?: {
      runningSessionIds?: string[]
      /** 每会话最近一次已结束 run 的持久化结局：有值且本地无 running 时按此补真灰/真红（服务端权威） */
      outcomes?: Record<string, 'done' | 'interrupted'>
    },
  ) => void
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
  startedAtFor: (sessionId) => {
    const info = get().running[sessionId]
    return info?.state === 'running' ? info.startedAt : undefined
  },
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
  reconcileAll: (allSessionIds, opts) => {
    const serverRunning = new Set(opts?.runningSessionIds ?? [])
    const serverOutcomes = opts?.outcomes ?? {}
    set((s) => {
      const now = new Date().toISOString()
      const nowMs = Date.now()
      let changed = false
      const running = { ...s.running }
      const seen = new Set<string>()
      for (const sid of allSessionIds) {
        if (!sid || sid === 'new') continue
        seen.add(sid)
        const prev = running[sid]
        let next: LiveRunInfo
        if (serverRunning.has(sid)) {
          // 服务端权威：仍在跑（以本地保留的 requestId 优先，缺失则占位）
          next = {
            state: 'running',
            requestId: prev?.requestId ?? '',
            startedAt: prev?.startedAt ?? now,
          }
        } else if (prev) {
          // 有本地记录：running 且服务端不在活跃 → 意外中断（红）；否则保留原态
          next =
            prev.state === 'running'
              ? { state: 'interrupted', requestId: prev.requestId, startedAt: prev.startedAt }
              : prev
        } else {
          // 无本地记录且不在活跃：仅当服务端返回持久化结局才补状态点。
          // 服务端 recentOutcomes 只返回 30 分钟窗口内的会话 → 长时间未使用的会话不建记录、无状态点。
          const persisted = serverOutcomes[sid]
          if (!persisted) continue
          next = {
            state: persisted === 'interrupted' ? 'interrupted' : 'done',
            requestId: '',
            startedAt: now,
          }
        }
        if (next.state !== prev?.state || next.requestId !== prev?.requestId) {
          running[sid] = next
          changed = true
        }
      }
      // 状态点策略：只展示最近 30 分钟内对话过的会话。
      // 清理「不在可见列表 或 超出窗口（最后对话已超过 30 分钟）」的本地运行态记录，
      // 让长时间未使用的会话不再显示任何状态点（含灰点）。
      for (const sid of Object.keys(running)) {
        const info = running[sid]!
        const inWindow = info.startedAt && nowMs - Date.parse(info.startedAt) < 30 * 60 * 1000
        if (!seen.has(sid) || !inWindow) {
          if (!serverRunning.has(sid)) {
            delete running[sid]
            changed = true
          }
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
