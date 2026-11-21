import { describe, expect, it } from 'vitest'
import { focusRunStatus } from './focus-run'

const lastRun = (outcome: 'done' | 'error' | 'interrupted', elapsedMs: number | null = null) => ({
  sessionId: 's1',
  outcome,
  elapsedMs,
})

describe('focusRunStatus', () => {
  it('reports the tool phase while running', () => {
    expect(focusRunStatus(true, '思考中', null)).toEqual({
      state: 'running',
      label: 'thinking',
      elapsedMs: null,
    })
  })

  it('names the body phase as 回复中', () => {
    expect(focusRunStatus(true, '输出中', lastRun('done'))).toEqual({
      state: 'running',
      label: '回复中',
      elapsedMs: null,
    })
  })

  it('falls back to 运行中 when the phase has no step word', () => {
    expect(focusRunStatus(true, null, null).label).toBe('运行中')
  })

  it('states the terminal outcome and keeps its wall-clock', () => {
    expect(focusRunStatus(false, null, lastRun('error', 4_200))).toEqual({
      state: 'error',
      label: '出错',
      elapsedMs: 4_200,
    })
    expect(focusRunStatus(false, null, lastRun('interrupted')).label).toBe('已中断')
    expect(focusRunStatus(false, null, lastRun('done', 900)).label).toBe('已完成')
  })

  it('reads 空闲 before any run in this conversation', () => {
    expect(focusRunStatus(false, null, null)).toEqual({
      state: 'idle',
      label: '空闲',
      elapsedMs: null,
    })
  })
})
