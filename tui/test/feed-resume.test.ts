/**
 * Resuming and regenerating are the two ways a turn can be re-run.
 *
 * They are NOT the same operation: `resume` continues a turn that stopped (the
 * history already contains the user's question and whatever the model had
 * produced), while `regenerate` throws the last answer away and answers the
 * last user turn again. Getting either one wrong duplicates the user message in
 * the model's history — the web agent has both, and the desktop drives both.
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
import { saveSession } from '../src/local/history.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { AppConfig } from '../src/config/index.js'

const dirs: string[] = []

async function setup(): Promise<{ feed: ReturnType<typeof kernelFeed>; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-feed-resume-'))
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
  // Session writes are chained but not awaited by `dispose`; a retrying rm
  // outlasts the last save instead of failing the test on an in-flight write.
  await Promise.all(
    dirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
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

function runIds(events: AgentEvent[], sessionId: string): string[] {
  return [
    ...new Set(
      events
        .filter((e) => e.type === 'state' && e.state === 'run' && e.sessionId === sessionId)
        .map((e) => e.requestId ?? ''),
    ),
  ]
}

async function savedSession(
  dir: string,
  id: string,
): Promise<{ users: number; blocks: number; userBlocks: number }> {
  for (let i = 0; i < 150; i += 1) {
    try {
      const raw = await readFile(join(dir, 'sessions', `${id}.jsonl`), 'utf8')
      let users = 0
      let blocks = 0
      let userBlocks = 0
      for (const line of raw.split('\n')) {
        if (!line) continue
        const parsed = JSON.parse(line) as {
          m?: { role?: string }
          b?: { kind?: string }
        }
        if (parsed.m?.role === 'user') users += 1
        if (parsed.b) {
          blocks += 1
          if (parsed.b.kind === 'user') userBlocks += 1
        }
      }
      if (blocks > 0) return { users, blocks, userBlocks }
    } catch {
      /* not written yet, or caught mid-rewrite */
    }
    await wait(20)
  }
  throw new Error(`session ${id} was never saved`)
}

describe('kernelFeed — resume', () => {
  it('says nothing when the last run finished', async () => {
    const { feed } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('done already', { sessionId: 'finished' })
    await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
    expect(await feed.resume?.('finished')).toBe('nothing')
    await feed.dispose?.()
  })

  it('continues an interrupted run', async () => {
    const { feed } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('interrupted', { sessionId: 'stopped' })
    // Stop it before the kernel takes its first step, which is deterministic:
    // the run body waits for the (empty) summary before calling the model. The
    // first run therefore emits no event of its own.
    feed.cancel('stopped')
    expect(await feed.resume?.('stopped')).toBe('started')
    await waitFor(() =>
      events.some((e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'stopped'),
    )
    await feed.dispose?.()
  })

  it('says nothing for an unknown conversation', async () => {
    const { feed } = await setup()
    expect(await feed.resume?.('never-seen')).toBe('nothing')
    await feed.dispose?.()
  })

  it('opens a conversation a dead process left mid-answer', async () => {
    const { feed, dir } = await setup()
    // What a SIGKILL leaves behind: the user turn, no assistant block, and the
    // text the run had streamed so far as a draft.
    await saveSession(dir, {
      meta: {
        id: 'crashed',
        title: 'crashed',
        createdAt: 1,
        updatedAt: 2,
        workspaceRoot: dir,
        run: { status: 'running' },
      },
      messages: [{ role: 'user', content: '写一段' }],
      blocks: [{ kind: 'user', text: '写一段' }],
      draft: '第一段。第二段写到一半',
    })
    const opened = await feed.session?.('crashed')
    const texts = (opened?.blocks ?? []).filter((b) => b.kind === 'text')
    expect(texts.map((b) => (b.kind === 'text' ? b.text : ''))).toEqual(['第一段。第二段写到一半'])
    // Say where the answer stops, or the transcript reads as a finished one.
    expect(
      (opened?.blocks ?? []).some((b) => b.kind === 'meta' && String(b.text).includes('部分回答')),
    ).toBe(true)
    // The next turn continues from what was written, not from the question.
    const snapshot = await feed.sessionSnapshot?.('crashed')
    expect(snapshot?.messages.at(-1)).toEqual({
      role: 'assistant',
      content: '第一段。第二段写到一半',
    })
    await feed.dispose?.()
  })
})

describe('kernelFeed — regenerate', () => {
  it('re-runs the last user turn without duplicating it', async () => {
    const { feed, dir } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('answer me', { sessionId: 'regen' })
    await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
    const firstIds = runIds(events, 'regen')
    expect(firstIds).toHaveLength(1)

    expect(await feed.regenerate?.('regen')).toBe('started')
    await waitFor(() => runIds(events, 'regen').length >= 2)
    await waitFor(() => {
      const done = events.filter(
        (e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'regen',
      )
      return done.length >= 2
    })

    const saved = await savedSession(dir, 'regen')
    // One user message and one user block: the prompt was not appended twice.
    expect(saved.users).toBe(1)
    expect(saved.userBlocks).toBe(1)
    expect(saved.blocks).toBeGreaterThan(1)
    await feed.dispose?.()
  })

  it('says nothing when there is no user turn', async () => {
    const { feed } = await setup()
    expect(await feed.regenerate?.('no-such-session')).toBe('nothing')
    await feed.dispose?.()
  })
})
