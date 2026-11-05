import { describe, expect, it } from 'vitest'
import { initialState } from './state'
import { reducer } from './reducer'

function stateWithRun() {
  const base = initialState()
  const id = base.sessions[0].id
  return {
    id,
    state: {
      ...base,
      activeSessionId: id,
      runsBySession: { [id]: { startedAt: 1, phase: '生成中' } },
      running: true,
      runningSessionId: id,
      runStartedAt: 1,
      runPhase: '生成中',
    },
  }
}

describe('reducer — host-restart', () => {
  it('retires every run slot and marks the active one interrupted', () => {
    const { id, state } = stateWithRun()
    const next = reducer(state, { type: 'host-restart' })
    expect(next.runsBySession).toEqual({})
    expect(next.running).toBe(false)
    expect(next.runningSessionId).toBeNull()
    expect(next.runPhase).toBeNull()
    expect(next.lastRun).toEqual({ sessionId: id, outcome: 'interrupted', elapsedMs: null })
  })

  it('reloads the body of a conversation that was mid-run', () => {
    const { id, state } = stateWithRun()
    const loaded = {
      ...state,
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, bodyLoaded: true } : session,
      ),
    }
    const next = reducer(loaded, { type: 'host-restart' })
    expect(next.sessions.find((session) => session.id === id)?.bodyLoaded).toBe(false)
  })

  it('leaves the state alone when nothing was running', () => {
    const state = initialState()
    expect(reducer(state, { type: 'host-restart' })).toBe(state)
  })
})
