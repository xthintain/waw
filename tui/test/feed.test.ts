import { describe, expect, it, afterAll, afterEach, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { writeFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import type { AgentEvent } from '../src/feed/events.js'

const captured = vi.hoisted(() => ({
  onEvent: undefined as ((event: AgentEvent, sessionId?: string) => void) | undefined,
  bundledEmit: undefined as ((event: AgentEvent, sessionId?: string) => void) | undefined,
}))
vi.mock('../src/agent/composition.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent/composition.js')>()
  return {
    ...actual,
    createComposition: (...args: Parameters<typeof actual.createComposition>) => {
      captured.onEvent = args[1]?.runtime?.onEvent
      const kernel = actual.createComposition(...args)
      const origSetEmit = kernel.bundled.setEmit.bind(kernel.bundled)
      kernel.bundled.setEmit = (fn) => {
        captured.bundledEmit = fn ?? undefined
        origSetEmit(fn)
      }
      return kernel
    },
  }
})

import { kernelFeed as createFeed } from '../src/feed/feed.js'
import { createEchoLlm } from '../src/agent/echo-llm.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const nativeTools = new WawTools(resolveWawToolsBinary())
const createdFeeds: Array<ReturnType<typeof createFeed>> = []

/**
 * Turns in this suite run on the deterministic echo double: a keyless host now
 * FAILS its turn instead of producing a demo reply, and these cases need a turn
 * that really calls a tool without touching the network.
 */
const kernelFeed = (config?: Parameters<typeof createFeed>[0]) => {
  const feed = createFeed(config, { llm: createEchoLlm(), nativeTools })
  createdFeeds.push(feed)
  return feed
}

afterEach(async () => {
  const pending = createdFeeds.splice(0)
  await Promise.all(pending.map((feed) => feed.dispose?.()))
})
import type { AppConfig } from '../src/config/index.js'

const cfgDir = join(tmpdir(), `tui-feed-${Date.now()}`)

const cfg: AppConfig = {
  workspaceRoot: process.cwd(),
  configDir: cfgDir,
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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * The writer rewrites the whole session file on every round, so a run may save
 * again after the assertion that triggered the cleanup. `rm` then reads an empty
 * dir and fails on the file that appeared before its rmdir (ENOTEMPTY); retry
 * until the writer has gone quiet instead of leaving the temp dir behind.
 */
async function removeDir(dir: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOTEMPTY' || attempt >= 40) throw err
      await wait(25)
    }
  }
}

async function waitFor(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await wait(10)
  }
}

describe('kernelFeed', () => {
  it('subscribe seeds the header from CONFIG (no demo mounts, no fake metrics)', () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    // No demo plugin mounts…
    expect(events.filter((e) => e.type === 'pluginMount')).toHaveLength(0)
    // …and exactly one metrics event, carrying the real config (regression: the
    // chip showed a hard-coded `reasoning: medium` even when config said `off`).
    const metrics = events.filter((e) => e.type === 'metrics')
    expect(metrics).toHaveLength(1)
    expect(metrics[0]).toMatchObject({
      type: 'metrics',
      metrics: { model: 'gpt-4o-mini', reasoning: 'off', ctxCap: 128_000 },
    })
  })

  it('the seeded reasoning effort follows config, not a default', () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed({ ...cfg, llm: { ...cfg.llm, reasoningEffort: 'high' } })
    feed.subscribe((e) => events.push(e))
    expect(events[0]).toMatchObject({ type: 'metrics', metrics: { reasoning: 'high' } })
  })

  it('setReasoning switches the level for this session and reports it', () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    events.length = 0
    feed.setReasoning?.('high')
    // A confirmation line + the header metric both land on the stream.
    expect(events.some((e) => e.type === 'block' && e.block.kind === 'meta')).toBe(true)
    expect(events.some((e) => e.type === 'metrics' && e.metrics.reasoning === 'high')).toBe(true)
    const meta = events.find((e) => e.type === 'block' && e.block.kind === 'meta')
    expect(meta && 'block' in meta && meta.block.kind === 'meta' ? meta.block.text : '').toBe(
      'reasoning → high',
    )
    // …and it is readable back through the config-derived accessor.
    expect(feed.metrics?.().reasoning).toBe('high')
    // Re-setting the same level is a no-op (no extra events).
    events.length = 0
    feed.setReasoning?.('high')
    expect(events).toHaveLength(0)
  })

  it('setReasoning never writes the user config file (session-only by design)', () => {
    const dir = join(tmpdir(), `tui-feed-session-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'config.json')
    const original = JSON.stringify({ llm: { apiKey: 'k', model: 'm' } })
    writeFileSync(file, original)
    const feed = kernelFeed({ ...cfg, configDir: dir })
    feed.setReasoning?.('medium')
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it('run emits a run→done state sequence under the stub kernel', async () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    feed.run('deploy')
    // Poll instead of sleeping: on a loaded machine (four vitest suites at once)
    // the stub run can outlast any fixed delay.
    await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
    expect(events.some((e) => e.type === 'state' && e.state === 'run')).toBe(true)
    expect(events.some((e) => e.type === 'state' && e.state === 'done')).toBe(true)
  })

  it('stamps run events with the session captured at run start', async () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    feed.run('tag me')
    await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
    const id = feed.currentSessionId?.()
    expect(id).toBeTruthy()
    const tagged = events.filter((e) => e.type === 'block' || e.type === 'state')
    expect(tagged.length).toBeGreaterThan(0)
    expect(tagged.every((e) => e.sessionId === id)).toBe(true)
    const requestIds = new Set(tagged.map((e) => e.requestId))
    expect(requestIds.size).toBe(1)
    expect([...requestIds][0]).toBeTruthy()
  })

  /**
   * Poll for the session header line instead of assuming a fixed delay: the stub
   * run plus the async `saveSession` can outrun a hard-coded wait under load.
   */
  async function readHeader(
    dir: string,
    timeoutMs = 20_000,
  ): Promise<{ meta?: Record<string, unknown> } | null> {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      try {
        const files = readdirSync(join(dir, 'sessions'))
        const first =
          files[0] && readFileSync(join(dir, 'sessions', files[0]), 'utf8').split('\n')[0]
        if (first) return JSON.parse(first) as { meta?: Record<string, unknown> }
      } catch {
        /* not written yet (or mid-write) */
      }
      await wait(20)
    }
    return null
  }

  it('binds the App-provided configuration into the saved session header', async () => {
    const dir = join(tmpdir(), `tui-feed-cfg-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    const feed = kernelFeed({ ...cfg, configDir: dir })
    feed.setSessionConfig?.(() => ({
      model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
      reasoningEffort: 'high',
      contextTokens: 128_000,
      chipOrder: ['model', 'reasoning'],
      panes: [{ id: 'tools', title: 'tools', edge: 'right' }],
    }))
    feed.subscribe(() => {})
    feed.run('部署')
    const header = await readHeader(dir)
    // The whole configuration rides along, so a session can be restored with how
    // it was set up — not just its transcript.
    expect(header?.meta?.config).toMatchObject({
      reasoningEffort: 'high',
      chipOrder: ['model', 'reasoning'],
      panes: [{ id: 'tools', title: 'tools', edge: 'right' }],
    })
    await removeDir(dir)
  })

  it('a saved session omits the config when no provider is registered', async () => {
    const dir = join(tmpdir(), `tui-feed-nocfg-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    const feed = kernelFeed({ ...cfg, configDir: dir })
    feed.subscribe(() => {})
    feed.run('hi')
    const header = await readHeader(dir)
    expect(header?.meta).toBeDefined()
    expect(header?.meta?.config).toBeUndefined()
    await removeDir(dir)
  })

  it('saves the whole transcript, not just the latest run', async () => {
    const dir = join(tmpdir(), `tui-feed-transcript-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    const feed = kernelFeed({ ...cfg, configDir: dir })
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    const done = () => events.some((e) => e.type === 'state' && e.state === 'done')

    feed.run('first prompt')
    await waitFor(done)
    events.length = 0
    feed.run('second prompt')
    await waitFor(done)

    const readBlocks = () => {
      try {
        const files = readdirSync(join(dir, 'sessions'))
        const file = files[0] && join(dir, 'sessions', files[0])
        if (!file) return []
        return readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { b?: { kind: string; text?: string } })
          .map((row) => row.b)
          .filter((b): b is { kind: string; text?: string } => Boolean(b))
      } catch {
        return []
      }
    }
    await waitFor(() => readBlocks().some((b) => b.kind === 'user' && b.text === 'second prompt'))
    const savedUsers = readBlocks()
      .filter((b) => b.kind === 'user')
      .map((b) => b.text)
    expect(savedUsers).toEqual(expect.arrayContaining(['first prompt', 'second prompt']))

    const id = feed.currentSessionId?.()
    expect(id).toBeTruthy()
    const resumed = kernelFeed({ ...cfg, configDir: dir })
    const loaded = await resumed.session(id!)
    const resumedUsers = (loaded?.blocks ?? [])
      .filter((b) => b.kind === 'user')
      .map((b) => ('text' in b ? b.text : ''))
    expect(resumedUsers).toEqual(expect.arrayContaining(['first prompt', 'second prompt']))

    await removeDir(dir)
  })

  it('queue is a safe no-op with no run and a mid-run message still reaches done', async () => {
    const feed = kernelFeed(cfg)
    // No active run: queue must not throw (nothing to enqueue into).
    expect(() => feed.queue('before any run')).not.toThrow()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('start')
    feed.queue('queued mid-run')
    await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
    expect(events.some((e) => e.type === 'state' && e.state === 'run')).toBe(true)
    expect(events.some((e) => e.type === 'state' && e.state === 'done')).toBe(true)
  })

  it('cancel aborts the run but keeps subscribers (a later run still delivers)', async () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    feed.run('first')
    feed.cancel()
    events.length = 0
    feed.run('second')
    await waitFor(() => events.some((e) => e.type === 'state'))
  })

  it('respond is a no-op for an unknown id, and says so', async () => {
    const feed = kernelFeed(cfg)
    expect(() => feed.respond('nope', 'x')).not.toThrow()
    // A refusal has to be visible: the HTTP route turns `false` into 409 so a
    // client keeps its dialog open instead of closing it over a parked run.
    expect(feed.respond('nope', 'x')).toBe(false)
  })

  it('emitScoped treats empty sessionId as omitted (preserves event.sessionId or falls back to activeId)', async () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    let activeId: string | undefined
    let runRequestId: string | undefined
    let explicitEvent: AgentEvent | undefined
    let otherEvent: AgentEvent | undefined
    let fallbackEvent: AgentEvent | undefined

    feed.subscribe((e) => {
      events.push(e)
      if (!runRequestId && e.type === 'state' && e.state === 'run' && e.requestId) {
        activeId = e.sessionId
        runRequestId = e.requestId
        expect(captured.onEvent).toBeTypeOf('function')
        expect(captured.bundledEmit).toBeTypeOf('function')

        const beforeExplicit = events.length
        captured.onEvent!({ type: 'task_notice', text: 'explicit', sessionId: activeId! }, '')
        explicitEvent = events[beforeExplicit]

        const beforeOther = events.length
        captured.onEvent!({ type: 'task_notice', text: 'other', sessionId: 'other-session' }, '')
        otherEvent = events[beforeOther]

        const beforeFallback = events.length
        captured.bundledEmit!({ type: 'task_notice', text: 'fallback' }, '')
        fallbackEvent = events[beforeFallback]
      }
    })
    feed.run('seed session')
    await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))

    expect(activeId).toBeTruthy()
    expect(runRequestId).toBeTruthy()

    // Empty caller sessionId must preserve explicit event.sessionId and attach requestId.
    expect(explicitEvent).toMatchObject({
      type: 'task_notice',
      text: 'explicit',
      sessionId: activeId,
      requestId: runRequestId,
    })

    // Empty caller sessionId with a different explicit event.sessionId preserves it.
    expect(otherEvent).toMatchObject({
      type: 'task_notice',
      text: 'other',
      sessionId: 'other-session',
    })

    // Empty caller sessionId without event.sessionId falls back to activeId and attaches requestId.
    expect(fallbackEvent).toMatchObject({
      type: 'task_notice',
      text: 'fallback',
      sessionId: activeId,
      requestId: runRequestId,
    })
  })
})

afterAll(async () => {
  await nativeTools.close()
  await removeDir(cfgDir)
})
