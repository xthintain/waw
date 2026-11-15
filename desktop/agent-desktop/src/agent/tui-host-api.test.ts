import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  connectTuiHost,
  disconnectTuiHost,
  subscribeTuiHost,
  tuiTreeInit,
  tuiUpsertProject,
} from './tui-host-api'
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

describe('tui-host transport — host instance changes', () => {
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

describe('tui-host api — engineering tree init', () => {
  const realFetch = globalThis.fetch

  function capture(response: unknown, status = 200) {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response(JSON.stringify(response), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    return calls
  }

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('posts the location with a budget long enough for a Git import', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const calls = capture({ ok: true, root: '/w', origin: 'fresh_init', backupOnce: true })

    const result = await tuiTreeInit({ location: 'eng/demo' })

    expect(result).toMatchObject({ ok: true, root: '/w', origin: 'fresh_init' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('/tui-host/tree/init')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ location: 'eng/demo' })
    // 11 minutes: the host itself allows 10 for `tree.init`.
    expect(timeout).toHaveBeenLastCalledWith(660_000)
    timeout.mockRestore()
  })

  it('passes back the host’s refusal instead of throwing', async () => {
    capture({ ok: false, message: '不能用主目录做项目时间线' }, 400)

    await expect(tuiTreeInit({ location: '~' })).resolves.toEqual({
      ok: false,
      message: '不能用主目录做项目时间线',
    })
  })

  it('reports why saving a project failed so the dialog can stop', async () => {
    capture({ ok: false, message: 'projects table is locked' }, 500)

    await expect(
      tuiUpsertProject({
        id: 'p-1',
        name: 'demo',
        kind: 'tree',
        location: '~/projects/demo',
        pinned: false,
        archived: false,
        createdAt: 1,
      }),
    ).resolves.toEqual({ ok: false, message: 'projects table is locked' })
  })
})
