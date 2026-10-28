/**
 * `ui::present` on the desktop surface.
 *
 * The tool is HITL-shaped on the web agent: it parks the run, the client draws
 * a gallery, and the gallery's JSON becomes the tool result. The TUI keeps that
 * contract and only asks the host for a surface; these tests pin the mechanics
 * the host must honour — ids, the fenced preview map, and abort.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { kernelFeed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { PresentRequestWire } from '../src/plugin/present-contract.js'
import type { AppConfig } from '../src/config/index.js'

const dirs: string[] = []

async function setup(): Promise<{ feed: ReturnType<typeof kernelFeed>; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-feed-present-'))
  dirs.push(dir)
  const cfg: AppConfig = {
    stub: true,
    workspaceRoot: dir,
    configDir: dir,
    llm: {
      apiKey: undefined,
      baseUrl: undefined,
      model: 'gpt-4o-mini',
      wireFormat: 'openai_chat',
      temperature: 0.7,
      reasoningEffort: 'off',
      contextTokens: 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    toolBlacklist: [],
  }
  return { feed: kernelFeed(cfg, { mode: 'desktop' }), dir }
}

afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  )
})

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 10))
  }
}

function hitlEvent(events: AgentEvent[]): Extract<AgentEvent, { type: 'hitl' }> {
  const found = events.find((e) => e.type === 'hitl')
  if (!found || found.type !== 'hitl') throw new Error('no hitl event')
  return found
}

describe('feed present', () => {
  it('asks the gallery in desktop mode and answers through respond', async () => {
    const { feed, dir } = await setup()
    expect(feed.moduleApi('present')).toBeTruthy()
    const sessionId = feed.newSession?.() ?? ''
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))

    const request: PresentRequestWire = {
      prompt: '选一张',
      items: [
        { id: 'a', kind: 'image', title: '第一张', path: 'pic.png' },
        { kind: 'image', title: '越界的图', path: '../escape.png' },
      ],
    }
    const controller = new AbortController()
    const pending = feed.askPresent(request, controller.signal, sessionId)
    await waitFor(() => events.some((e) => e.type === 'hitl'))

    const hitl = hitlEvent(events)
    expect(hitl.sessionId).toBe(sessionId)
    expect(hitl.kind).toBe('present')
    expect(hitl.prompt).toBe('选一张')
    expect(hitl.present?.items.map((item) => item.id)).toEqual(['a', 'i2'])

    // Only a workspace path is previewable; an escaping one gets no asset.
    expect(feed.presentAsset(hitl.id, 'a')).toEqual({
      path: join(dir, 'pic.png'),
      mime: 'image/png',
    })
    expect(feed.presentAsset(hitl.id, 'i2')).toBeNull()

    feed.respond(hitl.id, JSON.stringify({ action: 'select', selected: ['a'] }), sessionId)
    await expect(pending).resolves.toMatchObject({
      action: 'select',
      selected: ['a'],
      titles: ['第一张'],
    })
    // The preview dies with the request, not with the session.
    expect(feed.presentAsset(hitl.id, 'a')).toBeNull()
    await feed.dispose?.()
  })

  it('rejects on abort and drops the previews', async () => {
    const { feed } = await setup()
    const sessionId = feed.newSession?.() ?? ''
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    const controller = new AbortController()
    const pending = feed.askPresent(
      { items: [{ id: 'a', kind: 'image', path: 'pic.png' }] },
      controller.signal,
      sessionId,
    )
    await waitFor(() => events.some((e) => e.type === 'hitl'))
    const hitl = hitlEvent(events)
    expect(feed.presentAsset(hitl.id, 'a')).not.toBeNull()
    controller.abort()
    await expect(pending).rejects.toThrow('present aborted')
    expect(feed.presentAsset(hitl.id, 'a')).toBeNull()
    await feed.dispose?.()
  })

  it('treats a plain sentence as the comment', async () => {
    const { feed } = await setup()
    const sessionId = feed.newSession?.() ?? ''
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    const pending = feed.askPresent(
      { items: [{ id: 'a', kind: 'text', text: 'hi' }] },
      new AbortController().signal,
      sessionId,
    )
    await waitFor(() => events.some((e) => e.type === 'hitl'))
    const hitl = hitlEvent(events)
    feed.respond(hitl.id, '第二张更好', sessionId)
    await expect(pending).resolves.toMatchObject({ comment: '第二张更好' })
    await feed.dispose?.()
  })
})
