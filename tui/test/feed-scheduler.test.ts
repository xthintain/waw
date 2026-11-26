import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppConfig } from '../src/config/index.js'
import type { Scheduler } from '../src/agent/scheduler.js'
import { saveSession, newSessionId } from '../src/local/history.js'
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

async function setup(): Promise<{
  feed: ReturnType<typeof kernelFeed>
  dir: string
}> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-feed-scheduler-'))
  const cfg: AppConfig = {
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

  it('does not invent a conversation for a session id with no file', async () => {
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
    // The wake-up tries to load that id; with nothing on disk there is no
    // transcript to continue, so no run starts — and never one in the active
    // conversation, which would answer a task meant for another chat.
    expect(ran).toBe(false)
    expect(job.status).toBe('fired')
    await feed.dispose!()
  })

  it('loads an unopened conversation from disk and wakes it there', async () => {
    const { feed, dir } = await setup()
    const stored = newSessionId()
    await saveSession(join(dir, '.waw'), {
      meta: {
        id: stored,
        title: 'closed yesterday',
        createdAt: Date.now() - 60_000,
        updatedAt: Date.now() - 60_000,
        workspaceRoot: dir,
      },
      messages: [],
      blocks: [],
    })
    // Not loaded in this process — exactly the state after a host restart.
    expect(feed.hasSession!(stored)).toBe(false)
    feed.newSession!()

    const started = waitFor(feed, (e) => e.type === 'state' && e.state === 'run')
    jobs(feed).schedule({ task: 'nightly check', delayMs: 20, sessionId: stored })
    const event = await started
    expect(event.sessionId).toBe(stored)
    feed.cancel(stored)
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
