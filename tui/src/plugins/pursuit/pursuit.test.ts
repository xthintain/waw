/**
 * When pursuit is allowed to nudge.
 *
 * The regression this pins: the stage ran on EVERY round, so a goal that was
 * still calling tools got a "keep going / audit yourself" message after each
 * one. One real session collected 49 injections, spent its 30-round ceiling in
 * minutes and left the capsule reading 异常暂停. Web decides once per completed
 * turn — i.e. when the model produced no tool work — and this must match.
 */
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../config/index.js'
import { createComposition } from '../../agent/composition.js'
import { writeGoal } from '../goal/store.js'
import { writePlan, type Plan } from '../plan/store.js'

async function setup(status: 'active' | 'paused' = 'active') {
  const dir = await mkdtemp(join(tmpdir(), 'waw-pursuit-'))
  const cfgDir = join(dir, '.waw')
  await mkdir(cfgDir, { recursive: true })
  const c = createComposition(
    { ...loadConfig(), workspaceRoot: dir, configDir: cfgDir },
    { mode: 'desktop' },
  )
  await writeGoal(
    dir,
    {
      objective: '把对齐做完',
      status,
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 0,
    },
    's1',
  )
  return { c, dir }
}

describe('pursuit continuation', () => {
  it('stays quiet while the round is still doing work', async () => {
    const { c } = await setup()
    const decision = await c.pipelines.continuation.run({
      round: 3,
      toolCalls: 2,
      queued: false,
      sessionId: 's1',
    })
    // The runner keeps going on tool work by itself; a nudge on top of it would
    // be a second instruction the model never asked for.
    expect(decision.inject).toBeUndefined()
    expect(decision.continue).toBe(true)
  })

  it('nudges once the model has stopped', async () => {
    const { c } = await setup()
    const decision = await c.pipelines.continuation.run({
      round: 3,
      toolCalls: 0,
      queued: false,
      sessionId: 's1',
    })
    expect(decision.continue).toBe(true)
    expect(typeof decision.inject).toBe('string')
  })

  it('nudges a plan that stopped after working, on any round', async () => {
    // The counters are a continuation NEW iteration, not the model's round
    // number: round 12 that follows eleven working rounds has spent no nudge,
    // so the plan must be continued instead of being mistaken for an idle loop.
    // A paused goal must not shadow the plan under test.
    const { c, dir } = await setup('paused')
    const plan: Plan = {
      id: 'p1',
      sessionId: 's1',
      kind: 'feature',
      title: '上线开关',
      objective: '把开关上线',
      status: 'active',
      todos: [
        {
          id: 't1',
          order: 1,
          title: '跑冒烟测试',
          mustComplete: true,
          status: 'in_progress',
          scaffoldStep: 'implement',
          detailAnchor: 'run-smoke',
        },
      ],
      planDir: '.waw/plans/p1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    await writePlan(dir, plan)

    const afterWork = await c.pipelines.continuation.run({
      round: 12,
      toolCalls: 0,
      queued: false,
      iteration: 0,
      iterationToolCalls: 11,
      sessionId: 's1',
    })
    expect(afterWork.continue).toBe(true)
    expect(afterWork.inject).toContain('跑冒烟测试')

    // A nudge answered with text alone gets one blunt correction, not an
    // immediate stop: announcing the next step is not the same as being out of
    // work, and ending there looked like a crash.
    const corrected = await c.pipelines.continuation.run({
      round: 13,
      toolCalls: 0,
      queued: false,
      iteration: 1,
      iterationToolCalls: 0,
      sessionId: 's1',
    })
    expect(corrected.continue).toBe(true)
    expect(corrected.inject).toContain('MUST emit a tool call')

    // Prose again after the correction is a genuine stall: stop, and say why.
    const stalled = await c.pipelines.continuation.run({
      round: 14,
      toolCalls: 0,
      queued: false,
      iteration: 2,
      iterationToolCalls: 0,
      sessionId: 's1',
    })
    expect(stalled.continue).toBe(false)
    expect(stalled.notice).toContain('仍在进行')
  })

  it('leaves a paused goal alone', async () => {
    const { c } = await setup('paused')
    const decision = await c.pipelines.continuation.run({
      round: 2,
      toolCalls: 0,
      queued: false,
      sessionId: 's1',
    })
    expect(decision.inject).toBeUndefined()
    expect(decision.continue).toBe(false)
  })
})
