import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTuiHost, disconnectTuiHost, subscribeTuiHost } from './tui-bridge'
import type { TuiAgentEvent } from './tui-types'

/**
 * A stand-in for the browser EventSource: the bridge only needs `close`, the
 * three handlers and a readyState.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = []
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2
  readyState = FakeEventSource.OPEN
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((msg: { data: string; lastEventId?: string }) => void) | null = null

  constructor(public readonly url: string) {
    FakeEventSource.instances.push(this)
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED
  }

  ping(instance: string): void {
    this.send({ type: 'host', state: 'ready', instance })
  }

  /** One delivered frame; `seq` becomes the EventSource's lastEventId. */
  send(event: unknown, seq?: number): void {
    this.onmessage?.({
      data: JSON.stringify(event),
      ...(seq === undefined ? {} : { lastEventId: String(seq) }),
    })
  }
}

const realEventSource = globalThis.EventSource

beforeEach(() => {
  FakeEventSource.instances = []
  ;(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource
})

afterEach(() => {
  disconnectTuiHost()
  ;(globalThis as { EventSource?: unknown }).EventSource = realEventSource
})

describe('tui-bridge — host instance changes', () => {
  it('announces a new host once, so the store can retire dead runs', () => {
    const seen: TuiAgentEvent[] = []
    const off = subscribeTuiHost({ onEvent: (event) => seen.push(event) })
    connectTuiHost()

    const source = FakeEventSource.instances[0]
    expect(source?.url).toBe('/tui-host/events')

    // First answer only establishes the baseline.
    source?.ping('100-1')
    source?.ping('100-1')
    expect(seen.filter((event) => event.type === 'host_restarted')).toHaveLength(0)

    // A different pid means the process died under the stream.
    source?.ping('200-2')
    source?.ping('200-2')
    expect(seen.filter((event) => event.type === 'host_restarted')).toEqual([
      { type: 'host_restarted', previous: '100-1' },
    ])
    off()
  })

  it('does not replay the new host after an instance switch', () => {
    connectTuiHost()
    const source = FakeEventSource.instances[0]
    source?.ping('100-1')
    // A sequenced frame establishes the resume cursor for the old process.
    source?.send({ type: 'block', blocks: [] }, 42)

    source?.ping('200-2')

    // `after=-1` = "from now on": the transcript is reloaded from disk, so a
    // replay of the new buffer would write the same turn twice.
    expect(FakeEventSource.instances[1]?.url).toBe('/tui-host/events?after=-1')
  })
})
