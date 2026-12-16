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

describe('reducer — host-lost', () => {
  /**
   * The reported bug: the host died mid-call, the banner said it was
   * restarting, and the tool card kept its `Running` badge forever because no
   * process was left to send the result.
   */
  it('settles a call the dead host never answered', () => {
    const base = initialState()
    const id = base.sessions[0].id
    const state = {
      ...base,
      activeSessionId: id,
      sessions: base.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              bodyLoaded: true,
              slot: {
                key: 't1',
                kind: 'tool' as const,
                title: 'host::restart',
                description: '',
                running: true,
              },
              messages: [
                {
                  id: 'a1',
                  role: 'assistant' as const,
                  text: '',
                  thinking: [
                    { id: 'th1', text: '...', status: 'streaming' as const, startedAt: 1 },
                  ],
                  tools: [
                    {
                      id: 't1',
                      name: 'host::restart',
                      description: '',
                      status: 'running' as const,
                      args: '',
                      result: '',
                    },
                    {
                      id: 't0',
                      name: 'shell::exec',
                      description: '',
                      status: 'done' as const,
                      args: '',
                      result: 'ok',
                    },
                  ],
                },
              ],
            }
          : session,
      ),
    }
    const next = reducer(state, { type: 'host-lost' })
    const session = next.sessions.find((item) => item.id === id)
    expect(session?.messages[0]?.tools[0]).toMatchObject({ status: 'error' })
    expect(session?.messages[0]?.tools[0]?.result).toContain('宿主已断开')
    // A finished call is evidence; only the in-flight one is lost.
    expect(session?.messages[0]?.tools[1]).toMatchObject({ status: 'done', result: 'ok' })
    expect(session?.messages[0]?.thinking[0]?.status).toBe('done')
    expect(session?.slot?.running).toBe(false)
  })

  it('retires the run slots it can still see', () => {
    const { id, state } = stateWithRun()
    const next = reducer(state, { type: 'host-lost' })
    expect(next.runsBySession).toEqual({})
    expect(next.running).toBe(false)
    expect(next.lastRun).toEqual({ sessionId: id, outcome: 'interrupted', elapsedMs: null })
  })

  it('leaves a quiet transcript alone', () => {
    const base = initialState()
    const next = reducer(base, { type: 'host-lost' })
    expect(next.sessions).toBe(base.sessions)
  })
})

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

  /**
   * A restarted shell replays the stream (including `state:run`) before it has
   * loaded any transcript. Refusing the first page because "a run owns this
   * conversation" left the chat blank under a live turn, with the question the
   * run was parked on floating over nothing.
   */
  it('accepts a first transcript page for a run-holding chat with no body yet', () => {
    const base = initialState()
    const id = base.sessions[0].id
    const live = {
      ...base,
      activeSessionId: id,
      runsBySession: { [id]: { startedAt: 1, phase: '生成中' } },
      sessions: base.sessions.map((session) =>
        session.id === id ? { ...session, messages: [], bodyLoaded: false } : session,
      ),
    }
    const next = reducer(live, {
      type: 'history-page',
      sessionId: id,
      messages: [{ id: 'm1', role: 'user', text: 'hi', tools: [], thinking: [] }],
      start: 0,
      hasMore: false,
      prepend: false,
    })
    const session = next.sessions.find((item) => item.id === id)
    expect(session?.messages).toHaveLength(1)
    expect(session?.bodyLoaded).toBe(true)
  })

  /**
   * The same late joiner hears a tool finish before it has heard any assistant
   * text. The card belongs to THIS turn: appending it to an older bubble would
   * file it under the previous question.
   */
  it('opens an assistant bubble for the first tool card of a user-ended transcript', () => {
    const base = initialState()
    const id = base.sessions[0].id
    const loaded = {
      ...base,
      activeSessionId: id,
      sessions: base.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              bodyLoaded: true,
              messages: [
                { id: 'old-a', role: 'assistant' as const, text: 'old', tools: [], thinking: [] },
                { id: 'u1', role: 'user' as const, text: 'this turn', tools: [], thinking: [] },
              ],
            }
          : session,
      ),
    }
    const next = reducer(loaded, {
      type: 'tool',
      sessionId: id,
      tool: {
        id: 't1',
        name: 'misc::ask_human',
        description: '',
        status: 'done',
        args: '',
        result: 'yes',
      },
    })
    const messages = next.sessions.find((session) => session.id === id)?.messages ?? []
    expect(messages).toHaveLength(3)
    expect(messages[1]?.tools).toHaveLength(0)
    expect(messages[2]?.role).toBe('assistant')
    expect(messages[2]?.tools[0]?.name).toBe('misc::ask_human')
  })

  it('opens the finished card when its run frame never landed', () => {
    const base = initialState()
    const id = base.sessions[0].id
    const loaded = {
      ...base,
      activeSessionId: id,
      sessions: base.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              bodyLoaded: true,
              messages: [
                { id: 'u1', role: 'user' as const, text: 'ask me', tools: [], thinking: [] },
              ],
            }
          : session,
      ),
    }
    const next = reducer(loaded, {
      type: 'tool-result',
      sessionId: id,
      id: 'tui-tool-misc::ask_human-9',
      name: 'misc::ask_human',
      result: 'yes',
      status: 'done',
    })
    const messages = next.sessions.find((session) => session.id === id)?.messages ?? []
    expect(messages).toHaveLength(2)
    expect(messages[1]?.tools[0]).toMatchObject({
      id: 'tui-tool-misc::ask_human-9',
      name: 'misc::ask_human',
      status: 'done',
      result: 'yes',
    })
  })

  it('still refuses a first page that would overwrite rendered messages', () => {
    const { id, state } = stateWithRun()
    const rendered = {
      ...state,
      sessions: state.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              messages: [
                { id: 'old', role: 'user' as const, text: 'live', tools: [], thinking: [] },
              ],
            }
          : session,
      ),
    }
    const next = reducer(rendered, {
      type: 'history-page',
      sessionId: id,
      messages: [{ id: 'm1', role: 'user', text: 'stored', tools: [], thinking: [] }],
      start: 0,
      hasMore: false,
      prepend: false,
    })
    expect(next.sessions.find((session) => session.id === id)?.messages[0]?.text).toBe('live')
  })

  it('settles orphaned running tools on host-restart even after runsBySession was cleared by disconnect', () => {
    const base = initialState()
    const id = base.sessions[0].id
    // Exact reproduction of the host::restart race: SSE disconnect cleared
    // `runsBySession` first, leaving the `host::restart` card `running`.
    const afterDisconnect = {
      ...base,
      activeSessionId: id,
      runsBySession: {},
      sessions: base.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              bodyLoaded: true,
              slot: {
                key: 't-restart',
                kind: 'tool' as const,
                title: 'host::restart',
                description: '重启宿主',
                running: true,
              },
              messages: [
                {
                  id: 'a1',
                  role: 'assistant' as const,
                  text: '',
                  thinking: [],
                  tools: [
                    {
                      id: 't-restart',
                      name: 'host::restart',
                      description: '重启宿主',
                      status: 'running' as const,
                      args: '',
                      result: '',
                    },
                  ],
                },
              ],
            }
          : session,
      ),
    }

    const restarted = reducer(afterDisconnect, { type: 'host-restart' })
    const session = restarted.sessions.find((item) => item.id === id)
    expect(session?.bodyLoaded).toBe(false)
    expect(session?.slot?.running).toBe(false)
    expect(session?.messages[0]?.tools[0]).toMatchObject({ status: 'error' })
    expect(session?.messages[0]?.tools[0]?.result).toContain('宿主已重启')
  })

  it('reloads sessions remembered from disconnect when host-restart passes sessionIds', () => {
    const base = initialState()
    const id = base.sessions[0].id
    const loaded = {
      ...base,
      activeSessionId: id,
      runsBySession: {},
      sessions: base.sessions.map((session) =>
        session.id === id ? { ...session, bodyLoaded: true } : session,
      ),
    }
    const next = reducer(loaded, { type: 'host-restart', sessionIds: [id] })
    expect(next.sessions.find((item) => item.id === id)?.bodyLoaded).toBe(false)
    expect(next.lastRun).toEqual({ sessionId: id, outcome: 'interrupted', elapsedMs: null })
  })

  it('settles orphaned running tool cards when settle-slot fires at run end', () => {
    const base = initialState()
    const id = base.sessions[0].id
    const state = {
      ...base,
      activeSessionId: id,
      sessions: base.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              bodyLoaded: true,
              slot: {
                key: 't1',
                kind: 'tool' as const,
                title: 'ui::suggest',
                description: '',
                running: true,
              },
              messages: [
                {
                  id: 'a1',
                  role: 'assistant' as const,
                  text: 'done',
                  thinking: [],
                  tools: [
                    {
                      id: 't0',
                      name: 'host::restart',
                      description: '',
                      status: 'running' as const,
                      args: '',
                      result: '',
                    },
                    {
                      id: 't1',
                      name: 'ui::suggest',
                      description: '',
                      status: 'done' as const,
                      args: '',
                      result: 'ok',
                    },
                  ],
                },
              ],
            }
          : session,
      ),
    }

    const next = reducer(state, { type: 'settle-slot', sessionId: id })
    const session = next.sessions.find((item) => item.id === id)
    expect(session?.slot?.running).toBe(false)
    expect(session?.messages[0]?.tools[0]).toMatchObject({ status: 'error' })
    expect(session?.messages[0]?.tools[1]).toMatchObject({ status: 'done', result: 'ok' })
  })
})
