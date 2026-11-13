/**
 * A client's first screen must include every run the host is holding.
 *
 * The desktop keeps several conversations open and draws a run indicator per
 * conversation, but the event stream only reports changes. A client that
 * (re)subscribes — after a transient socket error, a webview reload, or an app
 * start that adopted a still-running host — therefore heard nothing about the
 * turns in flight and only repaired the conversation it had on screen. Every
 * other one read "paused" (no spinner, a regenerate button) while this process
 * was still working in it.
 */
import { mkdtemp } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The route modules import the meta database at module load; these cases never
// touch it.
vi.mock('../src/local/meta-db.js', () => ({}))

import { handleAssetRoutes } from '../src/host/asset-routes.js'
import { EventHub } from '../src/host/event-hub.js'
import { sendJson } from '../src/host/http-io.js'
import type { HostDeps } from '../src/host/host-deps.js'
import type { Feed } from '../src/feed/types.js'

const servers: Server[] = []

async function connect(feed: Partial<Feed>): Promise<string> {
  const hub = new EventHub()
  const deps = {
    // The real feed is a `Pick<Feed, …>`: the bootstrap asks the task module
    // for its registry. An off module answers null, which is what the route
    // expects.
    session: { feed: { moduleApi: () => null, ...feed } },
    hub,
    sseClients: new Set(),
    INSTANCE: 'test-instance',
    configDir: await mkdtemp(join(tmpdir(), 'waw-events-')),
    workspaceRoot: await mkdtemp(join(tmpdir(), 'waw-events-ws-')),
    broadcastPing: () => undefined,
    writeSse: (res, event, seq) => {
      res.write(`${seq === undefined ? '' : `id: ${seq}\n`}data: ${JSON.stringify(event)}\n\n`)
    },
    writeFrame: (res, frame) => {
      res.write(`id: ${frame.seq}\ndata: ${JSON.stringify(frame.event)}\n\n`)
    },
    loadRemoteBridge: async () => {
      throw new Error('not used')
    },
  } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleAssetRoutes(req, res, url, deps)) return
      sendJson(res, 404, { ok: false, message: 'not found' })
    })().catch((err: unknown) => {
      sendJson(res, 500, { message: err instanceof Error ? err.message : String(err) })
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return `http://127.0.0.1:${port}`
}

/** Read the connect snapshot: everything before `bootstrap: 'done'`. */
async function bootstrap(base: string): Promise<Array<Record<string, unknown>>> {
  const ac = new AbortController()
  const res = await fetch(`${base}/events`, { signal: ac.signal })
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const frames: Array<Record<string, unknown>> = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx = buffer.indexOf('\n\n')
    while (idx >= 0) {
      const chunk = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      idx = buffer.indexOf('\n\n')
      const line = chunk.split('\n').find((part) => part.startsWith('data: '))
      if (!line) continue
      const event = JSON.parse(line.slice(6)) as Record<string, unknown>
      frames.push(event)
      if (event.type === 'host' && event.bootstrap === 'done') {
        ac.abort()
        return frames
      }
    }
  }
  return frames
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

describe('/events bootstrap', () => {
  it('publishes every live run, with its parked question attached', async () => {
    const base = await connect({
      liveRuns: async () => [
        { sessionId: 'busy-a', run: { live: true, status: 'running', requestId: 'r1' } },
        {
          sessionId: 'busy-b',
          run: {
            live: true,
            status: 'awaiting_hitl',
            requestId: 'r2',
            hitl: {
              id: 'hitl-c1',
              callId: 'c1',
              prompt: '继续吗',
              options: [
                { value: 'y', label: '是' },
                { value: 'n', label: '否' },
              ],
            },
          },
        },
      ],
    })
    const frames = await bootstrap(base)
    const states = frames.filter((f) => f.type === 'state')
    expect(states).toEqual([
      { type: 'state', state: 'run', sessionId: 'busy-a', requestId: 'r1' },
      { type: 'state', state: 'run', sessionId: 'busy-b', requestId: 'r2' },
    ])
    const hitl = frames.filter((f) => f.type === 'hitl')
    expect(hitl).toHaveLength(1)
    // The question must come WITH its options, or the dialog offers nothing to
    // select (and the run stays parked forever).
    expect(hitl[0]).toMatchObject({
      sessionId: 'busy-b',
      id: 'hitl-c1',
      prompt: '继续吗',
      options: [
        { value: 'y', label: '是' },
        { value: 'n', label: '否' },
      ],
    })
    // The snapshot is bounded by `bootstrap: done` and everything is addressed.
    expect(frames.at(-1)).toMatchObject({ type: 'host', bootstrap: 'done' })
  })

  it('says nothing about runs when the host holds none', async () => {
    const base = await connect({ liveRuns: async () => [] })
    const frames = await bootstrap(base)
    expect(frames.some((f) => f.type === 'state')).toBe(false)
    expect(frames.some((f) => f.type === 'hitl')).toBe(false)
  })

  it('scopes usage frames to the conversation the host holds active', async () => {
    const base = await connect({
      currentSessionId: () => 'session-a',
      metrics: () => ({ model: 'fake', ctxUsed: 1234, ctxCap: 60000 }),
      contextStats: () => ({
        usedTokens: 1234,
        limitTokens: 60000,
        thresholdTokens: 51000,
        compressed: false,
        compressing: false,
        blocking: false,
        enabled: true,
      }),
    })
    const frames = await bootstrap(base)
    // The client files an unscoped frame under whatever it is showing. After a
    // host restart that is a different conversation, and its meter showed the
    // other (empty) one's fill until it ran a turn.
    expect(frames.find((f) => f.type === 'context_stats')).toMatchObject({
      sessionId: 'session-a',
      usedTokens: 1234,
      limitTokens: 60000,
    })
    expect(frames.find((f) => f.type === 'metrics')).toMatchObject({
      sessionId: 'session-a',
      metrics: { ctxUsed: 1234, ctxCap: 60000 },
    })
  })

  it('claims no usage fill when no conversation is open', async () => {
    const base = await connect({
      currentSessionId: () => null,
      metrics: () => ({ model: 'fake', ctxUsed: 0, ctxCap: 60000 }),
      contextStats: () => null,
    })
    const frames = await bootstrap(base)
    expect(frames.some((f) => f.type === 'context_stats')).toBe(false)
    const metrics = frames.find((f) => f.type === 'metrics')
    // Global config still travels; the per-conversation fill does not.
    expect(metrics).toMatchObject({ metrics: { ctxCap: 60000 } })
    expect(metrics).not.toHaveProperty('sessionId')
    expect((metrics as { metrics: Record<string, unknown> }).metrics).not.toHaveProperty('ctxUsed')
  })
})
