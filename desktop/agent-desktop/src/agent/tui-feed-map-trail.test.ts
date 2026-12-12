/**
 * The status trail belongs to the run, not to the screen.
 *
 * The strip above the composer is the only record of what a turn did. It used
 * to be pushed by `RunStatus`'s effect, so a conversation running while another
 * one was on screen collected no steps — coming back to it showed an outcome
 * and a clock over an empty bar. The event mapping now appends the steps for
 * the conversation each event names, whether or not it is the active one.
 */
import { describe, expect, it } from 'vitest'
import { THINKING_STEP_LABEL } from '../lib/run-steps'
import type { Action } from '../store/actions'
import type { TuiFeedCtx } from './feed-types'
import { dispatchTuiAgentEvent, resetTuiFeedMapSeq } from './tui-feed-map'

function harness() {
  const actions: Action[] = []
  const ctx: TuiFeedCtx = {
    sessionId: 'on-screen',
    pendingTools: [],
    pendingBySession: new Map(),
  }
  return {
    actions,
    dispatch: (action: Action) => {
      actions.push(action)
    },
    ctx,
    steps: () =>
      actions
        .filter(
          (action): action is Extract<Action, { type: 'run-trail-push' }> =>
            action.type === 'run-trail-push',
        )
        .map((action) => `${action.sessionId}:${action.label}`),
  }
}

describe('run trail from the event stream', () => {
  it('records thinking and tool steps for a conversation that is not on screen', () => {
    resetTuiFeedMapSeq()
    const { dispatch, ctx, steps } = harness()

    dispatchTuiAgentEvent(
      { type: 'block', sessionId: 'elsewhere', block: { kind: 'open', label: 'thinking' } },
      dispatch,
      ctx,
    )
    dispatchTuiAgentEvent(
      {
        type: 'block',
        sessionId: 'elsewhere',
        block: { kind: 'tool', name: 'shell::exec', status: 'run', intent: '核对远端端口' },
      },
      dispatch,
      ctx,
    )

    expect(steps()).toEqual([`elsewhere:${THINKING_STEP_LABEL}`, 'elsewhere:核对远端端口'])
  })

  it('never puts body text phases in the trail', () => {
    resetTuiFeedMapSeq()
    const { dispatch, ctx, steps } = harness()

    dispatchTuiAgentEvent(
      { type: 'block', sessionId: 'a', block: { kind: 'text', text: '正文' } },
      dispatch,
      ctx,
    )
    dispatchTuiAgentEvent(
      { type: 'block', sessionId: 'a', block: { kind: 'open', label: 'assistant' } },
      dispatch,
      ctx,
    )

    expect(steps()).toEqual([])
  })

  it('closes the step with the finished block’s own duration', () => {
    resetTuiFeedMapSeq()
    const { actions, dispatch, ctx } = harness()

    dispatchTuiAgentEvent(
      {
        type: 'block',
        sessionId: 'a',
        block: {
          kind: 'tool',
          name: 'shell::exec',
          status: 'run',
          intent: '执行一分钟的命令',
          callId: 'call-1',
        },
      },
      dispatch,
      ctx,
    )
    dispatchTuiAgentEvent(
      {
        type: 'block',
        sessionId: 'a',
        block: {
          kind: 'tool',
          name: 'shell::exec',
          status: 'done',
          intent: '执行一分钟的命令',
          callId: 'call-1',
          durationMs: 60_007,
          output: 'ok',
        },
      },
      dispatch,
      ctx,
    )

    expect(actions.find((action) => action.type === 'run-trail-settle')).toMatchObject({
      sessionId: 'a',
      callId: 'call-1',
      durationMs: 60_007,
    })
  })

  it('marks a question as a step, so a parked run is visible from another chat', () => {
    resetTuiFeedMapSeq()
    const { dispatch, ctx, steps } = harness()

    dispatchTuiAgentEvent({ type: 'hitl', id: 'q1', prompt: '继续吗？' }, dispatch, ctx)

    expect(steps()).toEqual(['on-screen:等待确认'])
  })
})
