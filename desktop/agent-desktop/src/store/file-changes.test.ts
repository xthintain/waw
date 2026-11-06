import { describe, expect, it } from 'vitest'
import { initialState } from './state'
import { reducer } from './reducer'

function stateEndingOnUserTurn() {
  const base = initialState()
  const id = base.sessions[0].id
  return {
    id,
    state: {
      ...base,
      activeSessionId: id,
      sessions: base.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              bodyLoaded: true,
              messages: [
                { id: 'u1', role: 'user' as const, text: '改文件', tools: [], thinking: [] },
              ],
            }
          : session,
      ),
    },
  }
}

describe('reducer — file-edits', () => {
  it('opens a card for this turn when the transcript ends on the user', () => {
    const { id, state } = stateEndingOnUserTurn()
    const next = reducer(state, {
      type: 'file-edits',
      sessionId: id,
      files: [{ path: 'src/a.ts', added: 12, removed: 3 }],
    })
    const messages = next.sessions.find((session) => session.id === id)?.messages ?? []
    expect(messages).toHaveLength(2)
    expect(messages[1]?.role).toBe('assistant')
    expect(messages[1]?.changes).toEqual([{ path: 'src/a.ts', added: 12, removed: 3 }])
    // The tally is a card; it must not leak into the prose either.
    expect(messages[1]?.text).toBe('')
  })

  it('merges a repeated tally instead of listing the same file twice', () => {
    const { id, state } = stateEndingOnUserTurn()
    const once = reducer(state, {
      type: 'file-edits',
      sessionId: id,
      files: [{ path: 'src/a.ts', added: 2, removed: 1 }],
    })
    const twice = reducer(once, {
      type: 'file-edits',
      sessionId: id,
      files: [
        { path: 'src/a.ts', added: 1, removed: 1 },
        { path: 'src/b.ts', added: 4, removed: 0 },
      ],
    })
    const messages = twice.sessions.find((session) => session.id === id)?.messages ?? []
    expect(messages).toHaveLength(2)
    expect(messages[1]?.changes).toEqual([
      { path: 'src/a.ts', added: 3, removed: 2 },
      { path: 'src/b.ts', added: 4, removed: 0 },
    ])
  })
})
