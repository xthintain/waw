import { describe, expect, it } from 'vitest'
import { localFeed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'

describe('localFeed stub kernel', () => {
  it('run emits the stream as AgentEvent blocks', () => {
    const events: AgentEvent[] = []
    const feed = localFeed({ immediate: true })
    feed.subscribe((e) => events.push(e))
    feed.run('deploy')
    expect(events).toEqual([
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

  it('subscribe returns an unsubscribe that detaches the callback', () => {
    const events: AgentEvent[] = []
    const feed = localFeed({ immediate: true })
    const unsub = feed.subscribe((e) => events.push(e))
    unsub()
    feed.run('deploy')
    expect(events).toEqual([])
  })

  it('cancel clears subscribers and any pending timers', () => {
    const events: AgentEvent[] = []
    const feed = localFeed({ immediate: true })
    feed.subscribe((e) => events.push(e))
    feed.cancel()
    feed.run('deploy')
    expect(events).toEqual([])
  })
})
