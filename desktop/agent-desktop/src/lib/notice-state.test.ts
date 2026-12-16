import { describe, expect, it } from 'vitest'
import type { TuiNotice } from '@waw/shared-types'
import { mergeNotice, normalizeNotice, sameNotice, upsertNotices } from './notice-state'

const retry = (attempt: number): TuiNotice => ({
  key: 'retry:1',
  kind: 'llm-retry',
  severity: 'warn',
  title: '模型请求重试',
  data: { attempt, maxAttempts: 5, delayMs: 3000, error: 'reset' },
  at: attempt,
})

describe('notice upsert state machine', () => {
  it('merges same-key attempts without adding new entries', () => {
    const first = upsertNotices(undefined, retry(1))
    expect(first.isNew).toBe(true)
    expect(first.notices).toHaveLength(1)
    const second = upsertNotices(first.notices, retry(2))
    expect(second.isNew).toBe(false)
    expect(second.changed).toBe(true)
    expect(second.notices).toHaveLength(1)
    expect(second.notices[0]?.data).toMatchObject({ attempt: 2, maxAttempts: 5 })
  })

  it('turns the same key into recovered/failed final states while keeping retry context', () => {
    const first = upsertNotices(undefined, retry(2)).notices
    const recovered = upsertNotices(first, {
      key: 'retry:1',
      kind: 'llm-retry-recovered',
      severity: 'success',
      title: '模型请求已恢复',
      data: { retries: 2 },
      at: 10,
      final: true,
    })
    expect(recovered.isNew).toBe(false)
    expect(recovered.notices[0]).toMatchObject({
      key: 'retry:1',
      kind: 'llm-retry-recovered',
      severity: 'success',
      final: true,
      data: { attempt: 2, maxAttempts: 5, retries: 2, error: 'reset' },
    })
    // The pending delay is stale once the retry reached a terminal state.
    expect(recovered.notices[0]?.data?.delayMs).toBeUndefined()

    const failed = upsertNotices(first, {
      key: 'retry:1',
      kind: 'llm-retry-failed',
      severity: 'error',
      title: '模型请求失败',
      data: { retries: 5 },
      at: 11,
      final: true,
    })
    expect(failed.notices[0]).toMatchObject({
      kind: 'llm-retry-failed',
      data: { attempt: 2, maxAttempts: 5, retries: 5, error: 'reset' },
    })
    expect(failed.notices[0]?.data?.delayMs).toBeUndefined()
  })

  it('dedupes an error event matching a retry-failed notice by error text', () => {
    const failed = upsertNotices(undefined, {
      key: 'retry:1',
      kind: 'llm-retry-failed',
      severity: 'error',
      title: '模型请求失败',
      data: { retries: 5, error: 'upstream exploded' },
      at: 1,
      final: true,
    }).notices
    const merged = upsertNotices(failed, {
      key: 'error:abc',
      kind: 'llm-error',
      severity: 'error',
      title: '运行失败',
      data: { error: 'upstream exploded' },
      at: 2,
      final: true,
    })
    expect(merged.isNew).toBe(false)
    expect(merged.notices).toHaveLength(1)
    expect(merged.notices[0]?.data?.error).toBe('upstream exploded')
    expect(sameNotice(failed[0]!, merged.notices[0]!)).toBe(true)
  })

  it('merges run-interrupted notices from meta and the interrupted event', () => {
    const first = upsertNotices(undefined, {
      key: 'run-interrupted:meta',
      kind: 'run-interrupted',
      severity: 'info',
      title: '已中断',
      data: { error: 'aborted' },
      at: 1,
      final: true,
    }).notices
    const merged = upsertNotices(first, {
      key: 'interrupt:event',
      kind: 'run-interrupted',
      severity: 'info',
      title: '已中断',
      data: { reason: 'user_interrupt' },
      at: 2,
      final: true,
    })
    expect(merged.isNew).toBe(false)
    expect(merged.notices).toHaveLength(1)
    expect(merged.notices[0]).toMatchObject({
      key: 'run-interrupted:meta',
      data: { reason: 'user_interrupt', error: 'aborted' },
    })
  })

  it('normalises missing timestamps/keys and merges optional data defensively', () => {
    const normalized = normalizeNotice({
      key: '',
      kind: 'local',
      severity: 'warn',
      title: '提示',
      at: Number.NaN,
      data: { error: 'x', provider: undefined },
    })
    expect(normalized.key).toBeTruthy()
    expect(Number.isFinite(normalized.at)).toBe(true)
    expect(normalized.data).toEqual({ error: 'x' })
    const merged = mergeNotice(
      { key: 'k', kind: 'llm-retry', severity: 'warn', at: 1, data: { attempt: 1, error: 'x' } },
      { key: 'k', kind: 'llm-retry', severity: 'warn', at: 2, data: { attempt: 2 } },
    )
    expect(merged.data).toEqual({ attempt: 2, error: 'x' })
  })
})
