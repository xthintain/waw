import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  connectTuiHost,
  disconnectTuiHost,
  subscribeTuiHost,
  tuiAddPluginServer,
  tuiCreateSpecFeature,
  tuiDeleteWorkflowTemplate,
  tuiEditAndResend,
  tuiFetchAllParallel,
  tuiFetchPanelSettings,
  tuiFetchProviderModels,
  tuiGoalRead,
  tuiToggleSpecTask,
  tuiTreeInit,
  tuiUpdateWorkflowTemplate,
  tuiUpsertProject,
  tuiWriteSpec,
  tuiWriteSpecContract,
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

/**
 * The routes the kernel already had but the host never exposed.
 *
 * Each of these reaches a capability the model has had all along while the
 * desktop could not: the active provider's model list, the runtime's own panel
 * settings, declaring a server, a cross-parent snapshot of child sessions, and
 * editing spec/workflow documents. The assertions are the wire contract — URL,
 * method, body — because that is the only thing this layer adds.
 */
describe('tui-host api — parity routes', () => {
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

  it('reads the active provider models and keeps a failed probe distinct', async () => {
    let calls = capture({ ok: true, models: ['a', 'b'] })
    await expect(tuiFetchProviderModels()).resolves.toEqual({ ok: true, models: ['a', 'b'] })
    expect(calls[0]?.url).toBe('/tui-host/llm/models')

    calls = capture({ ok: false, models: [], reason: 'connection refused' })
    await expect(tuiFetchProviderModels()).resolves.toEqual({
      ok: false,
      models: [],
      reason: 'connection refused',
    })
  })

  it('reads the runtime panel settings', async () => {
    const calls = capture({
      ok: true,
      shell: 'bash',
      leading: 'system',
      theme: 'dark',
      autoCompact: 'on',
      threshold: '0.85',
    })
    await expect(tuiFetchPanelSettings()).resolves.toMatchObject({ ok: true, shell: 'bash' })
    expect(calls[0]?.url).toBe('/tui-host/panel-settings')
  })

  it('declares a server with the draft it was given', async () => {
    const calls = capture({ ok: true })
    await expect(
      tuiAddPluginServer({
        id: 'pdf',
        name: 'PDF',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'pdf-mcp'],
        autoLoad: true,
      }),
    ).resolves.toEqual({ ok: true })
    expect(calls[0]?.url).toBe('/tui-host/plugin-servers')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      id: 'pdf',
      transport: 'stdio',
      autoLoad: true,
    })
  })

  it('passes a refusal reason through so the panel can show it', async () => {
    capture({ ok: false, reason: 'id "pdf" is already declared' }, 400)
    await expect(
      tuiAddPluginServer({ id: 'pdf', name: 'PDF', transport: 'stdio', command: 'npx' }),
    ).resolves.toEqual({ ok: false, reason: 'id "pdf" is already declared' })
  })

  it('reads every parallel child across parents', async () => {
    const tasks = [{ id: 'c1', parentId: 'p1' }]
    const calls = capture({ ok: true, tasks })
    await expect(tuiFetchAllParallel()).resolves.toEqual(tasks)
    expect(calls[0]?.url).toBe('/tui-host/parallel/all')
  })

  it('reads one conversation goal by id', async () => {
    const calls = capture({ ok: true, goal: { objective: 'ship' } })
    await expect(tuiGoalRead('s 1')).resolves.toEqual({ ok: true, goal: { objective: 'ship' } })
    expect(calls[0]?.url).toBe('/tui-host/goal?sessionId=s%201')
  })

  it('updates and deletes a workflow template', async () => {
    let calls = capture({ ok: true, template: { id: 'tpl-1' } })
    await tuiUpdateWorkflowTemplate({ id: 'tpl-1', name: 'Renamed' })
    expect(calls[0]?.url).toBe('/tui-host/workflow/templates/update')
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ id: 'tpl-1', name: 'Renamed' })

    calls = capture({ ok: true, deleted: true, restoredBuiltin: false })
    await expect(tuiDeleteWorkflowTemplate('tpl-1')).resolves.toMatchObject({ ok: true })
    expect(calls[0]?.url).toBe('/tui-host/workflow/templates/delete')
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ id: 'tpl-1' })
  })

  it('writes spec documents through the four routes', async () => {
    let calls = capture({ ok: true })
    await tuiCreateSpecFeature({ sessionId: 's1', name: 'digest' })
    expect(calls[0]?.url).toBe('/tui-host/spec/create')
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({ sessionId: 's1' })

    calls = capture({ ok: true })
    await tuiWriteSpec({ sessionId: 's1', feature: '001-digest', content: 'x', mode: 'append' })
    expect(calls[0]?.url).toBe('/tui-host/spec/write')

    calls = capture({ ok: true })
    await tuiWriteSpecContract({ sessionId: 's1', file: 'http-api.md', content: 'x' })
    expect(calls[0]?.url).toBe('/tui-host/spec/contract')

    calls = capture({ ok: true, done: true, remaining: 1 })
    await expect(tuiToggleSpecTask({ sessionId: 's1', taskId: 'T001' })).resolves.toMatchObject({
      ok: true,
      done: true,
      remaining: 1,
    })
    expect(calls[0]?.url).toBe('/tui-host/spec/task')
  })

  it('posts edit-resend with userTurnFromEnd, optional attachments and target', async () => {
    const calls = capture({ ok: true, id: 'run-42' }, 200)
    await expect(
      tuiEditAndResend('s1', {
        prompt: 'new prompt',
        userTurnFromEnd: 2,
        attachmentIds: ['att-1'],
        target: { model: 'm1', baseUrl: 'http://example.test/v1' },
      }),
    ).resolves.toEqual({ ok: true, status: 200, id: 'run-42', message: undefined })
    expect(calls[0]?.url).toBe('/tui-host/edit-resend')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      sessionId: 's1',
      prompt: 'new prompt',
      userTurnFromEnd: 2,
      attachmentIds: ['att-1'],
      model: 'm1',
      baseUrl: 'http://example.test/v1',
    })
  })

  it('omits empty attachmentIds and preserves HTTP status on edit-resend errors', async () => {
    const calls = capture({ ok: false, message: 'route missing' }, 404)
    await expect(
      tuiEditAndResend('s1', { prompt: 'edited', userTurnFromEnd: 0, attachmentIds: [] }),
    ).resolves.toEqual({ ok: false, status: 404, id: undefined, message: 'route missing' })
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      sessionId: 's1',
      prompt: 'edited',
      userTurnFromEnd: 0,
    })

    globalThis.fetch = (async () =>
      new Response('not found', { status: 404, statusText: 'Not Found' })) as typeof fetch
    await expect(tuiEditAndResend('s1', { prompt: 'edited', userTurnFromEnd: 0 })).resolves.toEqual(
      { ok: false, status: 404, message: 'Not Found' },
    )
  })
})
