import { describe, expect, it } from 'vitest'
import { initialState, reducer } from './store'
import type { AppState, Project, Session, ToolCard } from './types'

const PROJECT: Project = {
  id: 'p1',
  name: 'Workspace',
  kind: 'local',
  location: '/tmp',
  pinned: false,
  archived: false,
  createdAt: 0,
}

function makeSession(id: string): Session {
  return {
    id,
    projectId: PROJECT.id,
    title: id,
    when: '',
    createdAt: 0,
    updatedAt: 0,
    pinned: false,
    archived: false,
    messages: [],
    bodyLoaded: true,
    modelId: null,
    avgTokPerSec: null,
    slot: null,
    streamText: '',
    streamFading: false,
    readySurfaces: [],
    activeSurface: null,
    surfacePinned: false,
    draft: '',
  }
}

function baseState(): AppState {
  return {
    ...initialState(),
    projects: [PROJECT],
    sessions: [makeSession('a')],
    activeSessionId: 'a',
    contextBySession: {},
    usageBySession: {},
  }
}

/** An assistant message must exist for the tool card to attach to. */
function withAssistant(state: AppState): AppState {
  return reducer(state, { type: 'assistant-text-append', sessionId: 'a', text: '' })
}

function tool(id: string, name = 'shell::exec', diff?: string): ToolCard {
  return {
    id,
    name,
    description: 'do a thing',
    status: 'running',
    args: '',
    result: '',
    ...(diff ? { diff } : {}),
  }
}

function session(state: AppState): Session {
  const found = state.sessions.find((item) => item.id === 'a')
  if (!found) throw new Error('missing session a')
  return found
}

const PATCH = ['--- a/x.ts', '+++ b/x.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n')

describe('focus-mode surfaces', () => {
  it('shows the first console entry', () => {
    let state = withAssistant(baseState())
    state = reducer(state, { type: 'tool', sessionId: 'a', tool: tool('t1') })
    expect(session(state).activeSurface).toBe('console')
    expect(session(state).readySurfaces).toEqual(['console'])
  })

  it('lets the first diff take over the console', () => {
    let state = withAssistant(baseState())
    state = reducer(state, { type: 'tool', sessionId: 'a', tool: tool('t1') })
    state = reducer(state, {
      type: 'tool',
      sessionId: 'a',
      tool: tool('t2', 'cmd::apply_patch', PATCH),
    })
    expect(session(state).activeSurface).toBe('diff')
    expect(session(state).readySurfaces).toEqual(['console', 'diff'])
  })

  it('does not let a later console entry steal the diff', () => {
    let state = withAssistant(baseState())
    state = reducer(state, {
      type: 'tool',
      sessionId: 'a',
      tool: tool('t1', 'cmd::apply_patch', PATCH),
    })
    state = reducer(state, { type: 'tool', sessionId: 'a', tool: tool('t2') })
    expect(session(state).activeSurface).toBe('diff')
  })

  it('never steals a tab the user picked by hand', () => {
    let state = withAssistant(baseState())
    state = reducer(state, { type: 'tool', sessionId: 'a', tool: tool('t1') })
    state = reducer(state, { type: 'active-surface', sessionId: 'a', surface: 'console' })
    expect(session(state).surfacePinned).toBe(true)

    state = reducer(state, {
      type: 'tool',
      sessionId: 'a',
      tool: tool('t2', 'cmd::apply_patch', PATCH),
    })
    expect(session(state).activeSurface).toBe('console')
    expect(session(state).readySurfaces).toEqual(['console', 'diff'])
  })

  it('upgrades a running console card when its patch arrives', () => {
    let state = withAssistant(baseState())
    state = reducer(state, { type: 'tool', sessionId: 'a', tool: tool('t1', 'cmd::apply_patch') })
    expect(session(state).activeSurface).toBe('console')

    state = reducer(state, {
      type: 'tool-result',
      sessionId: 'a',
      id: 't1',
      result: 'updated x.ts',
      diff: PATCH,
    })
    expect(session(state).messages[0]?.tools[0]?.diff).toBe(PATCH)
    expect(session(state).activeSurface).toBe('diff')
  })

  it('resets panes when the transcript is cleared', () => {
    let state = withAssistant(baseState())
    state = reducer(state, {
      type: 'tool',
      sessionId: 'a',
      tool: tool('t1', 'cmd::apply_patch', PATCH),
    })
    state = reducer(state, { type: 'active-surface', sessionId: 'a', surface: 'console' })
    state = reducer(state, { type: 'clear-transcript', sessionId: 'a' })

    expect(session(state).readySurfaces).toEqual([])
    expect(session(state).activeSurface).toBeNull()
    expect(session(state).surfacePinned).toBe(false)
  })

  it('lights the diff pane when a saved conversation opens', () => {
    const messages: Session['messages'] = [
      {
        id: 'm1',
        role: 'assistant',
        text: '',
        thinking: [],
        tools: [tool('t1', 'shell::exec'), tool('t2', 'cmd::apply_patch', PATCH)],
      },
    ]
    const state = reducer(baseState(), {
      type: 'history-page',
      sessionId: 'a',
      messages,
      start: 0,
      hasMore: false,
      prepend: false,
    })
    expect(session(state).readySurfaces).toEqual(['console', 'diff'])
    // diff outranks console, so opening the conversation lands on the patch.
    expect(session(state).activeSurface).toBe('diff')
  })

  it('does not move the stage when older pages are prepended', () => {
    let state = withAssistant(baseState())
    state = reducer(state, { type: 'tool', sessionId: 'a', tool: tool('t9') })
    expect(session(state).activeSurface).toBe('console')

    state = reducer(state, {
      type: 'history-page',
      sessionId: 'a',
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          text: '',
          thinking: [],
          tools: [tool('old', 'cmd::apply_patch', PATCH)],
        },
      ],
      start: 0,
      hasMore: true,
      prepend: true,
    })
    expect(session(state).readySurfaces).toEqual(['console', 'diff'])
    expect(session(state).activeSurface).toBe('console')
  })
})
