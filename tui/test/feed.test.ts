import { describe, expect, it, vi, afterEach } from 'vitest'
import { localFeed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'

describe('localFeed stub kernel', () => {
  afterEach(() => vi.useRealTimers())
  it('run emits the stream as AgentEvent blocks', () => {
    const events: AgentEvent[] = []
    const feed = localFeed({ immediate: true })
    feed.subscribe((e) => events.push(e))
    feed.run('deploy')
    expect(events.filter((e) => e.type === 'block')).toEqual([
      { type: 'block', block: { kind: 'open', label: 'agent' } },
      {
        type: 'block',
        block: {
          kind: 'text',
          text: '(agent — wired to service, backend pending) · "deploy"',
        },
      },
      { type: 'block', block: { kind: 'meta', text: '⋯ agent stream · service TBD' } },
      { type: 'block', block: { kind: 'close' } },
    ])
  })

  it('run emits the run→done state transitions in order', () => {
    const events: AgentEvent[] = []
    const feed = localFeed({ immediate: true })
    feed.subscribe((e) => events.push(e))
    feed.run('')
    expect(events.filter((e) => e.type === 'state')).toEqual([
      { type: 'state', state: 'run' },
      { type: 'state', state: 'done' },
    ])
  })

  it('subscribe emits a pluginMount for each defect mount plus a baseline metrics', () => {
    const events: AgentEvent[] = []
    const feed = localFeed({ immediate: true })
    feed.subscribe((e) => events.push(e))
    expect(events.filter((e) => e.type === 'pluginMount')).toHaveLength(3)
    expect(events).toContainEqual({ type: 'metrics', metrics: { ctxUsed: 6000 } })
  })

  it('subscribe returns an unsubscribe that detaches the callback', () => {
    const events: AgentEvent[] = []
    const feed = localFeed({ immediate: true })
    const unsub = feed.subscribe((e) => events.push(e))
    events.length = 0 // boot events already captured; focus on the run
    unsub()
    feed.run('deploy')
    expect(events).toEqual([])
  })

  it('cancel clears subscribers and any pending timers', () => {
    vi.useFakeTimers()
    const events: AgentEvent[] = []
    const feed = localFeed() // non-immediate: run() schedules the block seq on timers
    feed.subscribe((e) => events.push(e))
    events.length = 0 // drop the boot plugin-mount + metrics events
    feed.run('deploy') // schedules timers for the block sequence
    feed.cancel() // clearTimeout every pending timer and clear the subscriber set
    vi.advanceTimersByTime(10_000)
    // No timer-scheduled event leaked through after cancel.
    expect(events).toEqual([])
    // Subscriber is detached: a fresh run emits nothing back to it.
    feed.run('deploy')
    vi.advanceTimersByTime(10_000)
    expect(events).toEqual([])
  })
})
