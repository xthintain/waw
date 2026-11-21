import { describe, expect, it } from 'vitest'
import type { DesignExecutionEntry } from '@waw/shared-types'
import {
  MAX_ATTEMPTS,
  countStates,
  dependencyOutcome,
  isSettled,
  markFailed,
  markStarted,
  markSucceeded,
  propagateBlocked,
  readyEntries,
} from './machine.js'

const AT = '2026-01-01T00:00:00.000Z'

function entry(
  nodeId: string,
  dependsOn: string[] = [],
  patch: Partial<DesignExecutionEntry> = {},
): DesignExecutionEntry {
  return { nodeId, state: 'waiting', dependsOn, attempts: 0, ...patch }
}

const titles: Record<string, string> = { a: 'A', b: 'B', c: 'C', d: 'D' }
const titleOf = (id: string): string => titles[id] ?? id

describe('dependencyOutcome', () => {
  it('distinguishes satisfied, pending, failed and missing dependencies', () => {
    const entries = [
      entry('a', [], { state: 'implemented' }),
      entry('b', ['a']),
      entry('c', [], { state: 'failed' }),
      entry('d', [], { state: 'blocked' }),
    ]
    const satisfied = new Set(['outside'])
    expect(dependencyOutcome(entries, satisfied, 'a')).toBe('satisfied')
    expect(dependencyOutcome(entries, satisfied, 'b')).toBe('pending')
    expect(dependencyOutcome(entries, satisfied, 'c')).toBe('failed')
    expect(dependencyOutcome(entries, satisfied, 'd')).toBe('failed')
    expect(dependencyOutcome(entries, satisfied, 'outside')).toBe('satisfied')
    expect(dependencyOutcome(entries, satisfied, 'gone')).toBe('missing')
  })
})

describe('readyEntries', () => {
  it('releases only nodes whose dependencies are all satisfied', () => {
    const entries = [
      entry('a'),
      entry('b', ['a']),
      entry('c', ['a', 'outside']),
      entry('d', ['gone']),
    ]
    expect(readyEntries(entries, new Set(['outside'])).map((row) => row.nodeId)).toEqual(['a'])
    const after = entries.map((row) => (row.nodeId === 'a' ? markSucceeded(row, 'ok', AT) : row))
    expect(readyEntries(after, new Set(['outside'])).map((row) => row.nodeId)).toEqual(['b', 'c'])
  })

  it('skips entries that are already running or settled', () => {
    const entries = [
      entry('a', [], { state: 'running' }),
      entry('b', [], { state: 'implemented' }),
      entry('c', [], { state: 'ready' }),
    ]
    expect(readyEntries(entries, new Set()).map((row) => row.nodeId)).toEqual(['c'])
  })
})

describe('dispatch and retry', () => {
  it('counts an attempt when the node starts', () => {
    const started = markStarted(entry('a'), AT)
    expect(started.state).toBe('running')
    expect(started.attempts).toBe(1)
    expect(started.startedAt).toBe(AT)
    expect(started.note).toBeUndefined()
  })

  it('retries once, then fails for good', () => {
    expect(MAX_ATTEMPTS).toBe(2)
    const first = markFailed(markStarted(entry('a'), AT), '网络错误', AT)
    expect(first.state).toBe('ready')
    expect(first.note).toContain('网络错误')
    expect(first.note).toContain('重试')

    const second = markFailed(markStarted(first, AT), '仍失败', AT)
    expect(second.state).toBe('failed')
    expect(second.note).toBe('仍失败')
    expect(second.endedAt).toBe(AT)
  })

  it('records the implementation summary on success', () => {
    const done = markSucceeded(markStarted(entry('a'), AT), '新增了路由', AT)
    expect(done.state).toBe('implemented')
    expect(done.note).toBe('新增了路由')
    expect(done.endedAt).toBe(AT)
  })
})

describe('propagateBlocked', () => {
  it('blocks the transitive closure of a failed dependency', () => {
    const entries = [
      entry('a', [], { state: 'failed', attempts: 2 }),
      entry('b', ['a']),
      entry('c', ['b']),
      entry('d', ['b', 'x']),
      entry('e'),
    ]
    const result = propagateBlocked(entries, new Set(), titleOf)
    expect(result.map((row) => [row.nodeId, row.state])).toEqual([
      ['a', 'failed'],
      ['b', 'blocked'],
      ['c', 'blocked'],
      ['d', 'blocked'],
      ['e', 'waiting'],
    ])
    expect(result[1]?.note).toBe('依赖「A」未完成，未派发')
    // The root cause, not the intermediary, is named.
    expect(result[2]?.note).toBe('依赖「B」未完成，未派发')
    // Untouched entries keep their identity.
    expect(result[4]).toBe(entries[4])
  })

  it('does not block on an unsatisfied dependency that may still finish', () => {
    const entries = [entry('a'), entry('b', ['a'])]
    const result = propagateBlocked(entries, new Set(), titleOf)
    expect(result.every((row) => row.state === 'waiting')).toBe(true)
  })

  it('treats a dependency satisfied outside the run as fine', () => {
    const entries = [entry('b', ['outside'])]
    expect(propagateBlocked(entries, new Set(['outside']), titleOf)[0]?.state).toBe('waiting')
  })
})

describe('settlement', () => {
  it('reports settled only when nothing can progress', () => {
    expect(isSettled([entry('a', [], { state: 'waiting' })])).toBe(false)
    expect(isSettled([entry('a', [], { state: 'ready' })])).toBe(false)
    expect(isSettled([entry('a', [], { state: 'running' })])).toBe(false)
    expect(
      isSettled([
        entry('a', [], { state: 'implemented' }),
        entry('b', [], { state: 'failed' }),
        entry('c', [], { state: 'blocked' }),
      ]),
    ).toBe(true)
  })

  it('counts every state', () => {
    expect(
      countStates([
        entry('a', [], { state: 'implemented' }),
        entry('b', [], { state: 'failed' }),
        entry('c', [], { state: 'blocked' }),
        entry('d', [], { state: 'running' }),
        entry('e'),
        entry('f', [], { state: 'ready' }),
      ]),
    ).toEqual({ implemented: 1, failed: 1, blocked: 1, running: 1, remaining: 2, total: 6 })
  })
})
