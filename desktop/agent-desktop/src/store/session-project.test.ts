/**
 * Creating a remote project adopts the open conversation, so the sidebar and
 * the host binding agree on where it belongs. Without the reducer case the
 * dispatch is a no-op and the chat stays under 默认项目.
 */
import { describe, expect, it } from 'vitest'
import { emptySession } from '../fixtures'
import { reducer } from './reducer'
import { initialState } from './state'

describe('reducer — session-project', () => {
  it('moves one conversation into the project and leaves the rest alone', () => {
    const state = {
      ...initialState(),
      sessions: [emptySession('default', '当前对话', 'a'), emptySession('default', '别的', 'b')],
      activeSessionId: 'a',
    }
    const next = reducer(state, { type: 'session-project', sessionId: 'a', projectId: 'p-remote' })
    expect(next.sessions.find((s) => s.id === 'a')?.projectId).toBe('p-remote')
    expect(next.sessions.find((s) => s.id === 'b')?.projectId).toBe('default')
  })

  it('keeps the project when it already matches', () => {
    const state = {
      ...initialState(),
      sessions: [emptySession('p-remote', '当前对话', 'a')],
      activeSessionId: 'a',
    }
    const next = reducer(state, { type: 'session-project', sessionId: 'a', projectId: 'p-remote' })
    expect(next.sessions.find((s) => s.id === 'a')?.projectId).toBe('p-remote')
  })
})
