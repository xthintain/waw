/**
 * `/resume` and `/run-state` tell a late-joining client what the host is doing.
 *
 * The desktop restarts far more often than the host does. On the way back it
 * asks for the transcript — which on disk still says `running` — and the host
 * must answer with its LIVE view of the turn, or the shell draws a dead turn as
 * Running with no way to answer a question parked inside it.
 */
import { mkdtemp } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// `handleRunRoutes` imports the meta database at module load; these cases never
// touch it.
vi.mock('../src/local/meta-db.js', () => ({}))

import { handleRunRoutes } from '../src/host/run-routes.js'
import { sendJson } from '../src/host/http-io.js'
import type { HostDeps } from '../src/host/host-deps.js'
import type { Feed } from '../src/feed/types.js'

const servers: Server[] = []

async function harness(feed: Partial<Feed>): Promise<string> {
  const deps = {
    session: { feed },
    configDir: await mkdtemp(join(tmpdir(), 'waw-host-run-')),
  } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleRunRoutes(req, res, url, deps)) return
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

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

const parked = {
  live: true,
  status: 'awaiting_hitl' as const,
  requestId: 'r1',
  hitl: { id: 'hitl-c1', callId: 'c1', prompt: '继续吗', options: [{ value: 'y', label: '是' }] },
}

describe('run state over HTTP', () => {
  it('opens a body and reports its parked question in one round trip', async () => {
    const base = await harness({
      session: async () => ({ blocks: [{ kind: 'user', text: 'hi' }], title: 't' }),
      runState: async () => parked,
    })
    const res = await fetch(`${base}/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 's1' }),
    })
    const body = (await res.json()) as { run?: unknown; blocks?: unknown[] }
    expect(body.blocks).toHaveLength(1)
    expect(body.run).toEqual(parked)
  })

  it('answers /run-state with the host view, or with nothing', async () => {
    const base = await harness({ runState: async () => parked })
    const live = await fetch(`${base}/run-state?sessionId=s1`)
    expect(await live.json()).toEqual({ ok: true, run: parked })

    const quiet = await harness({ runState: async () => null })
    const idle = await fetch(`${quiet}/run-state?sessionId=s1`)
    expect(await idle.json()).toEqual({ ok: true })
  })

  it('forwards the run target’s reasoning dialect with the effort', async () => {
    const run = vi.fn()
    const base = await harness({ run, isRunning: () => false })
    expect(
      await (
        await fetch(`${base}/run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            prompt: 'hi',
            sessionId: 's1',
            reasoningEffort: 'high',
            reasoningDialect: 'openai_chat_deepseek',
          }),
        })
      ).json(),
    ).toMatchObject({ ok: true })
    expect(run).toHaveBeenCalledWith(
      'hi',
      expect.objectContaining({
        reasoningEffort: 'high',
        reasoningDialect: 'openai_chat_deepseek',
      }),
    )
  })

  it('forwards a queued turn’s attachment ids, not just its text', async () => {
    // The bug this pins: `/queue` used to read `{text, sessionId}` only, so a
    // screenshot staged in the composer reached the kernel as bare text while
    // the transcript showed its thumbnail.
    const queue = vi.fn()
    const base = await harness({ queue })
    const ids = ['a'.repeat(64), 'b'.repeat(64)]
    expect(
      await (
        await fetch(`${base}/queue`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '看这张图', sessionId: 's1', attachmentIds: ids }),
        })
      ).json(),
    ).toEqual({ ok: true })
    expect(queue).toHaveBeenCalledWith('看这张图', 's1', ids)
  })

  it('drops non-string attachment ids instead of failing the interjection', async () => {
    const queue = vi.fn()
    const base = await harness({ queue })
    await fetch(`${base}/queue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hi', attachmentIds: ['ok', 7, null, ''] }),
    })
    expect(queue).toHaveBeenCalledWith('hi', undefined, ['ok'])
  })
})

/**
 * The read half of the runtime settings.
 *
 * These are facts about the KERNEL the client is talking to, not about the
 * client's own configuration — `/panel-settings` in particular exists so a panel
 * shows what the session will actually use rather than the defaults it was built
 * with.
 */
describe('runtime settings over HTTP', () => {
  it('reports the active provider models verbatim, including a failed probe', async () => {
    const base = await harness({
      providerModels: async () => ({ ok: true, models: ['a', 'b'] }),
    })
    expect(await (await fetch(`${base}/llm/models`)).json()).toEqual({
      ok: true,
      models: ['a', 'b'],
    })
    // "The endpoint did not answer" and "this provider offers nothing" are
    // different facts and must not collapse into one empty array.
    const failed = await harness({
      providerModels: async () => ({ ok: false, models: [], reason: 'connection refused' }),
    })
    expect(await (await fetch(`${failed}/llm/models`)).json()).toMatchObject({
      ok: false,
      reason: 'connection refused',
    })
    const bare = await harness({})
    expect((await fetch(`${bare}/llm/models`)).status).toBe(503)
  })

  it('reports the runtime panel settings', async () => {
    const settings = {
      shell: 'bash',
      leading: 'system',
      theme: 'dark',
      autoCompact: 'on',
      threshold: '0.85',
    }
    const base = await harness({ panelSettings: () => settings })
    expect(await (await fetch(`${base}/panel-settings`)).json()).toEqual({ ok: true, ...settings })
    const bare = await harness({})
    expect((await fetch(`${bare}/panel-settings`)).status).toBe(503)
  })

  it('reads the current goal, and treats a cleared one as nothing', async () => {
    const goal = { objective: 'ship it', status: 'active' }
    const read = vi.fn(async () => goal)
    const base = await harness({
      moduleApi: () => ({ read }),
      currentSessionId: () => 's-live',
    })
    const res = await fetch(`${base}/goal`)
    expect(await res.json()).toEqual({ ok: true, goal })
    // No sessionId in the query falls back to the live conversation.
    expect(read).toHaveBeenCalledWith('s-live')

    const cleared = await harness({
      moduleApi: () => ({ read: async () => ({ ...goal, status: 'cleared' }) }),
    })
    expect(await (await fetch(`${cleared}/goal?sessionId=s1`)).json()).toEqual({
      ok: true,
      goal: null,
    })
  })

  it('refuses a goal read it cannot answer: module off, or no conversation', async () => {
    const off = await harness({
      isModuleEnabled: () => false,
      moduleApi: () => ({ read: async () => null }),
    })
    expect((await fetch(`${off}/goal?sessionId=s1`)).status).toBe(503)

    const orphan = await harness({ moduleApi: () => ({ read: async () => null }) })
    expect((await fetch(`${orphan}/goal`)).status).toBe(400)
  })
})

describe('/edit-resend over HTTP', () => {
  it('validates prompt, userTurnFromEnd, and baseUrl/apiKey', async () => {
    const editAndResend = vi.fn(async () => 'started' as const)
    const base = await harness({ editAndResend })

    const emptyPrompt = await fetch(`${base}/edit-resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: '   ', userTurnFromEnd: 0 }),
    })
    expect(emptyPrompt.status).toBe(400)

    const badOffsetNeg = await fetch(`${base}/edit-resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'edited', userTurnFromEnd: -1 }),
    })
    expect(badOffsetNeg.status).toBe(400)

    const badOffsetFloat = await fetch(`${base}/edit-resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'edited', userTurnFromEnd: 1.5 }),
    })
    expect(badOffsetFloat.status).toBe(400)

    const badOffsetType = await fetch(`${base}/edit-resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'edited', userTurnFromEnd: '1' }),
    })
    expect(badOffsetType.status).toBe(400)

    const missingKey = await fetch(`${base}/edit-resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'edited', baseUrl: 'https://example.com/v1' }),
    })
    expect(missingKey.status).toBe(400)

    expect(editAndResend).not.toHaveBeenCalled()
  })

  it('returns 501 when feed does not implement editAndResend', async () => {
    const base = await harness({})
    const res = await fetch(`${base}/edit-resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'edited' }),
    })
    expect(res.status).toBe(501)
    expect(await res.json()).toEqual({ ok: false, message: 'edit-resend unavailable' })
  })

  it('returns 409 when target user turn does not exist', async () => {
    const editAndResend = vi.fn(async () => 'nothing' as const)
    const base = await harness({ editAndResend })
    const res = await fetch(`${base}/edit-resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 's1', prompt: 'edited', userTurnFromEnd: 9 }),
    })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ ok: false, message: 'target user turn not found' })
  })

  it('returns 200 and forwards normalized options with default userTurnFromEnd=0', async () => {
    const editAndResend = vi.fn(async () => 'started' as const)
    const base = await harness({ editAndResend, currentSessionId: () => 's-live' })
    const res = await fetch(`${base}/edit-resend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: 's1',
        prompt: '  new prompt  ',
        reasoningEffort: 'high',
        wireFormat: 'openai_chat',
        baseUrl: 'https://example.com/v1',
        apiKey: 'sk-test',
      }),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, id: 's1' })
    expect(editAndResend).toHaveBeenCalledWith('s1', {
      prompt: 'new prompt',
      userTurnFromEnd: 0,
      sessionId: 's1',
      baseUrl: 'https://example.com/v1',
      apiKey: 'sk-test',
      wireFormat: 'openai_chat',
      reasoningEffort: 'high',
    })
  })
})
