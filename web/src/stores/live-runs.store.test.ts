import { beforeEach, describe, expect, it } from 'vitest'
import { resetLiveRunsStore, useLiveRunsStore } from './live-runs.store'

describe('live-runs.store 全局会话运行态（三态 + 按 session 隔离）', () => {
  beforeEach(() => resetLiveRunsStore())

  it('markRunning → stateFor 为 running，且按会话隔离', () => {
    useLiveRunsStore.getState().markRunning('s1', 'req-1', '2026-01-01T00:00:00Z')
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('running')
    expect(useLiveRunsStore.getState().stateFor('s2')).toBeNull()
  })

  it('markFinished 正常结束 → done（灰）；interrupted → 红', () => {
    useLiveRunsStore.getState().markRunning('s1', 'req-1')
    useLiveRunsStore.getState().markFinished('s1')
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('done')

    useLiveRunsStore.getState().markRunning('s2', 'req-2')
    useLiveRunsStore.getState().markFinished('s2', { interrupted: true })
    expect(useLiveRunsStore.getState().stateFor('s2')).toBe('interrupted')
  })

  it('anyRunning 仅统计 running', () => {
    useLiveRunsStore.getState().markRunning('s1', 'req-1')
    useLiveRunsStore.getState().markFinished('s1')
    useLiveRunsStore.getState().markRunning('s2', 'req-2')
    expect(useLiveRunsStore.getState().anyRunning(['s1', 's3'])).toBe(false)
    expect(useLiveRunsStore.getState().anyRunning(['s1', 's2'])).toBe(true)
  })

  it('上下文状态按 session 隔离，互不污染', () => {
    const statusA = {
      usedTokens: 10,
      limitTokens: 100,
      thresholdTokens: 80,
      compressed: false,
      elapsedMs: 0,
      running: true,
    }
    const statusB = {
      usedTokens: 999,
      limitTokens: 1000,
      thresholdTokens: 800,
      compressed: true,
      elapsedMs: 5,
      running: false,
    }
    useLiveRunsStore.getState().setContext('s1', statusA as never)
    useLiveRunsStore.getState().setContext('s2', statusB as never)
    expect(useLiveRunsStore.getState().getContext('s1')).toMatchObject({ usedTokens: 10 })
    expect(useLiveRunsStore.getState().getContext('s2')).toMatchObject({ usedTokens: 999 })
    // 清除 s1 不影响 s2
    useLiveRunsStore.getState().clearContext('s1')
    expect(useLiveRunsStore.getState().getContext('s1')).toBeNull()
    expect(useLiveRunsStore.getState().getContext('s2')).toMatchObject({ usedTokens: 999 })
  })

  it('new/空 sessionId 被忽略', () => {
    useLiveRunsStore.getState().markRunning('new', 'req-x')
    useLiveRunsStore.getState().markRunning('', 'req-y')
    useLiveRunsStore.getState().setContext('new', null as never)
    expect(Object.keys(useLiveRunsStore.getState().running)).toHaveLength(0)
    expect(Object.keys(useLiveRunsStore.getState().context)).toHaveLength(0)
  })
})

describe('alignWithServer 意外中断兜底对齐', () => {
  it('服务端已不在活跃列表的 running 会话被标为 interrupted', () => {
    useLiveRunsStore.getState().markRunning('s1', 'r1')
    useLiveRunsStore.getState().markRunning('s2', 'r2')
    // 服务端只有 s2 还在跑（s1 已结束但广播丢失）
    useLiveRunsStore.getState().alignWithServer(['s2'])
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('interrupted')
    expect(useLiveRunsStore.getState().stateFor('s2')).toBe('running')
  })
})
