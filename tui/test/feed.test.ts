import { describe, expect, it, afterAll } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { writeFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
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
    await wait(60)
    expect(events.some((e) => e.type === 'state' && e.state === 'run')).toBe(true)
    expect(events.some((e) => e.type === 'state' && e.state === 'done')).toBe(true)
  })

  /**
   * Poll for the session header line instead of assuming a fixed delay: the stub
   * run plus the async `saveSession` can outrun a hard-coded wait under load.
   */
  async function readHeader(dir: string): Promise<{ meta?: Record<string, unknown> } | null> {
    for (let i = 0; i < 150; i++) {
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
    await rm(dir, { recursive: true, force: true })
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
    await rm(dir, { recursive: true, force: true })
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
