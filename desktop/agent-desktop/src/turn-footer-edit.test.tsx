// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatTurnEndedAt } from './lib/run-clock-format'
import { UserMessage } from './main/UserMessage'
import { createDesktopApi, type DesktopApiDeps } from './store/api'
import { reducer } from './store/reducer'
import { initialState } from './store/state'
import type { Action } from './store/actions'
import type { AppState, Step } from './types'

const hostMocks = vi.hoisted(() => ({
  tuiCancel: vi.fn(async () => true),
  tuiRun: vi.fn(async () => ({ ok: true })),
  tuiSetWorkspace: vi.fn(async () => ({ ok: true })),
  tuiEditAndResend: vi.fn<
    (
      sessionId: string,
      opts: { prompt: string; userTurnFromEnd: number; attachmentIds?: string[]; target?: unknown },
    ) => Promise<{ ok: boolean; id?: string; message?: string; status?: number }>
  >(async () => ({ ok: true })),
}))

const llmSyncMocks = vi.hoisted(() => ({
  reasoningForSession: vi.fn(() => 'off'),
  runTargetFor: vi.fn(() => ({ model: 'test-model' })),
  syncActiveModelToHost: vi.fn(async () => undefined),
  syncActiveReasoningToHost: vi.fn(async () => undefined),
}))

const playMocks = vi.hoisted(() => ({
  playSteps: vi.fn<(sid: string, steps: Step[]) => Promise<void>>(async () => undefined),
}))

vi.mock('./agent/tui-host-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent/tui-host-api')>()
  return {
    ...actual,
    tuiCancel: hostMocks.tuiCancel,
    tuiRun: hostMocks.tuiRun,
    tuiSetWorkspace: hostMocks.tuiSetWorkspace,
    tuiEditAndResend: hostMocks.tuiEditAndResend,
  }
})

vi.mock('./agent/tui-llm-sync', () => llmSyncMocks)

vi.mock('./llm/store', () => ({
  getLlmHub: vi.fn(() => ({ activeModelId: 'm1' })),
  activateModel: vi.fn(async () => undefined),
}))

vi.mock('./play', () => ({
  playSteps: playMocks.playSteps,
}))

beforeEach(() => {
  vi.clearAllMocks()
  hostMocks.tuiEditAndResend.mockResolvedValue({ ok: true })
  hostMocks.tuiSetWorkspace.mockResolvedValue({ ok: true })
  playMocks.playSteps.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
})

describe('formatTurnEndedAt', () => {
  it('shows YYYY-MM-DD when over 2 days ago and MM-DD HH:mm within 2 days', () => {
    const now = new Date(2026, 11, 29, 10, 30, 0).getTime()
    const recent = new Date(2026, 11, 28, 9, 5, 0).getTime()
    const exactTwoDays = now - 2 * 24 * 60 * 60 * 1000
    const overTwoDays = new Date(2026, 11, 25, 23, 59, 0).getTime()

    expect(formatTurnEndedAt(recent, now)).toBe('12-28 09:05')
    expect(formatTurnEndedAt(exactTwoDays, now)).toBe('12-27 10:30')
    expect(formatTurnEndedAt(overTwoDays, now)).toBe('2026-12-25')
  })
})

describe('edit-user-message reducer', () => {
  it('updates the target user message and truncates subsequent turns', () => {
    const base = initialState()
    const sessionId = base.activeSessionId
    let state = reducer(base, {
      type: 'replace-messages',
      sessionId,
      messages: [
        { id: 'u1', role: 'user', text: 'first question', tools: [], thinking: [] },
        { id: 'a1', role: 'assistant', text: 'first answer', tools: [], thinking: [] },
        { id: 'u2', role: 'user', text: 'second question', tools: [], thinking: [] },
      ],
    })
    state = reducer(state, {
      type: 'edit-user-message',
      sessionId,
      messageId: 'u1',
      text: 'edited question',
    })
    const messages = state.sessions.find((s) => s.id === sessionId)?.messages ?? []
    expect(messages).toHaveLength(1)
    expect(messages[0]?.text).toBe('edited question')
  })
})

describe('UserMessage inline edit', () => {
  it('allows editing and submitting when editable, and hides trigger when running', () => {
    const onEditSubmit = vi.fn()
    const running = render(
      <UserMessage text="hello" editable={false} onEditSubmit={onEditSubmit} />,
    )
    expect(running.container.querySelector('.user-edit-trigger')).toBeNull()
    running.unmount()

    const paused = render(<UserMessage text="hello" editable onEditSubmit={onEditSubmit} />)
    const trigger = paused.container.querySelector('.user-edit-trigger') as HTMLButtonElement
    expect(trigger).not.toBeNull()
    fireEvent.click(trigger)

    const textarea = paused.container.querySelector('.user-edit-input') as HTMLTextAreaElement
    expect(textarea.value).toBe('hello')
    fireEvent.change(textarea, { target: { value: 'hello world' } })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })

    expect(onEditSubmit).toHaveBeenCalledWith('hello world')
  })

  it('intercepts Escape from action buttons, stops propagation, and restores focus to trigger', () => {
    const onEditSubmit = vi.fn()
    const windowKeyDown = vi.fn()
    window.addEventListener('keydown', windowKeyDown)
    try {
      const view = render(<UserMessage text="hello" editable onEditSubmit={onEditSubmit} />)
      const trigger = view.container.querySelector('.user-edit-trigger') as HTMLButtonElement
      fireEvent.click(trigger)

      const cancelBtn = view.container.querySelector(
        '.user-edit-btn.secondary',
      ) as HTMLButtonElement
      cancelBtn.focus()
      const escaped = fireEvent.keyDown(cancelBtn, { key: 'Escape' })
      expect(escaped).toBe(false)
      expect(windowKeyDown).not.toHaveBeenCalled()
      expect(view.container.querySelector('.user-edit-box')).toBeNull()
      expect(document.activeElement).toBe(view.container.querySelector('.user-edit-trigger'))

      fireEvent.click(view.container.querySelector('.user-edit-trigger') as HTMLButtonElement)
      const submitBtn = view.container.querySelector('.user-edit-btn.primary') as HTMLButtonElement
      submitBtn.focus()
      fireEvent.keyDown(submitBtn, { key: 'Escape' })
      expect(windowKeyDown).not.toHaveBeenCalled()
      expect(view.container.querySelector('.user-edit-box')).toBeNull()
      expect(document.activeElement).toBe(view.container.querySelector('.user-edit-trigger'))
    } finally {
      window.removeEventListener('keydown', windowKeyDown)
    }
  })

  it('ignores Escape and Ctrl+Enter while IME composing', () => {
    const onEditSubmit = vi.fn()
    const view = render(<UserMessage text="你好" editable onEditSubmit={onEditSubmit} />)
    fireEvent.click(view.container.querySelector('.user-edit-trigger') as HTMLButtonElement)
    const textarea = view.container.querySelector('.user-edit-input') as HTMLTextAreaElement

    fireEvent.keyDown(textarea, { key: 'Escape', isComposing: true })
    expect(view.container.querySelector('.user-edit-box')).not.toBeNull()

    fireEvent.keyDown(textarea, { key: 'Escape', keyCode: 229 })
    expect(view.container.querySelector('.user-edit-box')).not.toBeNull()

    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(onEditSubmit).not.toHaveBeenCalled()
    expect(view.container.querySelector('.user-edit-box')).not.toBeNull()
  })

  it('shows warning note when droppedHistoryAttachments is true', () => {
    const view = render(
      <UserMessage text="hello" editable droppedHistoryAttachments onEditSubmit={vi.fn()} />,
    )
    fireEvent.click(view.container.querySelector('.user-edit-trigger') as HTMLButtonElement)
    expect(view.container.textContent).toContain('历史附件无法随编辑重发')
    view.unmount()

    const clean = render(<UserMessage text="hello" editable onEditSubmit={vi.fn()} />)
    fireEvent.click(clean.container.querySelector('.user-edit-trigger') as HTMLButtonElement)
    expect(clean.container.textContent).not.toContain('历史附件无法随编辑重发')
  })

  it('exits edit without throwing or stealing focus when editable turns false', () => {
    const view = render(<UserMessage text="hello" editable onEditSubmit={vi.fn()} />)
    fireEvent.click(view.container.querySelector('.user-edit-trigger') as HTMLButtonElement)
    expect(view.container.querySelector('.user-edit-box')).not.toBeNull()

    view.rerender(<UserMessage text="hello" editable={false} onEditSubmit={vi.fn()} />)
    expect(view.container.querySelector('.user-edit-box')).toBeNull()
    expect(view.container.querySelector('.user-edit-trigger')).toBeNull()
  })
})

function makeApiDeps(state: AppState, tuiLive: boolean) {
  const dispatched: Action[] = []
  const session = state.sessions.find((item) => item.id === state.activeSessionId)!
  const project = state.projects.find((item) => item.id === session.projectId)
  const deps: DesktopApiDeps = {
    state,
    dispatch: (action) => {
      dispatched.push(action)
    },
    session,
    project,
    commands: [],
    plugins: [],
    images: [],
    cancel: vi.fn(),
    olderBusySession: null,
    setOlderBusySession: vi.fn(),
    stateRef: { current: state },
    activeSessionRef: { current: session.id },
    bodyLoadAbortRef: { current: null },
    pendingBySessionRef: { current: new Map() },
    prefetchRef: { current: new Map() },
    tuiLiveRef: { current: tuiLive },
    abortRef: { current: null },
  }
  return { deps, dispatched, sessionId: session.id }
}

describe('api-runs editAndResend', () => {
  it('filters out user step in demo mode to avoid duplicate user bubble', async () => {
    const base = initialState()
    const state = reducer(base, {
      type: 'replace-messages',
      sessionId: base.activeSessionId,
      messages: [
        { id: 'u1', role: 'user', text: 'old', tools: [], thinking: [] },
        { id: 'a1', role: 'assistant', text: 'reply', tools: [], thinking: [] },
      ],
    })
    const { deps, dispatched, sessionId } = makeApiDeps(state, false)
    const api = createDesktopApi(deps)

    api.editAndResend('u1', 'edited text')

    expect(dispatched.some((a) => a.type === 'edit-user-message')).toBe(true)
    expect(dispatched.some((a) => a.type === 'user')).toBe(false)
    await waitFor(() => {
      expect(playMocks.playSteps).toHaveBeenCalledTimes(1)
    })
    const [, steps] = playMocks.playSteps.mock.calls[0]!
    expect(steps.some((step) => step.type === 'user')).toBe(false)
    expect(hostMocks.tuiEditAndResend).not.toHaveBeenCalled()
    expect(sessionId).toBe(base.activeSessionId)
  })

  it('computes userTurnFromEnd and calls tuiEditAndResend in live mode', async () => {
    const base = initialState()
    const state = reducer(base, {
      type: 'replace-messages',
      sessionId: base.activeSessionId,
      messages: [
        {
          id: 'u1',
          role: 'user',
          text: 'first',
          tools: [],
          thinking: [],
          attachments: [
            { id: 'att-1', name: 'a.png', size: 10, contentType: 'image/png' },
            { id: '', name: 'legacy.png', size: 12, contentType: 'image/png' },
          ],
        },
        { id: 'a1', role: 'assistant', text: 'first reply', tools: [], thinking: [] },
        { id: 'u2', role: 'user', text: 'second', tools: [], thinking: [] },
        { id: 'a2', role: 'assistant', text: 'second reply', tools: [], thinking: [] },
      ],
    })
    const { deps, sessionId } = makeApiDeps(state, true)
    const api = createDesktopApi(deps)

    api.editAndResend('u1', 'first edited')

    await waitFor(() => {
      expect(hostMocks.tuiEditAndResend).toHaveBeenCalledTimes(1)
    })
    expect(hostMocks.tuiCancel).not.toHaveBeenCalled()
    expect(hostMocks.tuiRun).not.toHaveBeenCalled()
    expect(hostMocks.tuiEditAndResend).toHaveBeenCalledWith(sessionId, {
      prompt: 'first edited',
      userTurnFromEnd: 1,
      attachmentIds: ['att-1'],
      target: { model: 'test-model' },
    })
  })

  it('rebases session id and settles running with notice when tuiEditAndResend fails', async () => {
    hostMocks.tuiEditAndResend.mockResolvedValue({
      ok: false,
      id: 'rebased-session',
      message: 'target user turn not found',
      status: 409,
    })
    const base = initialState()
    const state = reducer(base, {
      type: 'replace-messages',
      sessionId: base.activeSessionId,
      messages: [{ id: 'u1', role: 'user', text: 'only', tools: [], thinking: [] }],
    })
    const { deps, dispatched, sessionId } = makeApiDeps(state, true)
    const api = createDesktopApi(deps)

    api.editAndResend('u1', 'only edited')

    await waitFor(() => {
      expect(
        dispatched.some(
          (a) => a.type === 'running' && a.running === false && a.sessionId === 'rebased-session',
        ),
      ).toBe(true)
    })
    expect(dispatched).toContainEqual({
      type: 'rebase-session-id',
      fromId: sessionId,
      toId: 'rebased-session',
    })
    expect(deps.activeSessionRef.current).toBe('rebased-session')
    expect(
      dispatched.some(
        (a) => a.type === 'run-phase' && a.phase === null && a.sessionId === 'rebased-session',
      ),
    ).toBe(true)
    expect(
      dispatched.some(
        (a) =>
          a.type === 'notice-upsert' &&
          a.sessionId === 'rebased-session' &&
          a.notice.title?.includes('target user turn not found'),
      ),
    ).toBe(true)
  })
})
