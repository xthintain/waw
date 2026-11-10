import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { TurnStartInput } from '../../agent/pipelines.js'
import type { LlmMessage } from '../../agent/types.js'
import { writePlan, type Plan, type PlanStatus } from './store.js'
import { PLAN_END_REMINDER_TAG, PLAN_SNAPSHOT_TAG, createPlanTurnStart } from './turn-start.js'

const roots: string[] = []
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-plan-turn-'))
  roots.push(dir)
  return dir
}

function plan(status: PlanStatus = 'active'): Plan {
  const closed = status === 'done'
  return {
    id: 'p1',
    sessionId: 's1',
    kind: 'feature',
    title: '计划标题',
    objective: '把事做完',
    status,
    planDir: '.waw/plans/p1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    todos: [
      {
        id: 't1',
        order: 1,
        title: '第一项',
        mustComplete: true,
        status: closed ? 'completed' : 'in_progress',
        scaffoldStep: 'implement',
        detailAnchor: '1',
      },
      {
        id: 't2',
        order: 2,
        title: '第二项',
        mustComplete: true,
        status: closed ? 'completed' : 'pending',
        scaffoldStep: 'test-verify',
        detailAnchor: '2',
      },
    ],
  }
}

function input(messages: LlmMessage[] = [{ role: 'user', content: '你好' }]): TurnStartInput {
  return { round: 1, sessionId: 's1', messages }
}

async function run(root: string, i: TurnStartInput, enabled = true): Promise<TurnStartInput> {
  const stage = createPlanTurnStart(root, () => enabled)
  return await stage.stage(i, (next) => next)
}

const texts = (i: TurnStartInput): string[] =>
  i.messages.map((m) => (typeof m.content === 'string' ? m.content : ''))

describe('plan snapshot at turn start', () => {
  it('injects one snapshot with progress and the todo lines', async () => {
    const root = workspace()
    await writePlan(root, plan())

    const out = await run(root, input())
    const injected = texts(out).filter((t) => t.startsWith(PLAN_SNAPSHOT_TAG))
    expect(injected).toHaveLength(1)
    expect(injected[0]).toContain('进度: 0/2')
    expect(injected[0]).toContain('t1 [in_progress] 第一项')
    expect(out.messages[0]?.content).toBe('你好')
  })

  it('keeps one snapshot: an unchanged plan adds nothing, a changed one replaces', async () => {
    const root = workspace()
    await writePlan(root, plan())
    const first = await run(root, input())

    const again = await run(root, first)
    expect(again.messages).toHaveLength(first.messages.length)

    // The plan file stamps `updatedAt` on write; a tick keeps the two writes
    // distinguishable no matter how fast the test runs.
    await new Promise((resolve) => setTimeout(resolve, 5))
    const changed: Plan = { ...plan(), title: '计划标题（改）' }
    await writePlan(root, changed)
    const after = await run(root, first)
    expect(after.messages).toHaveLength(first.messages.length)
    const injected = texts(after).filter((t) => t.startsWith(PLAN_SNAPSHOT_TAG))
    expect(injected[0]).toContain(`快照: p1@${changed.updatedAt}`)
  })

  it('reminds every turn while every must todo is closed but the plan is active', async () => {
    const root = workspace()
    const closed: Plan = {
      ...plan(),
      todos: plan().todos.map((t) => ({ ...t, status: 'completed' as const })),
    }
    await writePlan(root, closed)

    const first = await run(root, input())
    expect(texts(first).at(-1)).toContain(PLAN_END_REMINDER_TAG)
    expect(texts(first).at(-1)).toContain('cmd::plan::update')

    // Same plan, same messages: the reminder is not optional just because the
    // snapshot is already there.
    const second = await run(root, first)
    expect(texts(second).filter((t) => t.startsWith(PLAN_END_REMINDER_TAG))).toHaveLength(1)
    expect(texts(second).filter((t) => t.startsWith(PLAN_SNAPSHOT_TAG))).toHaveLength(1)
  })

  it('leaves the turn untouched without an active plan', async () => {
    const root = workspace()
    const untouched = input()
    expect((await run(root, untouched)).messages).toBe(untouched.messages)

    await writePlan(root, plan('done'))
    expect((await run(root, input())).messages).toEqual(input().messages)

    await writePlan(root, plan('paused'))
    const paused = input()
    expect((await run(root, paused)).messages).toBe(paused.messages)
  })

  it('does nothing while the plan module is switched off', async () => {
    const root = workspace()
    await writePlan(root, plan())
    const untouched = input()
    expect((await run(root, untouched, false)).messages).toBe(untouched.messages)
  })
})
