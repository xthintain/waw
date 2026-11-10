/**
 * The goal mechanism's user-side controls.
 *
 * `cmd::goal::control` is what the desktop capsule's buttons reach through
 * `POST /goal`, so its state machine is worth pinning: pause stops the pursuit
 * loop, resume puts it back to `active` (the only status pursuit continues),
 * clear removes the goal from the bar, and the module api applies the same
 * rules for surfaces that never go through the model.
 */
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../config/index.js'
import { createComposition } from '../../agent/composition.js'
import type { CallToolResult, ToolContext } from '../../agent/types.js'
import type { GoalModuleApi } from './index.js'

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'waw-goal-control-'))
  const cfgDir = join(dir, '.waw')
  await mkdir(cfgDir, { recursive: true })
  const cfg = { ...loadConfig(), workspaceRoot: dir, configDir: cfgDir }
  const c = createComposition(cfg, { mode: 'desktop' })
  const ctx: ToolContext = {
    requestId: 'test',
    sessionId: 's1',
    signal: new AbortController().signal,
    workspaceRoot: dir,
  }
  const api = c.modules.get<GoalModuleApi>('goal')
  if (!api) throw new Error('goal module missing')
  return { c, ctx, api, dir }
}

function json(res: CallToolResult): Record<string, unknown> {
  const first = res.content[0]
  return JSON.parse(first && first.type === 'text' ? first.text : '{}') as Record<string, unknown>
}

describe('goal control', () => {
  it('activates an awaiting_confirm goal and pauses/resumes an active one', async () => {
    const { api, ctx, dir } = await setup()
    const { writeGoal, readGoal } = await import('./store.js')
    await writeGoal(
      dir,
      {
        objective: 'o',
        status: 'awaiting_confirm',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tokensUsed: 0,
        timeUsedSeconds: 0,
        iterationCount: 0,
        clarifiedObjective: 'o, verified',
      },
      's1',
    )

    const activated = await api.control('activate', 's1')
    expect(activated?.status).toBe('active')
    // Web's `activateForResume`: a just-confirmed goal restarts at `clarify`, so
    // the next continuation is an audit rather than a second "keep going".
    expect(activated?.pursuitPhase).toBe('clarify')

    const paused = await api.control('pause', 's1')
    expect(paused?.status).toBe('paused')
    expect(paused?.pauseReason).toBe('user')

    const resumed = await api.control('resume', 's1')
    expect(resumed?.status).toBe('active')
    expect(resumed?.pauseReason).toBeUndefined()

    // The file is the authority the pursuit plugin reads next round.
    const stored = await readGoal(dir, 's1')
    expect(stored?.status).toBe('active')

    // Clear marks it cleared; the bar hides and the pursuit loop stops.
    expect(await api.control('clear', 's1')).toBeNull()
    expect((await readGoal(dir, 's1'))?.status).toBe('cleared')
    void ctx
  })

  it('refuses to resume a complete goal and to pause a finished one', async () => {
    const { api, dir } = await setup()
    const { writeGoal } = await import('./store.js')
    await writeGoal(
      dir,
      {
        objective: 'done',
        status: 'complete',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tokensUsed: 1,
        timeUsedSeconds: 1,
        iterationCount: 1,
      },
      's1',
    )
    expect((await api.control('resume', 's1'))?.status).toBe('complete')
    expect((await api.control('pause', 's1'))?.status).toBe('complete')
  })

  it('is honest when there is no goal', async () => {
    const { api } = await setup()
    expect(await api.control('pause', 'missing')).toBeNull()
    expect(await api.control('resume', 'missing')).toBeNull()
    expect(await api.control('clear', 'missing')).toBeNull()
  })

  it('the model-side tool applies the same state machine', async () => {
    const { c, ctx, dir } = await setup()
    const { writeGoal, readGoal } = await import('./store.js')
    await writeGoal(
      dir,
      {
        objective: 'o',
        status: 'awaiting_confirm',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tokensUsed: 0,
        timeUsedSeconds: 0,
        iterationCount: 0,
      },
      's1',
    )
    const res = await c.executor.call('cmd::goal::control', { action: 'activate' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(json(res).goal).toMatchObject({ status: 'active' })
    expect((await readGoal(dir, 's1'))?.status).toBe('active')

    const paused = await c.executor.call('cmd::goal::control', { action: 'pause' }, ctx)
    expect(json(paused).goal).toMatchObject({ status: 'paused', pauseReason: 'user' })

    // A model asking for nonsense gets a refusal, not a silent success.
    const bad = await c.executor.call('cmd::goal::control', { action: 'nope' }, ctx)
    expect(bad.isError).toBe(true)
  })

  it('lets the model declare an active goal for multi-round work, once', async () => {
    const { c, ctx, dir } = await setup()
    const { readGoal } = await import('./store.js')

    const created = await c.executor.call(
      'cmd::goal::update',
      { status: 'active', objective: '轮询构建直到通过' },
      ctx,
    )
    expect(created.isError).toBeFalsy()
    expect(json(created).goal).toMatchObject({ status: 'active', iterationCount: 0 })
    expect((await readGoal(dir, 's1'))?.status).toBe('active')

    // One live goal per session; a second declaration is refused rather than
    // silently replacing work the person is already running.
    const second = await c.executor.call(
      'cmd::goal::update',
      { status: 'active', objective: '另一个目标' },
      ctx,
    )
    expect(second.isError).toBe(true)

    const done = await c.executor.call('cmd::goal::update', { status: 'complete' }, ctx)
    expect(json(done).goal).toMatchObject({ status: 'complete' })

    // A completed goal may be replaced.
    const next = await c.executor.call(
      'cmd::goal::update',
      { status: 'active', objective: '新的目标' },
      ctx,
    )
    expect(json(next).goal).toMatchObject({ status: 'active', objective: '新的目标' })
  })
})

describe('goal round budget', () => {
  it('an explicit resume after the cap grants a fresh budget', async () => {
    const { api, dir } = await setup()
    const { writeGoal } = await import('./store.js')
    await writeGoal(
      dir,
      {
        objective: '长目标',
        status: 'paused',
        pauseReason: 'max_iterations',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tokensUsed: 0,
        timeUsedSeconds: 0,
        iterationCount: 256,
      },
      's1',
    )
    const resumed = await api.control('resume', 's1')
    expect(resumed).toMatchObject({ status: 'active', iterationCount: 0 })
    expect(resumed?.pauseReason).toBeUndefined()
  })
})

describe('goal lifecycle from the shell', () => {
  it('seeds a clarifying goal for every /goal objective', async () => {
    const { api, dir } = await setup()
    const { readGoal } = await import('./store.js')

    const seeded = await api.set('  把对齐做完  ', 's1')
    expect(seeded).toMatchObject({ objective: '把对齐做完', status: 'clarifying' })
    expect((await readGoal(dir, 's1'))?.status).toBe('clarifying')

    // Web's `setObjective`: the newest objective wins. Keeping the old one made
    // a fresh `/goal …` look like it did nothing.
    expect(await api.set('另一个目标', 's1')).toMatchObject({
      objective: '另一个目标',
      status: 'clarifying',
    })
  })

  it('marks a stalled active goal interrupted, and only that one', async () => {
    const { api, dir } = await setup()
    const { writeGoal, readGoal } = await import('./store.js')
    await writeGoal(
      dir,
      {
        objective: 'o',
        status: 'active',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tokensUsed: 0,
        timeUsedSeconds: 0,
        iterationCount: 3,
      },
      's1',
    )
    const stalled = await api.markInterrupted('interrupt', 's1')
    expect(stalled).toMatchObject({ status: 'interrupted', pauseReason: 'interrupt' })
    expect((await readGoal(dir, 's1'))?.status).toBe('interrupted')

    // A finished goal keeps its verdict: no "异常暂停" over a delivered result.
    await writeGoal(dir, { ...stalled!, status: 'complete' }, 's1')
    expect((await api.markInterrupted('interrupt', 's1'))?.status).toBe('complete')

    // A clarify turn ends by design (it hands the clarified objective to the
    // confirm button). Calling that a stall put 异常暂停 over every `/goal` whose
    // model simply waited for the person instead of calling cmd::goal::update.
    await writeGoal(dir, { ...stalled!, status: 'clarifying', pauseReason: undefined }, 's1')
    expect((await api.markInterrupted('interrupt', 's1'))?.status).toBe('clarifying')
  })

  it('resumes a clarifying goal without confirming it', async () => {
    const { api, dir } = await setup()
    const { writeGoal } = await import('./store.js')
    await writeGoal(
      dir,
      {
        objective: 'o',
        status: 'clarifying',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tokensUsed: 0,
        timeUsedSeconds: 0,
        iterationCount: 0,
        pursuitPhase: 'clarify',
      },
      's1',
    )
    // Web's resume branch: still clarifying, so the next turn is the clarify
    // prompt again. Flipping it to `active` would let pursuit drive an
    // objective the user has not agreed to.
    expect(await api.control('resume', 's1')).toMatchObject({
      status: 'clarifying',
      pursuitPhase: 'clarify',
    })
    expect(await api.control('activate', 's1')).toMatchObject({ status: 'clarifying' })
  })
})
