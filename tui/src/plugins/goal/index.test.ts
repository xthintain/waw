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
    const { writeGoal, readGoal } = await import('../plan-goal/store.js')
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
    expect(activated?.pursuitPhase).toBe('audit')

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
    const { writeGoal } = await import('../plan-goal/store.js')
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
    const { writeGoal, readGoal } = await import('../plan-goal/store.js')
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
})
