import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppConfig } from '../src/config/index.js'
import type { Scheduler } from '../src/agent/scheduler.js'
import { kernelFeed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'

async function setup(): Promise<{
  feed: ReturnType<typeof kernelFeed>
  dir: string
}> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-feed-scheduler-'))
  const cfg: AppConfig = {
    stub: true,
    workspaceRoot: dir,
    configDir: join(dir, '.waw'),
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
    plugins: {
      storePath: join(dir, 'plugins.json'),
      autoLoad: [],
      servers: [],
      disabledPlugins: [],
    },
  }
  return { feed: kernelFeed(cfg), dir }
}

function waitFor(
  feed: ReturnType<typeof kernelFeed>,
  match: (e: AgentEvent) => boolean,
  timeoutMs = 2_000,
): Promise<AgentEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off()
      reject(new Error('timed out waiting for an event'))
    }, timeoutMs)
    const off = feed.subscribe((e) => {
      if (!match(e)) return
      clearTimeout(timer)
      off()
      resolve(e)
    })
  })
}

/**
 * The scheduler is a bundled plugin now, so it is reached as a MODULE — the
 * same door a user switching it off in `/modules` acts on. A test that imported
 * the class and built its own would pass while the program's scheduler was
 * broken.
 */
function jobs(feed: ReturnType<typeof kernelFeed>): Scheduler {
  const scheduler = feed.moduleApi<Scheduler>('scheduler')
  if (!scheduler) throw new Error('the scheduler module is not registered')
  return scheduler
}

describe('kernelFeed × scheduler', () => {
  it('starts a run when a job for the active session comes due', async () => {
    const { feed } = await setup()
    const sessionId = feed.newSession!()
    const runStarted = waitFor(feed, (e) => e.type === 'state' && e.state === 'run')
    const job = jobs(feed).schedule({
      task: 'wake up and check the queue',
      delayMs: 20,
      sessionId,
    })
    await runStarted
    expect(job.status).toBe('fired')
    expect(job.lastError).toBeUndefined()
    feed.cancel()
    await feed.dispose!()
  })

  it('skips a job aimed at a session that is not loaded, and says why', async () => {
    const { feed } = await setup()
    feed.newSession!()
    let ran = false
    const off = feed.subscribe((e) => {
      if (e.type === 'state' && e.state === 'run') ran = true
    })
    const job = jobs(feed).schedule({
      task: 'belongs elsewhere',
      delayMs: 20,
      sessionId: 'another-session',
    })
    await new Promise((r) => setTimeout(r, 120))
    off()
    expect(ran).toBe(false)
    expect(job.status).toBe('fired')
    // Running it would create a transcript from the wake-up alone and overwrite
    // whatever that session already holds on disk, so it is refused instead.
    expect(job.note).toContain('not loaded')
    await feed.dispose!()
  })

  it('runs a job in its own conversation even when another one is active', async () => {
    const { feed } = await setup()
    const target = feed.newSession!()
    // Loaded but no longer the selection: the wake-up belongs to it, not to
    // whatever the UI happens to be showing.
    await feed.session!(target)
    const visible = feed.newSession!()
    expect(visible).not.toBe(target)

    const started = waitFor(feed, (e) => e.type === 'state' && e.state === 'run')
    const job = jobs(feed).schedule({ task: 'check the queue', delayMs: 20, sessionId: target })
    const event = await started
    expect(event.sessionId).toBe(target)
    expect(job.status).toBe('fired')
    feed.cancel(target)
    await feed.dispose!()
  })
})
