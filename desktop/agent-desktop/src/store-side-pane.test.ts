import { describe, expect, it } from 'vitest'
import { initialState, reducer } from './store'

describe('tasks panel', () => {
  it('opens the dock', () => {
    const state = reducer(initialState(), { type: 'side-pane', open: true })
    expect(state.sidePaneOpen).toBe(true)
  })

  it('closes without touching the dialog slot', () => {
    const opened = reducer(initialState(), { type: 'side-pane', open: true })
    const closed = reducer(opened, { type: 'side-pane', open: false })
    expect(closed.sidePaneOpen).toBe(false)
    expect(closed.dialog).toBeNull()
  })
})

describe('a progress block reveals its pane', () => {
  it('opens the dock for the conversation on screen', () => {
    const state = initialState()
    const opened = reducer(state, { type: 'report-open', sessionId: state.activeSessionId })
    expect(opened.sidePaneOpen).toBe(true)
  })

  it('parks another conversation instead of popping over the one on screen', () => {
    const state = initialState()
    const other = state.sessions[1].id
    const parked = reducer(state, { type: 'report-open', sessionId: other })
    expect(parked.sidePaneOpen).toBe(false)
    expect(parked.reportRevealPending).toContain(other)
    // Switching to it is when the pane has something to show.
    const opened = reducer(parked, { type: 'select-session', id: other })
    expect(opened.sidePaneOpen).toBe(true)
    expect(opened.reportRevealPending).not.toContain(other)
  })

  it('reveals a parked report after the session list hydrates', () => {
    // The host's connect snapshot arrives before the sidebar knows which
    // conversation it holds; hydrate is what names it.
    const state = initialState()
    const hosted = 'hosted-session'
    const parked = reducer(state, { type: 'report-open', sessionId: hosted })
    expect(parked.sidePaneOpen).toBe(false)
    const hydrated = reducer(parked, {
      type: 'hydrate',
      projects: state.projects,
      sessions: [{ ...state.sessions[0], id: hosted, title: '宿主持有' }],
      activeSessionId: hosted,
    })
    expect(hydrated.activeSessionId).toBe(hosted)
    expect(hydrated.sidePaneOpen).toBe(true)
  })

  it('drops a parked reveal when the dock was closed on that conversation', () => {
    const state = initialState()
    const other = state.sessions[1].id
    // The dock is already open for the conversation on screen, so switching
    // to the parked one keeps the pane and the reveal pending.
    const open = reducer(state, { type: 'side-pane', open: true })
    const parked = reducer(open, { type: 'report-open', sessionId: other })
    const switched = reducer(parked, { type: 'select-session', id: other })
    expect(switched.sidePaneOpen).toBe(true)
    expect(switched.reportRevealPending).toContain(other)
    const closed = reducer(switched, { type: 'side-pane', open: false })
    expect(closed.reportRevealPending).toEqual([])
    expect(closed.sidePaneDismissed).toContain(other)
  })

  it('does not reopen after the reader closed it by hand', () => {
    const state = initialState()
    const sid = state.activeSessionId
    const opened = reducer(state, { type: 'report-open', sessionId: sid })
    const closed = reducer(opened, { type: 'side-pane', open: false })
    expect(closed.sidePaneDismissed).toContain(sid)
    const later = reducer(closed, { type: 'report-open', sessionId: sid })
    expect(later.sidePaneOpen).toBe(false)
  })

  it('lets a hand-opened dock be revealed again after the next close', () => {
    const state = initialState()
    const sid = state.activeSessionId
    const closed = reducer(state, { type: 'side-pane', open: false })
    const reopened = reducer(closed, { type: 'side-pane', open: true })
    expect(reopened.sidePaneDismissed).not.toContain(sid)
    const closedAgain = reducer(reopened, { type: 'side-pane', open: false })
    expect(closedAgain.sidePaneDismissed).toContain(sid)
  })

  it('leaves focus mode alone (no dock there)', () => {
    const state = reducer(initialState(), { type: 'mode', mode: 'focus' })
    const opened = reducer(state, { type: 'report-open', sessionId: state.activeSessionId })
    expect(opened.sidePaneOpen).toBe(false)
  })
})
