/**
 * Attachments on a run.
 *
 * Two things must hold: the model sees the file (a path it can open, or image
 * bytes inline), and the transcript still shows the user's own words as the
 * prompt with the files listed beside it. A vanished id is dropped, not fatal —
 * the turn is still worth answering.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { kernelFeed as createFeed } from '../src/feed/feed.js'
import { createEchoLlm } from '../src/agent/echo-llm.js'

/**
 * Turns in this suite run on the deterministic echo double: a keyless host now
 * FAILS its turn instead of producing a demo reply, and these cases need a turn
 * that really calls a tool without touching the network.
 */
const kernelFeed = (config?: Parameters<typeof createFeed>[0]) =>
  createFeed(config, { llm: createEchoLlm() })
import { saveAttachment } from '../src/local/attachments.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { AppConfig } from '../src/config/index.js'

const dirs: string[] = []

async function setup(): Promise<{ feed: ReturnType<typeof kernelFeed>; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-feed-attach-'))
  dirs.push(dir)
  const cfg: AppConfig = {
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
  return { feed: kernelFeed(cfg), dir }
}

afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  )
})

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await wait(10)
  }
}

async function savedSession(
  dir: string,
  id: string,
): Promise<{
  userMessage: string
  userBlock: { kind?: string; attachments?: Array<{ name: string }> }
}> {
  for (let i = 0; i < 150; i += 1) {
    try {
      const raw = await readFile(join(dir, 'sessions', `${id}.jsonl`), 'utf8')
      let userMessage = ''
      let userBlock: { kind?: string; attachments?: Array<{ name: string }> } = {}
      for (const line of raw.split('\n')) {
        if (!line) continue
        const parsed = JSON.parse(line) as {
          m?: { role?: string; content?: unknown }
          b?: { kind?: string; attachments?: Array<{ name: string }> }
        }
        if (parsed.m?.role === 'user' && typeof parsed.m.content === 'string') {
          userMessage = parsed.m.content
        }
        if (parsed.b?.kind === 'user') userBlock = parsed.b
      }
      if (userBlock.kind === 'user') return { userMessage, userBlock }
    } catch {
      /* not written yet, or caught mid-rewrite */
    }
    await wait(20)
  }
  throw new Error(`session ${id} was never saved`)
}

describe('kernelFeed — attachments', () => {
  it('gives the model a readable path and keeps the prompt as typed', async () => {
    const { feed, dir } = await setup()
    const { attachment } = await saveAttachment(dir, {
      filename: 'notes.md',
      contentType: 'text/markdown',
      data: Buffer.from('# note'),
    })
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('summarize this', { sessionId: 'att', attachmentIds: [attachment.id] })
    await waitFor(() =>
      events.some((e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'att'),
    )
    const saved = await savedSession(dir, 'att')
    expect(saved.userMessage).toContain('summarize this')
    expect(saved.userMessage).toContain('[用户附件]')
    expect(saved.userMessage).toContain(`local_path=${attachment.path}`)
    expect(saved.userBlock.attachments).toEqual([
      { name: 'notes.md', size: 6, contentType: 'text/markdown' },
    ])
    await feed.dispose?.()
  })

  it('drops an id that no longer resolves instead of failing the turn', async () => {
    const { feed, dir } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('no file here', { sessionId: 'gone', attachmentIds: ['f'.repeat(64)] })
    await waitFor(() =>
      events.some((e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'gone'),
    )
    const saved = await savedSession(dir, 'gone')
    expect(saved.userMessage).toBe('no file here')
    expect(saved.userBlock.attachments).toBeUndefined()
    await feed.dispose?.()
  })

  it('stops injecting attachments when the mechanism is switched off', async () => {
    const { feed, dir } = await setup()
    const { attachment } = await saveAttachment(dir, {
      filename: 'notes.md',
      contentType: 'text/markdown',
      data: Buffer.from('# note'),
    })
    expect(feed.setModuleEnabled?.('attachment', false)).toMatchObject({ ok: true })
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('text only', { sessionId: 'off', attachmentIds: [attachment.id] })
    await waitFor(() =>
      events.some((e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'off'),
    )
    const saved = await savedSession(dir, 'off')
    // OFF is a real consequence: nothing inlined, no path block.
    expect(saved.userMessage).toBe('text only')
    // …while the transcript still tells the user what they attached.
    expect(saved.userBlock.attachments).toEqual([
      { name: 'notes.md', size: 6, contentType: 'text/markdown' },
    ])
    await feed.dispose?.()
  })
})
