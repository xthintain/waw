import { describe, expect, it, afterAll } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { kernelFeed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { AppConfig } from '../src/config/index.js'

const cfgDir = join(tmpdir(), `tui-feed-${Date.now()}`)

const cfg: AppConfig = {
  stub: true,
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
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('kernelFeed', () => {
  it('subscribe registers the listener without injecting demo plugin mounts', () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    // The real kernel feed injects no demo plugin/mount or fake metrics on boot.
    expect(events.filter((e) => e.type === 'pluginMount')).toHaveLength(0)
    expect(events.filter((e) => e.type === 'metrics')).toHaveLength(0)
  })

  it('run emits a run→done state sequence under the stub kernel', async () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    feed.run('deploy')
    await wait(60)
    expect(events.some((e) => e.type === 'state' && e.state === 'run')).toBe(true)
    expect(events.some((e) => e.type === 'state' && e.state === 'done')).toBe(true)
  })

  it('queue is a safe no-op with no run and a mid-run message still reaches done', async () => {
    const feed = kernelFeed(cfg)
    // No active run: queue must not throw (nothing to enqueue into).
    expect(() => feed.queue('before any run')).not.toThrow()
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))
    feed.run('start')
    feed.queue('queued mid-run')
    await wait(80)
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
    await wait(60)
    expect(events.some((e) => e.type === 'state')).toBe(true)
  })

  it('respond is a no-op for an unknown id', async () => {
    const feed = kernelFeed(cfg)
    expect(() => feed.respond('nope', 'x')).not.toThrow()
  })
})

afterAll(async () => {
  await rm(cfgDir, { recursive: true, force: true })
})
