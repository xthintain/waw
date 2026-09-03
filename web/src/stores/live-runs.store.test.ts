import { beforeEach, describe, expect, it } from 'vitest'
import { resetLiveRunsStore, useLiveRunsStore } from './live-runs.store'

describe('live-runs.store 全局会话运行态（三态 + 按 session 隔离）', () => {
  beforeEach(() => resetLiveRunsStore())

  it('markRunning → stateFor 为 running，且按会话隔离', () => {
    useLiveRunsStore.getState().markRunning('s1', 'req-1', '2026-01-01T00:00:00Z')
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('running')
    expect(useLiveRunsStore.getState().stateFor('s2')).toBeNull()
    expect(useLiveRunsStore.getState().startedAtFor('s1')).toBe('2026-01-01T00:00:00Z')
    expect(useLiveRunsStore.getState().startedAtFor('s2')).toBeUndefined()
  })

  it('startedAtFor 仅在 running 时返回，结束后不再续表', () => {
    useLiveRunsStore.getState().markRunning('s1', 'req-1', '2026-01-01T00:00:00Z')
    useLiveRunsStore.getState().markFinished('s1')
    expect(useLiveRunsStore.getState().startedAtFor('s1')).toBeUndefined()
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

describe('reconcileAll 全量对账（统一绑定层）', () => {
  beforeEach(() => resetLiveRunsStore())

  it('无服务端结局的会话不建状态点（长时间未使用不展示）', () => {
    useLiveRunsStore.getState().markRunning('s1', 'r1')
    useLiveRunsStore.getState().reconcileAll(['s1', 's2', 's3'])
    // s1 本地 running 但服务端不在活跃 → 若在窗口内 interrupted（红）
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('interrupted')
    // s2/s3 无本地记录且无服务端结局 → 不建状态点（null）
    expect(useLiveRunsStore.getState().stateFor('s2')).toBeNull()
    expect(useLiveRunsStore.getState().stateFor('s3')).toBeNull()
  })

  it('服务端活跃会话强制 running；无结局会话不补灰', () => {
    useLiveRunsStore.getState().reconcileAll(['s1', 's2'], {
      runningSessionIds: ['s1'],
    })
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('running')
    expect(useLiveRunsStore.getState().stateFor('s2')).toBeNull()
    // 再次对账，服务端 s1 已不在活跃 → running 转 interrupted
    useLiveRunsStore.getState().reconcileAll(['s1', 's2'])
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('interrupted')
    expect(useLiveRunsStore.getState().stateFor('s2')).toBeNull()
  })

  it('清理不在可见列表内的孤儿运行态记录', () => {
    useLiveRunsStore.getState().markRunning('s9', 'r9')
    useLiveRunsStore.getState().reconcileAll(['s1', 's2'])
    expect(useLiveRunsStore.getState().stateFor('s9')).toBeNull()
  })

  it('窗口内且有服务端结局的会话补真灰/真红；无结局不建点', () => {
    // 服务端 recentOutcomes 只返回 30 分钟窗口内会话 → outcomes 决定是否展示状态点
    useLiveRunsStore.getState().reconcileAll(['s1', 's2', 's3'], {
      outcomes: { s1: 'interrupted', s2: 'done' },
    })
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('interrupted')
    expect(useLiveRunsStore.getState().stateFor('s2')).toBe('done')
    expect(useLiveRunsStore.getState().stateFor('s3')).toBeNull() // 无结局 → 无状态点
  })

  it('幂等：状态无变化时不 bump nonce（避免驱动侧栏无谓重渲染）', () => {
    useLiveRunsStore.getState().reconcileAll(['s1', 's2'])
    const nonce1 = useLiveRunsStore.getState().nonce
    // 相同输入再对账：三态无变化 → 不 bump
    useLiveRunsStore.getState().reconcileAll(['s1', 's2'])
    expect(useLiveRunsStore.getState().nonce).toBe(nonce1)
  })

  it('已 done 会话保留 done，不被重新转红', () => {
    useLiveRunsStore.getState().markFinished('s1') // done（灰）
    useLiveRunsStore.getState().reconcileAll(['s1'])
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('done')
  })

  it('outcomes 持久化结局优先：interrupted 补真红，done 补真灰', () => {
    useLiveRunsStore.getState().reconcileAll(['s1', 's2'], {
      outcomes: { s1: 'interrupted', s2: 'done' },
    })
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('interrupted')
    expect(useLiveRunsStore.getState().stateFor('s2')).toBe('done')
  })

  it('outcomes 不覆盖本地 running 状态（活跃 run 仍绿）', () => {
    useLiveRunsStore.getState().markRunning('s1', 'r1')
    useLiveRunsStore.getState().reconcileAll(['s1', 's2'], {
      runningSessionIds: ['s1'],
      outcomes: { s1: 'done', s2: 'interrupted' },
    })
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('running')
    expect(useLiveRunsStore.getState().stateFor('s2')).toBe('interrupted')
  })

  it('reconcileAll 忽略 new/空 sessionId，不为其建状态点', () => {
    useLiveRunsStore.getState().reconcileAll(['new', '', 's1'], {
      outcomes: { s1: 'done' },
    })
    expect(useLiveRunsStore.getState().stateFor('new')).toBeNull()
    expect(useLiveRunsStore.getState().stateFor('')).toBeNull()
    expect(useLiveRunsStore.getState().stateFor('s1')).toBe('done')
  })
})
