/**
 * The plan/goal caches are fed from two directions: live frames while a socket
 * lives, and the host's connect snapshot after one (re)starts. Arrival order is
 * not trustworthy across a reconnect, so the objects' own `updatedAt` decides.
 */
import { describe, expect, it } from 'vitest'
import type { SessionGoal, SessionPlan } from '@waw/shared-types'
import { readGoal, syncGoalFromServer } from './goal-store'
import { readPlan, syncPlanFromServer } from './plan-store'

function plan(sessionId: string, updatedAt: string, title = 'plan'): SessionPlan {
  return {
    id: `p-${sessionId}`,
    sessionId,
    kind: 'feature',
    title,
    objective: 'objective',
    status: 'active',
    todos: [],
    planDir: '.waw/plans/x',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
  }
}

function goal(updatedAt: string, objective = 'goal'): SessionGoal {
  return {
    objective,
    status: 'active',
    startedAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    iterationCount: 0,
  }
}

describe('plan cache', () => {
  it('keeps the newer plan when a stale snapshot arrives late', () => {
    syncPlanFromServer('s-late', plan('s-late', '2026-01-02T00:00:00.000Z', 'new'))
    syncPlanFromServer('s-late', plan('s-late', '2026-01-01T00:00:00.000Z', 'old'))
    expect(readPlan('s-late')?.title).toBe('new')
  })

  it('still applies a newer plan over an older one', () => {
    syncPlanFromServer('s-newer', plan('s-newer', '2026-01-01T00:00:00.000Z', 'old'))
    syncPlanFromServer('s-newer', plan('s-newer', '2026-01-02T00:00:00.000Z', 'new'))
    expect(readPlan('s-newer')?.title).toBe('new')
  })

  it('clears on null regardless of timestamps', () => {
    syncPlanFromServer('s-clear', plan('s-clear', '2026-01-02T00:00:00.000Z'))
    syncPlanFromServer('s-clear', null)
    expect(readPlan('s-clear')).toBeNull()
  })

  it('accepts the first plan it ever sees', () => {
    syncPlanFromServer('s-first', plan('s-first', '2026-01-01T00:00:00.000Z', 'first'))
    expect(readPlan('s-first')?.title).toBe('first')
  })

  it('without a session returns the newest plan, not the last one inserted', () => {
    // Map order is insertion order; the older plan arrived last here.
    syncPlanFromServer('s-newest', plan('s-newest', '2026-01-03T00:00:00.000Z', 'newest'))
    syncPlanFromServer('s-stale', plan('s-stale', '2026-01-01T00:00:00.000Z', 'older'))
    expect(readPlan()?.title).toBe('newest')
  })
})

describe('goal cache', () => {
  it('keeps the newer goal when a stale snapshot arrives late', () => {
    syncGoalFromServer('g-late', goal('2026-01-02T00:00:00.000Z', 'new'))
    syncGoalFromServer('g-late', goal('2026-01-01T00:00:00.000Z', 'old'))
    expect(readGoal('g-late')?.objective).toBe('new')
  })

  it('clears on null', () => {
    syncGoalFromServer('g-clear', goal('2026-01-02T00:00:00.000Z'))
    syncGoalFromServer('g-clear', null)
    expect(readGoal('g-clear')).toBeNull()
  })

  it('without a session returns the newest goal, not the last one inserted', () => {
    syncGoalFromServer('g-newest', goal('2026-01-03T00:00:00.000Z', 'newest'))
    syncGoalFromServer('g-stale', goal('2026-01-01T00:00:00.000Z', 'older'))
    expect(readGoal()?.objective).toBe('newest')
  })
})
