/**
 * A client that joins late must agree with the host about what is running.
 *
 * The SSE stream reports changes; it cannot report a turn that was already in
 * flight (or parked on a question) when the client connected. `/resume` and
 * `/run-state` answer that, and this is the one place that turns the answer
 * into actions — so the reconnect path and the stream path cannot disagree.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { Action } from '../store'
import { clearPendingHitl, getPendingHitl } from './hitl-store'
import { applyHostRunState } from './tui-run-sync'

afterEach(() => clearPendingHitl())

function recorder(): { actions: Action[]; dispatch: (action: Action) => void } {
  const actions: Action[] = []
  return { actions, dispatch: (action) => actions.push(action) }
}

/** The mapper only needs the session and its in-flight tool list here. */
function ctx(sessionId: string) {
  return { sessionId, pendingTools: [] }
}

const parked = {
  live: true,
  status: 'awaiting_hitl' as const,
  hitl: {
    id: 'hitl-c1',
    callId: 'c1',
    prompt: '真的执行吗？',
    options: [{ value: 'yes', label: '是' }],
  },
}

describe('applyHostRunState', () => {
  it('keeps a live run visible and re-asks its question', () => {
    const { actions, dispatch } = recorder()
    applyHostRunState(parked, 's1', dispatch, ctx('s1'), { reask: true })

    expect(actions).toContainEqual({ type: 'running', running: true, sessionId: 's1' })
    expect(actions).toContainEqual({ type: 'run-phase', phase: '等待确认', sessionId: 's1' })
    expect(getPendingHitl()).toMatchObject({
      id: 'hitl-c1',
      prompt: '真的执行吗？',
      sessionId: 's1',
    })
  })

  it('settles a transcript whose run did not survive the host', () => {
    const { actions, dispatch } = recorder()
    applyHostRunState({ live: false, status: 'interrupted' }, 's1', dispatch, ctx('s1'), {
      reask: true,
    })

    expect(actions).toContainEqual({ type: 'running', running: false, sessionId: 's1' })
    expect(actions).toContainEqual({ type: 'run-phase', phase: null, sessionId: 's1' })
    expect(getPendingHitl()).toBeNull()
  })

  it('keeps a question answerable after its run died, because answering continues it', () => {
    const { dispatch } = recorder()
    applyHostRunState(
      { live: false, status: 'interrupted', hitl: parked.hitl },
      's1',
      dispatch,
      ctx('s1'),
      { reask: true },
    )
    expect(getPendingHitl()?.id).toBe('hitl-c1')
  })

  it('does not open a dialog the host could not route an answer for', () => {
    const { dispatch } = recorder()
    applyHostRunState(parked, 's1', dispatch, ctx('s1'), { reask: false })
    expect(getPendingHitl()).toBeNull()
  })

  it('clears Running and settles orphaned tools when the host holds nothing at all', () => {
    const { actions, dispatch } = recorder()
    const feedCtx = {
      sessionId: 's1',
      pendingTools: [{ id: 't1', name: 'host::restart', callId: 'c1' }],
    }
    applyHostRunState(null, 's1', dispatch, feedCtx, { reask: true })
    expect(actions).toContainEqual({ type: 'running', running: false, sessionId: 's1' })
    expect(actions).toContainEqual(
      expect.objectContaining({ type: 'settle-slot', sessionId: 's1' }),
    )
    expect(feedCtx.pendingTools).toEqual([])
  })
})
