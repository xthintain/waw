/**
 * One conversation's run must never leak into another's.
 *
 * The feed used to hold a single set of module-level variables — one history,
 * one controller, one transcript map slot per session id but one ACTIVE id —
 * so a second conversation either could not start or wrote into the first's
 * transcript. These tests pin the replacement: state per session, one run per
 * session, and settings scoped to the run that asked for them.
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
import type { AgentEvent } from '../src/feed/events.js'
import type { AppConfig } from '../src/config/index.js'

const dirs: string[] = []

async function setup(): Promise<{ feed: ReturnType<typeof kernelFeed>; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-feed-sessions-'))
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
  // A run that is still finishing keeps writing the transcript after the test
  // body returns; the retrying rm outlasts it instead of failing on ENOTEMPTY.
  await Promise.all(
    dirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  )
})

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await wait(10)
  }
}

/**
 * The user-visible text of a saved session file, as the model saw it.
 *
 * The JSONL is a header line (`{meta}`) followed by one line per message
 * (`{m}`) and per transcript block (`{b}`) — so messages are picked line by
 * line, not read off the last line.
 */
async function savedUserTexts(dir: string, id: string): Promise<string[]> {
  for (let i = 0; i < 150; i += 1) {
    try {
      const raw = await readFile(join(dir, 'sessions', `${id}.jsonl`), 'utf8')
      const texts: string[] = []
      for (const line of raw.split('\n')) {
        if (!line) continue
        const parsed = JSON.parse(line) as { m?: { role?: string; content?: unknown } }
        if (parsed.m?.role === 'user' && typeof parsed.m.content === 'string') {
          texts.push(parsed.m.content)
        }
      }
      if (texts.length > 0) return texts
    } catch {
      /* not written yet, or caught mid-rewrite */
    }
    await wait(20)
  }
  throw new Error(`session ${id} was never saved`)
}

describe('kernelFeed — per conversations', () => {
  it('runs two conversations at once, each with its own events and transcript', async () => {
    const { feed, dir } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))

    feed.run('alpha asks', { sessionId: 'sess-a' })
    feed.run('beta asks', { sessionId: 'sess-b' })

    // Both were accepted: a second run in the SAME session is refused, but these
    // are different conversations and each gets its own controller.
    await waitFor(
      () =>
        events.some((e) => e.type === 'state' && e.state === 'run' && e.sessionId === 'sess-a') &&
        events.some((e) => e.type === 'state' && e.state === 'run' && e.sessionId === 'sess-b'),
    )
    await waitFor(() => {
      const done = events.filter(
        (e) => e.type === 'state' && (e.state === 'done' || e.state === 'idle'),
      )
      return (
        done.some((e) => e.sessionId === 'sess-a') && done.some((e) => e.sessionId === 'sess-b')
      )
    })
    // Wait for the debounced writes, then read what each conversation recorded.
    const alpha = await savedUserTexts(dir, 'sess-a')
    const beta = await savedUserTexts(dir, 'sess-b')
    expect(alpha.at(-1)).toContain('alpha asks')
    expect(alpha.join('\n')).not.toContain('beta asks')
    expect(beta.at(-1)).toContain('beta asks')
    expect(beta.join('\n')).not.toContain('alpha asks')

    feed.cancel('sess-a')
    feed.cancel('sess-b')
    await feed.dispose!()
  })

  it('refuses a second run in the same conversation', async () => {
    const { feed } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('first', { sessionId: 'one' })
    feed.run('second', { sessionId: 'one' })
    // The refusal is synchronous (`state.controller` is set before the run's
    // first await), but the first `state: 'run'` event only arrives once the
    // async run loop starts — timing-dependent under a cold Windows suite, so
    // wait for it instead of sleeping a fixed 80ms.
    await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'run'))
    const requestIds = new Set(
      events.filter((e) => e.type === 'state' && e.state === 'run').map((e) => e.requestId),
    )
    expect(requestIds.size).toBe(1)
    await feed.dispose!()
  })

  it('reports the model a run chose, not the process default', async () => {
    const { feed } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('pick a model', { sessionId: 'scoped', modelId: 'some-other-model' })
    await waitFor(() =>
      events.some(
        (e) =>
          e.type === 'metrics' &&
          e.sessionId === 'scoped' &&
          e.metrics.model === 'some-other-model',
      ),
    )
    // The header default is untouched: another conversation still runs on config.
    expect(feed.metrics?.().model).toBe('gpt-4o-mini')
    feed.cancel('scoped')
    await feed.dispose!()
  })

  it('cancels one conversation without releasing the other', async () => {
    const { feed } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('slow', { sessionId: 'cancel-me' })
    feed.run('keep going', { sessionId: 'keep-me' })
    feed.cancel('cancel-me')
    await waitFor(() =>
      events.some((e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'keep-me'),
    )
    await feed.dispose!()
  })

  /**
   * How the desktop creates a chat: the sidebar's "+" posts /new-session while
   * another project's turn may be streaming. That is not "abandon what I was
   * doing" — a terminal's /new is, and it says so.
   */
  it('creating a chat does not stop another conversation’s run', async () => {
    const { feed } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    const running = feed.newSession!()
    // Same tick as the run: the controller is installed synchronously, so the
    // old `newSession` aborted it before the model was ever called.
    feed.run('write something', { sessionId: running })
    const created = feed.newSession!({ stopActive: false })
    expect(created).not.toBe(running)

    await waitFor(() => events.some((e) => e.type === 'run_ended' && e.sessionId === running))
    expect(events.some((e) => e.type === 'interrupted' && e.sessionId === running)).toBe(false)
    expect(events.find((e) => e.type === 'run_ended' && e.sessionId === running)).toMatchObject({
      outcome: 'done',
    })
    await feed.dispose!()
  })

  it('a terminal /new still stops the conversation it leaves', async () => {
    const { feed } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    const running = feed.newSession!()
    feed.run('write something', { sessionId: running })
    // Default keeps the Ink app's meaning: `/new` abandons the turn on screen.
    feed.newSession!()

    await waitFor(() => events.some((e) => e.type === 'run_ended' && e.sessionId === running))
    expect(events.find((e) => e.type === 'run_ended' && e.sessionId === running)).toMatchObject({
      outcome: 'interrupted',
    })
    await feed.dispose!()
  })

  it('opening a running conversation reads memory and leaves the run alone', async () => {
    const { feed } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    const id = feed.newSession!()
    const started = waitFor(() => events.some((e) => e.type === 'block' && e.sessionId === id))
    feed.run('open me', { sessionId: id })
    // `POST /resume` lands here. Reloading the stored transcript would either
    // tear the run down (the old code) or replace the live turn with a lagging
    // checkpoint.
    const loaded = await feed.session!(id)
    expect(loaded).not.toBeNull()
    expect(loaded?.blocks).toEqual(expect.any(Array))
    await started

    await waitFor(() => events.some((e) => e.type === 'run_ended' && e.sessionId === id))
    expect(events.some((e) => e.type === 'interrupted' && e.sessionId === id)).toBe(false)
    await feed.dispose!()
  })

  /**
   * A user's cancel stops the model stream exactly like a finished turn does,
   * so "the stream ended" must not be recorded as `done`: the stored header is
   * what a restarted host reads to decide whether a turn can be continued.
   */
  /**
   * A question belongs to the conversation that asked it, not to the one the
   * UI happens to be showing. The desktop's HITL dialog sends `{id, answer}`
   * with no sessionId, so "who owns this id" has to be the routing rule.
   */
  it('answers the conversation that asked, not the one in front', async () => {
    const { feed } = await setup()
    const owner = feed.newSession!()
    const front = feed.newSession!()
    expect(front).not.toBe(owner)
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))

    const ac = new AbortController()
    const pending = feed.askPresent(
      { prompt: '选一个', items: [{ id: 'a', kind: 'image', path: 'pic.png' }] },
      ac.signal,
      owner,
    )
    await waitFor(() => events.some((e) => e.type === 'hitl'))
    const hitl = events.find((e) => e.type === 'hitl')
    if (!hitl || hitl.type !== 'hitl') throw new Error('no hitl event')

    // No sessionId: the answer must reach `owner`, not `front`.
    feed.respond(hitl.id, JSON.stringify({ action: 'select', selected: ['a'] }))
    await expect(pending).resolves.toMatchObject({ action: 'select', selected: ['a'] })
    await feed.dispose!()
  })

  /**
   * Cancelling a turn that is parked on a question must keep the question. The
   * checkpoint status becomes `interrupted`, but `hitl` is what makes it
   * answerable: `resume` re-asks and `respond` accepts.
   */
  it('keeps a cancelled question answerable and re-asks it on resume', async () => {
    const { feed } = await setup()
    const id = feed.newSession!()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))

    const ac = new AbortController()
    feed.run('park on a question', { sessionId: id })
    const pending = feed.askPresent({ prompt: '继续吗', items: [] }, ac.signal, id)
    // Cancelling rejects the live waiter on purpose; the checkpoint keeps the ask.
    void pending.catch(() => undefined)
    feed.cancel(id)
    await waitFor(() => events.some((e) => e.type === 'run_ended' && e.sessionId === id))

    expect(await feed.resume!(id)).toBe('awaiting_hitl')
    const reasked = [...events].reverse().find((e) => e.type === 'hitl')
    if (!reasked || reasked.type !== 'hitl') throw new Error('question was not re-asked')
    expect(reasked.prompt).toBe('继续吗')

    feed.respond(reasked.id, JSON.stringify({ action: 'select', selected: [] }))
    await waitFor(() => events.some((e) => e.type === 'hitl_resolved' && e.id === reasked.id))
    feed.cancel(id)
    await feed.dispose!()
  })

  /**
   * A client that (re)joins has missed every event so far. `runState` is the
   * answer to "what is the host doing?" — the `activeRun` half of the web
   * agent's `sync`. A header left by a dead process must read as NOT live, or
   * the desktop draws a finished turn as Running forever.
   */
  it('reports a live run to a client that just joined', async () => {
    const { feed } = await setup()
    const id = feed.newSession!()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    expect(await feed.runState!(id)).toBeNull()

    feed.run('hello', { sessionId: id })
    // `state.controller` is set synchronously, before the run awaits anything.
    expect(await feed.runState!(id)).toMatchObject({ live: true, status: 'running' })

    await waitFor(() => events.some((e) => e.type === 'run_ended' && e.sessionId === id))
    expect(await feed.runState!(id)).toBeNull()
    await feed.dispose!()
  })

  it('reads a stored running header as not live, without adopting the conversation', async () => {
    const { feed, dir } = await setup()
    const { saveSession } = await import('../src/local/history.js')
    await saveSession(dir, {
      meta: {
        id: 'cold-run',
        title: 'cold',
        createdAt: 1,
        updatedAt: 2,
        workspaceRoot: dir,
        run: { status: 'running' },
      },
      messages: [],
      blocks: [],
    })

    expect(await feed.runState!('cold-run')).toEqual({ live: false, status: 'running' })
    // Asking must not flip the host's active session under another turn.
    expect(feed.currentSessionId!()).toBeNull()
    await feed.dispose!()
  })

  /**
   * `session(id)` yields on `loadSession`. A run started during that await owns
   * the conversation; adopting the file afterwards would abort it.
   */
  it('does not adopt the file over a run that started during the read', async () => {
    const { feed, dir } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    const id = feed.newSession!()
    const first = waitFor(() => events.some((e) => e.type === 'run_ended' && e.sessionId === id))
    feed.run('first', { sessionId: id })
    await first
    await waitFor(async () => {
      try {
        await readFile(join(dir, 'sessions', `${id}.jsonl`))
        return true
      } catch {
        return false
      }
    })

    const loading = feed.session!(id)
    feed.run('second', { sessionId: id })
    const loaded = await loading
    expect(loaded).not.toBeNull()
    await waitFor(
      () => events.filter((e) => e.type === 'run_ended' && e.sessionId === id).length >= 2,
    )
    expect(events.some((e) => e.type === 'interrupted' && e.sessionId === id)).toBe(false)
    await feed.dispose!()
  })

  it('stores a cancelled turn as interrupted, so a restart can resume it', async () => {
    const { feed, dir } = await setup()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    const id = feed.newSession!()
    const started = waitFor(() => events.some((e) => e.type === 'block' && e.sessionId === id))
    feed.run('stop me halfway', { sessionId: id })
    await started
    feed.cancel(id)
    await waitFor(() => events.some((e) => e.type === 'run_ended' && e.sessionId === id))

    let status = ''
    for (let i = 0; i < 40; i += 1) {
      try {
        const first = (await readFile(join(dir, 'sessions', `${id}.jsonl`), 'utf8')).split('\n')[0]
        status =
          (JSON.parse(first ?? '{}') as { meta?: { run?: { status?: string } } }).meta?.run
            ?.status ?? ''
      } catch {
        /* the save chain is still writing */
      }
      if (status === 'interrupted') break
      await wait(50)
    }
    expect(status).toBe('interrupted')
    // And the in-memory checkpoint still knows the turn can be continued.
    expect(await feed.resume!(id)).toBe('started')
    feed.cancel(id)
    await feed.dispose!()
  })
})
