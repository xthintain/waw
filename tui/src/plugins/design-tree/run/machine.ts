/**
 * 并行实现运行的状态机（纯函数）。
 *
 * 每个执行单元只有六个状态，阻塞语义由「依赖结果」决定：
 *
 *   waiting --依赖全部满足--> ready --派发--> running
 *   running --成功--> implemented
 *   running --失败且 attempts<2--> ready（重试一次）
 *   running --失败且 attempts=2--> failed
 *   waiting|ready --任一依赖 failed/blocked--> blocked（沿依赖传递）
 *
 * 依赖未完成时节点停在 `waiting`，不占并发名额、不消耗 agent。依赖失败时下游
 * 直接 `blocked`，不再等待也不会被派发；与该依赖无关的节点照常跑完。
 */
import type { DesignExecutionEntry } from '@waw/shared-types'

/** One retry for a transport/model hiccup; a second failure is the node's verdict. */
export const MAX_ATTEMPTS = 2

export type DependencyOutcome = 'satisfied' | 'pending' | 'failed' | 'missing'

export function dependencyOutcome(
  entries: readonly DesignExecutionEntry[],
  satisfied: ReadonlySet<string>,
  depId: string,
): DependencyOutcome {
  const entry = entries.find((row) => row.nodeId === depId)
  if (!entry) return satisfied.has(depId) ? 'satisfied' : 'missing'
  if (entry.state === 'implemented') return 'satisfied'
  if (entry.state === 'failed' || entry.state === 'blocked') return 'failed'
  return 'pending'
}

/** Waiting/ready entries whose every dependency is satisfied. */
export function readyEntries(
  entries: readonly DesignExecutionEntry[],
  satisfied: ReadonlySet<string>,
): DesignExecutionEntry[] {
  return entries.filter(
    (entry) =>
      (entry.state === 'waiting' || entry.state === 'ready') &&
      entry.dependsOn.every((dep) => dependencyOutcome(entries, satisfied, dep) === 'satisfied'),
  )
}

/**
 * Block everything whose dependencies can no longer succeed, transitively.
 *
 * The returned list is new objects; untouched entries keep their identity so
 * callers can diff cheaply.
 */
export function propagateBlocked(
  entries: readonly DesignExecutionEntry[],
  satisfied: ReadonlySet<string>,
  titleOf: (id: string) => string,
): DesignExecutionEntry[] {
  let current = [...entries]
  let changed = true
  while (changed) {
    changed = false
    current = current.map((entry) => {
      if (entry.state !== 'waiting' && entry.state !== 'ready') return entry
      const blocker = entry.dependsOn.find(
        (dep) => dependencyOutcome(current, satisfied, dep) === 'failed',
      )
      if (!blocker) return entry
      changed = true
      return {
        ...entry,
        state: 'blocked' as const,
        endedAt: new Date().toISOString(),
        note: `依赖「${titleOf(blocker)}」未完成，未派发`,
      }
    })
  }
  return current
}

export function markStarted(entry: DesignExecutionEntry, at: string): DesignExecutionEntry {
  return {
    ...entry,
    state: 'running',
    attempts: entry.attempts + 1,
    startedAt: at,
    endedAt: undefined,
    note: undefined,
  }
}

export function markSucceeded(
  entry: DesignExecutionEntry,
  note: string | undefined,
  at: string,
): DesignExecutionEntry {
  return {
    ...entry,
    state: 'implemented',
    endedAt: at,
    ...(note ? { note } : {}),
  }
}

/** A failure either schedules the one retry (`ready`) or is final (`failed`). */
export function markFailed(
  entry: DesignExecutionEntry,
  reason: string,
  at: string,
): DesignExecutionEntry {
  if (entry.attempts < MAX_ATTEMPTS) {
    return {
      ...entry,
      state: 'ready',
      note: `第 ${entry.attempts} 次失败：${reason}；重试`,
    }
  }
  return {
    ...entry,
    state: 'failed',
    endedAt: at,
    note: reason,
  }
}

/** No node can still make progress on its own. */
export function isSettled(entries: readonly DesignExecutionEntry[]): boolean {
  return entries.every(
    (entry) =>
      entry.state === 'implemented' || entry.state === 'failed' || entry.state === 'blocked',
  )
}

export function countStates(entries: readonly DesignExecutionEntry[]): {
  implemented: number
  failed: number
  blocked: number
  running: number
  remaining: number
  total: number
} {
  const count = (state: DesignExecutionEntry['state']): number =>
    entries.filter((entry) => entry.state === state).length
  return {
    implemented: count('implemented'),
    failed: count('failed'),
    blocked: count('blocked'),
    running: count('running'),
    remaining: entries.filter((entry) => entry.state === 'waiting' || entry.state === 'ready')
      .length,
    total: entries.length,
  }
}
