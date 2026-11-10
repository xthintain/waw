import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppConfig } from '../config/index.js'
import { createComposition } from './composition.js'
import type { CallToolResult, ToolContext } from './types.js'

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

function json(res: CallToolResult): Record<string, unknown> {
  return JSON.parse(text(res)) as Record<string, unknown>
}

async function setup(model = 'gpt-4o-mini'): Promise<{
  c: ReturnType<typeof createComposition>
  ctx: ToolContext
  dir: string
}> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-subagent-'))
  const cfg: AppConfig = {
    stub: true,
    workspaceRoot: dir,
    configDir: join(dir, '.waw'),
    skillsDir: join(dir, '.waw', 'skills'),
    llm: {
      apiKey: undefined,
      baseUrl: undefined,
      model,
      wireFormat: 'openai_chat',
      temperature: 0.7,
      reasoningEffort: 'off',
      contextTokens: 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    toolBlacklist: [],
    tasks: { foregroundMs: 120_000, maxMs: 1_800_000 },
    plugins: {
      storePath: join(dir, 'plugins.json'),
      autoLoad: [],
      servers: [],
      disabledPlugins: [],
    },
  }
  const c = createComposition(cfg, { mode: 'desktop' })
  // Scheduler is an on-demand pack tool; these tests are about the runtime, so
  // load it the way a conversation would.
  c.surface.advertise(['cmd::scheduler'])
  return {
    c,
    dir,
    ctx: {
      requestId: 'test',
      signal: new AbortController().signal,
      workspaceRoot: dir,
      sessionId: 's1',
    },
  }
}

describe('cmd::subagent in the desktop runtime', () => {
  it('runs one isolated task with the shared tool set and returns its text', async () => {
    const { c, ctx } = await setup()
    const res = await c.executor.call('cmd::subagent', { task: { prompt: 'hello' } }, ctx)
    const body = json(res)
    expect(body.count).toBe(1)
    const results = body.results as Array<{ id: string; ok: boolean; text?: string }>
    expect(results[0]?.id).toBe('sub-1')
    expect(results[0]?.ok).toBe(true)
    // The stub LLM exercises the real nested tool loop: echo is called, then a
    // final text is produced. The final text is what the subagent returns.
    expect(results[0]?.text).toContain('echo complete')
  })

  it('stops a child run at maxRounds instead of looping forever', async () => {
    const { c, ctx } = await setup()
    const res = await c.executor.call(
      'cmd::subagent',
      { task: { prompt: 'hello', maxRounds: 1 } },
      ctx,
    )
    const results = json(res).results as Array<{ ok: boolean; text?: string }>
    expect(results[0]?.ok).toBe(true)
    // The stub asks for echo on round 1; with the cap the run ends after those
    // tools instead of asking the model for a final answer on round 2.
    expect(results[0]?.text).toContain('stub echo loop')
    expect(results[0]?.text).not.toContain('echo complete')
  })

  it('runs several tasks concurrently and preserves input order', async () => {
    const { c, ctx } = await setup()
    const res = await c.executor.call(
      'cmd::subagent',
      {
        concurrency: 2,
        tasks: [
          { id: 'a', prompt: 'first' },
          { id: 'b', prompt: 'second' },
        ],
      },
      ctx,
    )
    const results = json(res).results as Array<{ id: string; ok: boolean }>
    expect(results.map((r) => r.id)).toEqual(['a', 'b'])
    expect(results.every((r) => r.ok)).toBe(true)
  })

  it('rejects a model other than the active one instead of silently swapping', async () => {
    const { c, ctx } = await setup()
    const res = await c.executor.call(
      'cmd::subagent',
      { task: { prompt: 'hi', modelId: 'some-other-model' } },
      ctx,
    )
    const results = json(res).results as Array<{ ok: boolean; error?: string }>
    expect(results[0]?.ok).toBe(false)
    expect(results[0]?.error).toContain('active model')
  })

  it('returns a runId for background work and reports its result via status', async () => {
    const { c, ctx } = await setup()
    const started = json(
      await c.executor.call('cmd::subagent', { background: true, task: { prompt: 'later' } }, ctx),
    )
    expect(started.background).toBe(true)
    expect(started.submitted).toBe(true)
    const runId = String(started.runId)
    expect(runId).not.toBe('')

    let status = ''
    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setTimeout(r, 20))
      const polled = json(await c.executor.call('cmd::subagent', { action: 'status', runId }, ctx))
      status = String(polled.status)
      if (status !== 'running') break
    }
    expect(status).toBe('done')

    const waited = json(await c.executor.call('cmd::subagent', { action: 'wait', runId }, ctx))
    const results = waited.results as Array<{ ok: boolean; text?: string }>
    expect(results[0]?.ok).toBe(true)
    expect(results[0]?.text).toContain('echo complete')
  })

  it('rejects an empty dispatch and an unknown runId', async () => {
    const { c, ctx } = await setup()
    const empty = await c.executor.call('cmd::subagent', {}, ctx)
    expect(empty.isError).toBe(true)
    expect(text(empty)).toContain('task.prompt')

    const missing = json(
      await c.executor.call('cmd::subagent', { action: 'status', runId: 'nope' }, ctx),
    )
    expect(missing.status).toBe('not_found')
  })
})

describe('cmd::scheduler in the desktop runtime', () => {
  it('schedules against the calling session, lists it, then cancels it', async () => {
    const { c, ctx } = await setup()
    const scheduled = json(
      await c.executor.call(
        'cmd::scheduler',
        { id: 'wake-1', task: 'check the queue', delayMs: 60_000 },
        ctx,
      ),
    )
    const job = scheduled.job as Record<string, unknown>
    expect(job.id).toBe('wake-1')
    expect(job.sessionId).toBe('s1')
    expect(job.status).toBe('scheduled')

    const listed = json(await c.executor.call('cmd::scheduler', { action: 'list' }, ctx))
    expect(listed.count).toBe(1)

    const cancelled = json(
      await c.executor.call('cmd::scheduler', { action: 'cancel', id: 'wake-1' }, ctx),
    )
    expect(cancelled.removed).toBe(true)
    const after = json(await c.executor.call('cmd::scheduler', { action: 'list' }, ctx))
    // The cancelled row stays as history; nothing is still pending.
    expect(after.pending).toBe(0)
    expect((after.jobs as Array<{ status: string }>)[0]?.status).toBe('cancelled')
    // The mechanism is a plugin now: unloading it takes its timers away.
    c.bundled.dispose()
  })

  it('requires a task and a time', async () => {
    const { c, ctx } = await setup()
    const noTask = await c.executor.call('cmd::scheduler', { delayMs: 1_000 }, ctx)
    expect(noTask.isError).toBe(true)

    const noTime = await c.executor.call('cmd::scheduler', { task: 'x' }, ctx)
    expect(text(noTime)).toContain('runAt')
  })
})
