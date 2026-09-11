import { describe, expect, it } from 'vitest'
import { localFeed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'

describe('localFeed stub kernel', () => {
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
    const events: AgentEvent[] = []
    const feed = localFeed({ immediate: true })
    feed.subscribe((e) => events.push(e))
    events.length = 0
    feed.cancel()
    feed.run('deploy')
    expect(events).toEqual([])
  })
})
