// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatTurnEndedAt } from './lib/run-clock-format'
import { UserMessage } from './main/UserMessage'
import { reducer } from './store/reducer'
import { initialState } from './store/state'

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
})
