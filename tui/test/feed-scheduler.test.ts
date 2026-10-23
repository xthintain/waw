import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppConfig } from '../src/config/index.js'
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

describe('kernelFeed × scheduler', () => {
  it('starts a run when a job for the active session comes due', async () => {
    const { feed } = await setup()
    const sessionId = feed.newSession!()
    const runStarted = waitFor(feed, (e) => e.type === 'state' && e.state === 'run')
    const job = feed.scheduler.schedule({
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

  it('skips a job aimed at a different session and says why', async () => {
    const { feed } = await setup()
    feed.newSession!()
    let ran = false
    const off = feed.subscribe((e) => {
      if (e.type === 'state' && e.state === 'run') ran = true
    })
    const job = feed.scheduler.schedule({
      task: 'belongs elsewhere',
      delayMs: 20,
      sessionId: 'another-session',
    })
    await new Promise((r) => setTimeout(r, 120))
    off()
    expect(ran).toBe(false)
    expect(job.status).toBe('fired')
    expect(job.note).toContain('not active')
    await feed.dispose!()
  })
})
