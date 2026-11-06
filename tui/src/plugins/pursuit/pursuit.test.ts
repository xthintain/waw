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
import { writeGoal } from '../plan-goal/store.js'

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
  return c
}

describe('pursuit continuation', () => {
  it('stays quiet while the round is still doing work', async () => {
    const c = await setup()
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
    const c = await setup()
    const decision = await c.pipelines.continuation.run({
      round: 3,
      toolCalls: 0,
      queued: false,
      sessionId: 's1',
    })
    expect(decision.continue).toBe(true)
    expect(typeof decision.inject).toBe('string')
  })

  it('leaves a paused goal alone', async () => {
    const c = await setup('paused')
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
