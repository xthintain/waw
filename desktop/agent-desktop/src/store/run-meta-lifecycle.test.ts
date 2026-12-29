import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptySession } from '../fixtures'
import { RUN_META_KEY, writeRunMetaMap } from '../lib/run-meta-store'
import type { AppState, Project } from '../types'
import { reducer } from './reducer'
import { initialState } from './state'

const PROJECT_1: Project = {
  id: 'p1',
  name: 'Project 1',
  kind: 'local',
  location: '/tmp/p1',
  pinned: false,
  archived: false,
  createdAt: 1,
}

const PROJECT_2: Project = {
  id: 'p2',
  name: 'Project 2',
  kind: 'local',
  location: '/tmp/p2',
  pinned: false,
  archived: false,
  createdAt: 2,
}

function makeBaseState(): AppState {
  return {
    ...initialState(),
    projects: [PROJECT_1, PROJECT_2],
    sessions: [
      { ...emptySession('p1', 'Active', 'a'), bodyLoaded: true },
      { ...emptySession('p1', 'Background', 'b'), bodyLoaded: true },
      { ...emptySession('p2', 'Other Project', 'c'), bodyLoaded: true },
    ],
    activeSessionId: 'a',
    runsBySession: {},
    lastRun: null,
    lastRunMetaBySession: {},
  }
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('lastRunMetaBySession lifecycle', () => {
  it('hydrates initialState from persisted run-meta-store', () => {
    writeRunMetaMap({
      s1: { elapsedMs: 1234, endedAt: 1_700_000_000_000 },
    })
    const state = initialState()
    expect(state.lastRunMetaBySession).toEqual({
      s1: { elapsedMs: 1234, endedAt: 1_700_000_000_000 },
    })
    expect(JSON.parse(localStorage.getItem(RUN_META_KEY) ?? '{}')).toEqual({
      s1: { elapsedMs: 1234, endedAt: 1_700_000_000_000 },
    })
  })

  it('uses host endedAt in run-timing and falls back to Date.now() when omitted', () => {
    vi.useFakeTimers()
    vi.setSystemTime(50_000)

    const withHostTime = reducer(makeBaseState(), {
      type: 'run-timing',
      sessionId: 'a',
      elapsedMs: 2_500,
      endedAt: 42_000,
    })
    expect(withHostTime.lastRunMetaBySession?.a).toEqual({ elapsedMs: 2_500, endedAt: 42_000 })

    const fallback = reducer(withHostTime, {
      type: 'run-timing',
      sessionId: 'b',
      elapsedMs: 900,
    })
    expect(fallback.lastRunMetaBySession?.b).toEqual({ elapsedMs: 900, endedAt: 50_000 })
  })

  it('clears stale elapsedMs on fresh running: true and never leaks across turns in run-outcome', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    let state = reducer(makeBaseState(), {
      type: 'run-timing',
      sessionId: 'a',
      elapsedMs: 3_400,
      endedAt: 9_000,
    })
    state = reducer(state, { type: 'run-outcome', sessionId: 'a', outcome: 'done' })
    expect(state.lastRunMetaBySession?.a).toEqual({ elapsedMs: 3_400, endedAt: 10_000 })

    // Re-asserting running mid-stream shouldn't wipe metadata until a fresh run starts.
    vi.setSystemTime(12_000)
    state = reducer(state, { type: 'running', running: true, sessionId: 'a' })
    expect(state.lastRunMetaBySession?.a).toBeUndefined()

    // Mid-run re-announce preserves the run timing that just landed.
    state = reducer(state, {
      type: 'run-timing',
      sessionId: 'a',
      elapsedMs: 500,
      endedAt: 12_500,
    })
    state = reducer(state, { type: 'running', running: true, sessionId: 'a' })
    expect(state.lastRunMetaBySession?.a).toEqual({ elapsedMs: 500, endedAt: 12_500 })

    // Even if another session overwrote lastRun, session a keeps its own current-turn run-timing.
    vi.setSystemTime(20_000)
    state = reducer(state, { type: 'run-outcome', sessionId: 'b', outcome: 'done' })
    state = reducer(state, { type: 'run-outcome', sessionId: 'a', outcome: 'error' })
    expect(state.lastRunMetaBySession?.a).toEqual({ elapsedMs: 500, endedAt: 20_000 })
  })

  it('writes fallback meta on local cancel running: false without overwriting run-timing', () => {
    vi.useFakeTimers()
    vi.setSystemTime(30_000)

    let state = reducer(makeBaseState(), { type: 'running', running: true, sessionId: 'a' })
    vi.setSystemTime(32_500)
    state = reducer(state, { type: 'running', running: false, sessionId: 'a' })
    expect(state.lastRunMetaBySession?.a).toEqual({ elapsedMs: 2_500, endedAt: 32_500 })

    // Duplicate running: false when idle should not overwrite endedAt.
    vi.setSystemTime(35_000)
    state = reducer(state, { type: 'running', running: false, sessionId: 'a' })
    expect(state.lastRunMetaBySession?.a).toEqual({ elapsedMs: 2_500, endedAt: 32_500 })

    // When run-timing already recorded elapsedMs for the turn, running: false leaves it intact.
    state = reducer(state, { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, {
      type: 'run-timing',
      sessionId: 'a',
      elapsedMs: 1_800,
      endedAt: 36_000,
    })
    vi.setSystemTime(36_500)
    state = reducer(state, { type: 'running', running: false, sessionId: 'a' })
    expect(state.lastRunMetaBySession?.a).toEqual({ elapsedMs: 1_800, endedAt: 36_000 })
  })

  it('records lastRunMetaBySession for background sessions on host-restart and host-lost', () => {
    vi.useFakeTimers()
    vi.setSystemTime(40_000)

    const runningState: AppState = {
      ...makeBaseState(),
      activeSessionId: 'a',
      runsBySession: {
        a: { startedAt: 1, phase: '生成中' },
        b: { startedAt: 2, phase: '工具中' },
      },
      lastRunMetaBySession: {
        a: { elapsedMs: 100, endedAt: 10 },
        b: { elapsedMs: 200, endedAt: 20 },
      },
    }

    const restarted = reducer(runningState, { type: 'host-restart', sessionIds: ['c'] })
    expect(restarted.lastRunMetaBySession?.a).toEqual({ elapsedMs: null, endedAt: 40_000 })
    expect(restarted.lastRunMetaBySession?.b).toEqual({ elapsedMs: null, endedAt: 40_000 })
    expect(restarted.lastRunMetaBySession?.c).toEqual({ elapsedMs: null, endedAt: 40_000 })

    const lost = reducer(runningState, { type: 'host-lost' })
    expect(lost.lastRunMetaBySession?.a).toEqual({ elapsedMs: null, endedAt: 40_000 })
    expect(lost.lastRunMetaBySession?.b).toEqual({ elapsedMs: null, endedAt: 40_000 })
  })

  it('cleans up, migrates, and prunes lastRunMetaBySession across session/project actions', () => {
    const base: AppState = {
      ...makeBaseState(),
      lastRunMetaBySession: {
        a: { elapsedMs: 100, endedAt: 1000 },
        b: { elapsedMs: 200, endedAt: 2000 },
        c: { elapsedMs: 300, endedAt: 3000 },
        orphan: { elapsedMs: 400, endedAt: 4000 },
      },
    }

    const cleared = reducer(base, { type: 'clear-transcript', sessionId: 'a' })
    expect(cleared.lastRunMetaBySession?.a).toBeUndefined()
    expect(cleared.lastRunMetaBySession?.b).toEqual({ elapsedMs: 200, endedAt: 2000 })

    const deletedSession = reducer(base, { type: 'delete-session', id: 'b' })
    expect(deletedSession.lastRunMetaBySession?.b).toBeUndefined()
    expect(deletedSession.lastRunMetaBySession?.a).toEqual({ elapsedMs: 100, endedAt: 1000 })

    const deletedProject = reducer(base, { type: 'delete-project', id: 'p1' })
    expect(deletedProject.lastRunMetaBySession?.a).toBeUndefined()
    expect(deletedProject.lastRunMetaBySession?.b).toBeUndefined()
    expect(deletedProject.lastRunMetaBySession?.c).toEqual({ elapsedMs: 300, endedAt: 3000 })

    const rebased = reducer(base, {
      type: 'rebase-session-id',
      fromId: 'a',
      toId: 'host-a',
    })
    expect(rebased.lastRunMetaBySession?.a).toBeUndefined()
    expect(rebased.lastRunMetaBySession?.['host-a']).toEqual({ elapsedMs: 100, endedAt: 1000 })

    // When target already has meta, keep target and drop placeholder key.
    const rebasedExisting = reducer(base, {
      type: 'rebase-session-id',
      fromId: 'a',
      toId: 'b',
    })
    expect(rebasedExisting.lastRunMetaBySession?.a).toBeUndefined()
    expect(rebasedExisting.lastRunMetaBySession?.b).toEqual({ elapsedMs: 200, endedAt: 2000 })

    const hydrated = reducer(base, {
      type: 'hydrate',
      projects: [PROJECT_1],
      sessions: [emptySession('p1', 'Active', 'a')],
      activeSessionId: 'a',
    })
    expect(hydrated.lastRunMetaBySession).toEqual({
      a: { elapsedMs: 100, endedAt: 1000 },
    })
  })
})

describe('edit-user-message attachments and stale meta cleanup', () => {
  it('filters out empty-id attachments, omits empty array, and clears stale run meta', () => {
    let state: AppState = {
      ...makeBaseState(),
      lastRunMetaBySession: { a: { elapsedMs: 999, endedAt: 5000 } },
    }
    state = reducer(state, {
      type: 'replace-messages',
      sessionId: 'a',
      messages: [
        {
          id: 'u1',
          role: 'user',
          text: 'mixed attachments',
          tools: [],
          thinking: [],
          attachments: [
            { id: '', name: 'ghost.png' },
            { id: 'att-1', name: 'real.png' },
          ],
        },
        {
          id: 'u2',
          role: 'user',
          text: 'only ghost attachments',
          tools: [],
          thinking: [],
          attachments: [{ id: '', name: 'ghost-only.png' }],
        },
      ],
    })

    const afterU2 = reducer(state, {
      type: 'edit-user-message',
      sessionId: 'a',
      messageId: 'u2',
      text: 'edited u2',
    })
    const editedU2 = afterU2.sessions.find((s) => s.id === 'a')?.messages.find((m) => m.id === 'u2')
    expect(editedU2?.attachments).toBeUndefined()
    expect(afterU2.lastRunMetaBySession?.a).toBeUndefined()

    const afterU1 = reducer(state, {
      type: 'edit-user-message',
      sessionId: 'a',
      messageId: 'u1',
      text: 'edited u1',
    })
    const editedU1 = afterU1.sessions.find((s) => s.id === 'a')?.messages.find((m) => m.id === 'u1')
    expect(editedU1?.attachments).toEqual([{ id: 'att-1', name: 'real.png' }])
    expect(afterU1.lastRunMetaBySession?.a).toBeUndefined()
  })
})

describe('select-project archived session preference', () => {
  it('prefers unarchived session and falls back to archived when all are archived', () => {
    const state: AppState = {
      ...makeBaseState(),
      sessions: [
        { ...emptySession('p1', 'Archived', 'p1-arch'), archived: true },
        { ...emptySession('p1', 'Live', 'p1-live'), archived: false },
        { ...emptySession('p2', 'Only Archived', 'p2-arch'), archived: true },
      ],
      activeSessionId: 'p2-arch',
    }

    const p1 = reducer(state, { type: 'select-project', id: 'p1' })
    expect(p1.activeSessionId).toBe('p1-live')

    const p2 = reducer(p1, { type: 'select-project', id: 'p2' })
    expect(p2.activeSessionId).toBe('p2-arch')
  })
})
