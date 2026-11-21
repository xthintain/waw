/**
 * A frame gap is host-global: the replay buffer is shared by every conversation.
 *
 * The old handler only reloaded the conversation on screen, so a chat that had
 * been busy while the client was away kept a transcript with a hole — and no
 * later open repaired it, because its body still counted as loaded.
 */
import { describe, expect, it } from 'vitest'
import { emptySession } from '../fixtures'
import { reducer } from './reducer'
import { initialState } from './state'
import type { AppState } from '../types'

function stateWith(): AppState {
  return {
    ...initialState(),
    projects: [],
    sessions: [
      { ...emptySession('p1', '正在看', 'a'), bodyLoaded: true },
      { ...emptySession('p1', '后台在跑', 'b'), bodyLoaded: true },
      { ...emptySession('p1', '从没打开过', 'c'), bodyLoaded: false },
    ],
    activeSessionId: 'a',
    runsBySession: {},
  }
}

describe('reducer — tree project actions', () => {
  const project = {
    id: 'p1',
    name: 'app',
    kind: 'local' as const,
    location: '/tmp/app',
    pinned: false,
    archived: false,
    createdAt: 1,
  }

  it('flips only the named project to tree', () => {
    const state: AppState = {
      ...initialState(),
      projects: [project, { ...project, id: 'p2', name: 'other' }],
      sessions: [],
      activeSessionId: '',
    }
    const next = reducer(state, { type: 'project-kind', id: 'p1', kind: 'tree' })
    expect(next.projects[0]?.kind).toBe('tree')
    expect(next.projects[1]?.kind).toBe('local')
  })

  it('attaches a conversation without taking focus or closing a dialog', () => {
    // The host creates this chat for a snapshot or branch fork; the user may be
    // mid-dialog or reading another conversation, and neither may be disturbed.
    const state: AppState = {
      ...initialState(),
      projects: [project],
      sessions: [emptySession('p1', '正在看', 'a')],
      activeSessionId: 'a',
      dialog: 'settings' as const,
    }
    const next = reducer(state, {
      type: 'attach-session',
      session: emptySession('p1', '分支', 'b'),
    })
    expect(next.sessions.map((session) => session.id)).toEqual(['a', 'b'])
    expect(next.activeSessionId).toBe('a')
    expect(next.dialog).toBe('settings')
  })

  it('keeps the loaded copy when the same conversation is attached twice', () => {
    const state: AppState = {
      ...initialState(),
      projects: [project],
      sessions: [{ ...emptySession('p1', '已打开', 'a'), bodyLoaded: true, messages: [] }],
      activeSessionId: 'a',
    }
    const next = reducer(state, {
      type: 'attach-session',
      session: { ...emptySession('p1', '已打开', 'a'), bodyLoaded: false },
    })
    expect(next).toBe(state)
  })
})

describe('reducer — stream-gap', () => {
  it('flags every loaded idle conversation, not only the active one', () => {
    const next = reducer(stateWith(), { type: 'stream-gap' })
    expect(next.sessions.find((s) => s.id === 'a')?.bodyLoaded).toBe(false)
    expect(next.sessions.find((s) => s.id === 'b')?.bodyLoaded).toBe(false)
    // Never loaded: the next open fetches it anyway.
    expect(next.sessions.find((s) => s.id === 'c')?.bodyLoaded).toBe(false)
  })

  it('leaves a conversation with a run in flight alone', () => {
    // Its in-memory tail is newer than the checkpoint on disk; replacing the
    // body now would lose more than the gap did.
    const state: AppState = {
      ...stateWith(),
      runsBySession: { b: { startedAt: 1, phase: '生成中' } },
    }
    const next = reducer(state, { type: 'stream-gap' })
    expect(next.sessions.find((s) => s.id === 'b')?.bodyLoaded).toBe(true)
    expect(next.sessions.find((s) => s.id === 'a')?.bodyLoaded).toBe(false)
  })
})
