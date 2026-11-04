import { describe, expect, it } from 'vitest'
import { initialState, reducer } from './store'
import type { AppState, ChatMessage, MessageAttachment, Project, Session } from './types'

const PROJECT: Project = {
  id: 'p1',
  name: 'Workspace',
  kind: 'local',
  location: '/tmp',
  pinned: false,
  archived: false,
  createdAt: 0,
}

function makeSession(id: string, messages: ChatMessage[] = []): Session {
  return {
    id,
    projectId: PROJECT.id,
    title: id,
    when: '',
    createdAt: 0,
    updatedAt: 0,
    pinned: false,
    archived: false,
    messages,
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

function baseState(messages: ChatMessage[] = []): AppState {
  return {
    ...initialState(),
    projects: [PROJECT],
    sessions: [makeSession('s1', messages)],
    activeSessionId: 's1',
  }
}

const FILE: MessageAttachment = {
  id: 'sha-1',
  name: 'notes.md',
  size: 12,
  contentType: 'text/markdown',
}

function messagesOf(state: AppState, id = 's1'): ChatMessage[] {
  return state.sessions.find((item) => item.id === id)?.messages ?? []
}

describe('composer attachments', () => {
  it('keeps the files on the user turn and clears the staging area', () => {
    let state = baseState()
    state = reducer(state, { type: 'attach', sessionId: 's1', attachment: FILE })
    expect(state.attachmentsBySession.s1).toEqual([FILE])

    state = reducer(state, {
      type: 'user',
      sessionId: 's1',
      id: 'm1',
      text: '看看这个',
      attachments: [FILE],
    })
    state = reducer(state, { type: 'attachments-clear', sessionId: 's1' })

    expect(state.attachmentsBySession.s1).toBeUndefined()
    expect(messagesOf(state)[0]?.attachments).toEqual([FILE])
  })

  it('dedupes the same host id and removes by id', () => {
    let state = reducer(baseState(), { type: 'attach', sessionId: 's1', attachment: FILE })
    state = reducer(state, { type: 'attach', sessionId: 's1', attachment: FILE })
    expect(state.attachmentsBySession.s1).toHaveLength(1)

    state = reducer(state, { type: 'detach', sessionId: 's1', id: 'other' })
    expect(state.attachmentsBySession.s1).toHaveLength(1)

    state = reducer(state, { type: 'detach', sessionId: 's1', id: FILE.id })
    expect(state.attachmentsBySession.s1).toEqual([])
  })

  it('leaves the attachments key off a plain user turn', () => {
    const state = reducer(baseState(), {
      type: 'user',
      sessionId: 's1',
      id: 'm1',
      text: 'hi',
    })
    expect(messagesOf(state)[0]).not.toHaveProperty('attachments')
  })
})

describe('regenerate (retry-start)', () => {
  it('keeps the last user turn and drops the answer after it', () => {
    const messages: ChatMessage[] = [
      { id: 'u1', role: 'user', text: 'one', tools: [], thinking: [] },
      { id: 'a1', role: 'assistant', text: 'first', tools: [], thinking: [] },
      { id: 'u2', role: 'user', text: 'two', tools: [], thinking: [] },
      { id: 'a2', role: 'assistant', text: 'second', tools: [], thinking: [] },
    ]
    const state = reducer(baseState(messages), {
      type: 'retry-start',
      sessionId: 's1',
      id: 'a3',
    })
    const next = messagesOf(state)
    expect(next.map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a3'])
    expect(next[3]).toMatchObject({ role: 'assistant', text: '' })
  })

  it('is a no-op when the conversation has no user turn', () => {
    const state = baseState([
      { id: 'a1', role: 'assistant', text: 'hello', tools: [], thinking: [] },
    ])
    const next = reducer(state, { type: 'retry-start', sessionId: 's1', id: 'a2' })
    expect(messagesOf(next).map((m) => m.id)).toEqual(['a1'])
  })
})

describe('history pagination', () => {
  const page = (id: string, text: string): ChatMessage => ({
    id,
    role: 'user',
    text,
    tools: [],
    thinking: [],
  })

  it('prepends older blocks and moves the cursor', () => {
    let state = baseState([page('m3', 'three')])
    state = reducer(state, {
      type: 'history-page',
      sessionId: 's1',
      prepend: true,
      messages: [page('m1', 'one'), page('m2', 'two')],
      start: 0,
      hasMore: false,
    })
    expect(messagesOf(state).map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
    expect(state.historyBySession.s1).toEqual({ start: 0, hasMore: false })
  })

  it('does not let a late initial page overwrite a live transcript', () => {
    const state = baseState([page('m3', 'three')])
    const next = reducer(state, {
      type: 'history-page',
      sessionId: 's1',
      prepend: false,
      messages: [page('m1', 'one')],
      start: 0,
      hasMore: true,
    })
    expect(messagesOf(next).map((m) => m.id)).toEqual(['m3'])
    // The cursor still records what the host reported, so "载入更早" can work.
    expect(next.historyBySession.s1).toEqual({ start: 0, hasMore: true })
  })
})
