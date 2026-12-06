/**
 * The live reducer has to keep the same timeline the history mapper rebuilds:
 * text commits and tool cards land in arrival order, and later updates touch
 * the card without moving it.
 */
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

/** An empty live assistant message: `ensureAssistant` gives it `segments: []`. */
function withAssistant(state: AppState): AppState {
  return reducer(state, { type: 'assistant-text-append', sessionId: 'a', text: '' })
}

function tool(id: string, name = 'shell::exec'): ToolCard {
  return { id, name, description: 'do a thing', status: 'running', args: '', result: '' }
}

function commit(state: AppState, text: string): AppState {
  return reducer(state, {
    type: 'assistant-stream-commit',
    sessionId: 'a',
    text,
    thinking: [],
    chars: text.length,
    tokens: 1,
    activeMs: 0,
  })
}

function session(state: AppState): Session {
  const found = state.sessions.find((item) => item.id === 'a')
  if (!found) throw new Error('missing session a')
  return found
}

function assistant(state: AppState): Session['messages'][number] {
  const message = session(state).messages.at(-1)
  if (!message || message.role !== 'assistant') throw new Error('missing assistant message')
  return message
}

describe('assistant timeline — live reducer', () => {
  it('starts a live assistant message with an empty timeline', () => {
    expect(assistant(withAssistant(baseState())).segments).toEqual([])
  })

  it('keeps commit → tool → commit in order', () => {
    let state = commit(withAssistant(baseState()), 'A')
    state = reducer(state, { type: 'tool', sessionId: 'a', tool: tool('t1') })
    state = commit(state, 'B')
    const message = assistant(state)
    expect(message.segments).toEqual([
      { kind: 'text', text: 'A' },
      { kind: 'tool', id: 't1' },
      { kind: 'text', text: 'B' },
    ])
    expect(message.text).toBe('AB')
  })

  it('adds both the card and its segment for a late tool result', () => {
    let state = withAssistant(baseState())
    state = reducer(state, {
      type: 'tool-result',
      sessionId: 'a',
      id: 't9',
      name: 'shell::exec',
      result: 'ok',
      status: 'done',
      description: '补卡',
    })
    const message = assistant(state)
    expect(message.tools.map((item) => item.id)).toEqual(['t9'])
    expect(message.segments).toEqual([{ kind: 'tool', id: 't9' }])
  })

  it('does not duplicate the segment when a result completes a known card', () => {
    let state = reducer(withAssistant(baseState()), {
      type: 'tool',
      sessionId: 'a',
      tool: tool('t1'),
    })
    state = reducer(state, {
      type: 'tool-result',
      sessionId: 'a',
      id: 't1',
      name: 'shell::exec',
      result: 'ok',
      status: 'done',
    })
    state = reducer(state, { type: 'tool-done', sessionId: 'a', id: 't1' })
    expect(assistant(state).segments).toEqual([{ kind: 'tool', id: 't1' }])
  })

  it('keeps one changes marker across repeated tallies', () => {
    let state = commit(withAssistant(baseState()), 'A')
    state = reducer(state, {
      type: 'file-edits',
      sessionId: 'a',
      files: [{ path: 'a.ts', added: 1, removed: 0 }],
    })
    state = reducer(state, {
      type: 'file-edits',
      sessionId: 'a',
      files: [{ path: 'b.ts', added: 1, removed: 0 }],
    })
    const segments = assistant(state).segments ?? []
    expect(segments.filter((segment) => segment.kind === 'changes')).toHaveLength(1)
    expect(segments.at(-1)?.kind).toBe('changes')
  })

  it('resets the timeline on retry', () => {
    let state = reducer(baseState(), { type: 'user', sessionId: 'a', id: 'u1', text: 'hi' })
    state = reducer(state, { type: 'assistant-text-append', sessionId: 'a', text: 'answer' })
    state = reducer(state, { type: 'retry-start', sessionId: 'a', id: 'a2' })
    expect(assistant(state).segments).toEqual([])
  })

  it('records structured compaction cards in timeline order without polluting prose text', () => {
    let state = commit(withAssistant(baseState()), 'A')
    state = reducer(state, {
      type: 'assistant-compact-note',
      sessionId: 'a',
      text: '已压缩上下文 · 折叠 120 条较早消息 · 上下文 400k → 56k tokens',
      compaction: {
        beforeTokens: 400_000,
        afterTokens: 56_000,
        historyBeforeTokens: 374_000,
        historyAfterTokens: 30_000,
        historyReductionPct: 92,
        droppedCount: 120,
        keptCount: 4,
        mode: 'model-summary',
        archiveId: 'cmp-a1',
      },
    })
    state = commit(state, 'B')
    const message = assistant(state)
    expect(message.text).toBe('AB')
    expect(message.text).not.toContain('（提示）')
    expect(message.compactions).toHaveLength(1)
    expect(message.compactions?.[0]?.archiveId).toBe('cmp-a1')
    expect(message.compactions?.[0]?.historyReductionPct).toBe(92)
    expect(message.segments?.map((segment) => segment.kind)).toEqual(['text', 'compaction', 'text'])
    expect(message.text).toBe(
      (message.segments ?? [])
        .filter((segment) => segment.kind === 'text')
        .map((segment) => (segment.kind === 'text' ? segment.text : ''))
        .join(''),
    )
  })

  it('turns the demo cumulative setter into an ordered timeline', () => {
    let state = reducer(baseState(), { type: 'assistant', sessionId: 'a', id: 'a1' })
    state = reducer(state, { type: 'assistant-text', sessionId: 'a', text: '先确认' })
    state = reducer(state, {
      type: 'assistant-text',
      sessionId: 'a',
      text: '先确认\n\n我按你的说法改一处',
    })
    const message = assistant(state)
    expect(message.segments).toEqual([{ kind: 'text', text: '先确认\n\n我按你的说法改一处' }])
    expect(message.text).toBe('先确认\n\n我按你的说法改一处')
  })
})
