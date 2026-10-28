/**
 * The SSE hub's two promises, each of which is a bug the host actually had:
 *
 * - a reconnecting client either got the turn it missed or was told it missed
 *   one — it never silently restarted at "now";
 * - a turn's text reached the wire as a few merged frames, but the transcript
 *   order was unchanged (a tool card still lands after the text before it).
 */
import { describe, expect, it } from 'vitest'
import { EventHub, type HostFrame } from './event-hub.js'
import type { AgentEvent } from '../feed/events.js'

function text(sessionId: string, requestId: string, value: string): AgentEvent {
  return { type: 'block', block: { kind: 'text', text: value }, sessionId, requestId }
}

/** A hub whose coalesce timers fire only when the test says so. */
function manualHub(capacity = 8): { hub: EventHub; fire: () => void } {
  const timers: Array<() => void> = []
  const hub = new EventHub({
    capacity,
    coalesceMs: 50,
    schedule: (fn) => {
      timers.push(fn)
      return { unref() {} } as unknown as NodeJS.Timeout
    },
  })
  return {
    hub,
    fire: () => {
      const next = timers.shift()
      next?.()
    },
  }
}

describe('EventHub — replay', () => {
  it('numbers frames and replays only what a cursor missed', () => {
    const { hub } = manualHub()
    hub.publish({ type: 'state', state: 'run', sessionId: 's', requestId: 'r1' })
    hub.publish({ type: 'state', state: 'idle', sessionId: 's', requestId: 'r1' })
    expect(hub.latestSeq).toBe(2)

    expect(hub.replay(0).map((f) => f.seq)).toEqual([1, 2])
    expect(hub.replay(1).map((f) => f.seq)).toEqual([2])
    expect(hub.replay(2)).toEqual([])
  })

  it('replays first, then follows live, as one subscription', () => {
    const { hub } = manualHub()
    hub.publish({ type: 'session_updated', title: 'before', sessionId: 's' })
    const seen: HostFrame[] = []
    const off = hub.subscribe(0, (frame) => seen.push(frame))
    hub.publish({ type: 'session_updated', title: 'after', sessionId: 's' })
    off()
    hub.publish({ type: 'session_updated', title: 'ignored', sessionId: 's' })

    expect(seen.map((f) => f.seq)).toEqual([1, 2])
  })

  it('reports a gap when the cursor predates the buffer instead of pretending', () => {
    const { hub } = manualHub(2)
    for (let i = 0; i < 5; i += 1) {
      hub.publish({ type: 'session_updated', title: `t${i}`, sessionId: 's' })
    }
    expect(hub.latestSeq).toBe(5)
    expect(hub.oldestSeq).toBe(4)
    expect(hub.hasGap(1)).toBe(true)
    expect(hub.hasGap(3)).toBe(false)
    // A first connection (cursor 0) wants whatever is buffered, not a gap.
    expect(hub.hasGap(0)).toBe(false)
  })
})

describe('EventHub — coalescing', () => {
  it('merges consecutive deltas of one run into a single frame', () => {
    const { hub, fire } = manualHub()
    hub.publish(text('s', 'r1', 'Hel'))
    hub.publish(text('s', 'r1', 'lo'))
    expect(hub.latestSeq).toBe(0) // nothing on the wire yet

    fire()
    const frames = hub.replay(0)
    expect(frames).toHaveLength(1)
    expect(frames[0]?.event).toMatchObject({
      type: 'block',
      block: { kind: 'text', text: 'Hello' },
      sessionId: 's',
      requestId: 'r1',
    })
  })

  it('keeps two runs apart even while they stream at the same time', () => {
    const { hub, fire } = manualHub()
    hub.publish(text('a', 'ra', 'A1'))
    hub.publish(text('b', 'rb', 'B1'))
    hub.publish(text('a', 'ra', 'A2'))
    fire()
    fire()
    const frames = hub.replay(0)
    expect(frames.map((f) => f.event.type === 'block' && f.event.block.kind === 'text')).toEqual([
      true,
      true,
    ])
    const texts = frames.map((f) =>
      f.event.type === 'block' && f.event.block.kind === 'text' ? f.event.block.text : '',
    )
    expect(texts.sort()).toEqual(['A1A2', 'B1'])
  })

  it('flushes pending text before a later event, so the card follows the text', () => {
    const { hub } = manualHub()
    hub.publish(text('s', 'r1', 'written'))
    hub.publish({
      type: 'block',
      block: { kind: 'tool', name: 'shell::exec', status: 'run' },
      sessionId: 's',
      requestId: 'r1',
    })
    const frames = hub.replay(0)
    expect(frames).toHaveLength(2)
    expect(frames[0]?.event).toMatchObject({ block: { kind: 'text', text: 'written' } })
    expect(frames[1]?.event).toMatchObject({ block: { kind: 'tool', name: 'shell::exec' } })
  })

  it('does not merge a settled thinking segment into the next delta', () => {
    const { hub, fire } = manualHub()
    hub.publish({
      type: 'block',
      block: { kind: 'thinking', text: 'pondering', ms: 1200 },
      sessionId: 's',
      requestId: 'r1',
    })
    hub.publish(text('s', 'r1', 'answer'))
    const frames = hub.replay(0)
    // The settled block went straight out; only the text waited for the timer.
    expect(frames).toHaveLength(1)
    expect(frames[0]?.event).toMatchObject({ block: { kind: 'thinking', ms: 1200 } })
    fire()
    expect(hub.replay(0)).toHaveLength(2)
  })

  it('sends a global event after everything already pending', () => {
    const { hub } = manualHub()
    hub.publish(text('s', 'r1', 'tail'))
    hub.publish({ type: 'metrics', metrics: { reasoning: 'high' } })
    const kinds = hub.replay(0).map((f) => f.event.type)
    expect(kinds).toEqual(['block', 'metrics'])
  })
})
