import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TemplateRow } from '@waw/plan-core'
import { afterEach, describe, expect, it } from 'vitest'
import { SPEC_PLAN_STEPS } from '../spec/plan-steps.js'
import { createPlanService } from './service.js'

const roots: string[] = []
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-plan-service-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function steps(
  featureSteps: readonly TemplateRow[] | null,
  weight?: 'quick' | 'standard' | 'deep',
) {
  const service = createPlanService(workspace(), undefined, { featureSteps: () => featureSteps })
  const result = await service.create({
    objective: '新增一个只读接口',
    kind: 'feature',
    ...(weight ? { weight } : {}),
  })
  if (!result.ok || !result.plan) throw new Error(result.ok ? 'plan missing' : result.error)
  return result.plan.todos.map((todo) => todo.scaffoldStep)
}

describe('plan templates and capabilities', () => {
  it('uses the rows the spec module contributes', async () => {
    expect(await steps(SPEC_PLAN_STEPS)).toEqual([
      'specify',
      'clarify',
      'spec-plan',
      'spec-tasks',
      'spec-analyze',
      'spec-implement',
      'spec-verify',
    ])
  })

  it('falls back to the plain feature template when nothing is contributed', async () => {
    const rows = await steps(null)
    expect(rows).toEqual([
      'clarify-scope',
      'blast-radius',
      'write-plan',
      'implement',
      'test-verify',
      'docs-sync',
    ])
    // The point of the fallback: nothing in the plan names a spec tool or book.
    expect(rows.some((row) => row.startsWith('spec'))).toBe(false)
  })

  it('tells the contributor which conversation the plan belongs to', async () => {
    // The plugin's answer depends on the session (a remote binding gets no spec
    // rows), so the callback must receive it rather than assume the active one.
    const seen: Array<string | undefined> = []
    const service = createPlanService(workspace(), undefined, {
      featureSteps: (sessionId) => {
        seen.push(sessionId)
        return null
      },
    })
    await service.create({ objective: '远端任务', kind: 'feature' }, 's-remote')
    expect(seen).toEqual(['s-remote'])
  })

  it('names no capability when no contributor is configured', async () => {
    // Plan mode must not assume a capability exists: the default is the plain
    // template, not "spec is on".
    const service = createPlanService(workspace())
    const result = await service.create({ objective: '加一个接口', kind: 'feature' })
    if (!result.ok || !result.plan) throw new Error(result.ok ? 'plan missing' : result.error)
    const rows = result.plan.todos.map((todo) => todo.scaffoldStep)
    expect(rows).toEqual([
      'clarify-scope',
      'blast-radius',
      'write-plan',
      'implement',
      'test-verify',
      'docs-sync',
    ])
  })

  it('never inserts a deep row the template already carries', async () => {
    const rows = await steps(null, 'deep')
    expect(rows.filter((row) => row === 'blast-radius')).toHaveLength(1)
    expect(rows).toEqual([
      'clarify-scope',
      'blast-radius',
      'write-plan',
      'implement',
      'observability',
      'test-verify',
      'rollback',
      'docs-sync',
    ])
  })

  it('still adds all three deep rows to the contributed spec template', async () => {
    const rows = await steps(SPEC_PLAN_STEPS, 'deep')
    expect(rows).toContain('blast-radius')
    expect(rows).toContain('observability')
    expect(rows).toContain('rollback')
    // Every deep row stays inside its stage.
    const stages = rows.map((row) => {
      if (
        row === 'blast-radius' ||
        ['specify', 'clarify', 'spec-plan', 'spec-tasks', 'spec-analyze'].includes(row)
      )
        return 'locate'
      if (row === 'observability' || row === 'spec-implement') return 'implement'
      return 'verify'
    })
    const order = ['locate', 'implement', 'verify']
    for (let i = 1; i < stages.length; i += 1) {
      expect(order.indexOf(stages[i]!)).toBeGreaterThanOrEqual(order.indexOf(stages[i - 1]!))
    }
  })

  it('keeps quick at three steps regardless of capabilities', async () => {
    expect(await steps(null, 'quick')).toEqual(['frame', 'change', 'verify'])
    expect(await steps(SPEC_PLAN_STEPS, 'quick')).toEqual(['frame', 'change', 'verify'])
  })
})

describe('concurrent edits', () => {
  it('keeps both changes when the desktop route and a model tool call overlap', async () => {
    // Both callers read the plan, await the disk, then write. Without the
    // per-session queue the second write starts from the pre-first base and
    // silently drops the other change — a completed todo flipping back is the
    // visible symptom.
    const service = createPlanService(workspace())
    const created = await service.create({ objective: '并发写', kind: 'feature' }, 's1')
    if (!created.ok || !created.plan) throw new Error('plan missing')
    const first = created.plan.todos[0]!.id

    const [added, closed] = await Promise.all([
      service.addTodo({ title: '模型补的一项' }, 's1'),
      service.updateTodo({ todoId: first, status: 'completed' }, 's1'),
    ])
    expect(added.ok).toBe(true)
    expect(closed.ok).toBe(true)

    const after = await service.read('s1')
    expect(after!.todos.some((todo) => todo.title === '模型补的一项')).toBe(true)
    expect(after!.todos.find((todo) => todo.id === first)!.status).toBe('completed')
  })

  it('does not serialize different sessions against each other', async () => {
    const service = createPlanService(workspace())
    await service.create({ objective: 'a', kind: 'feature' }, 'a')
    await service.create({ objective: 'b', kind: 'feature' }, 'b')
    const [a, b] = await Promise.all([
      service.addTodo({ title: 'a-1' }, 'a'),
      service.addTodo({ title: 'b-1' }, 'b'),
    ])
    expect(a.ok && b.ok).toBe(true)
    expect((await service.read('a'))!.todos.some((todo) => todo.title === 'a-1')).toBe(true)
    expect((await service.read('b'))!.todos.some((todo) => todo.title === 'b-1')).toBe(true)
  })

  it('preserves concurrent updates across separate PlanService instances via lockfile', async () => {
    const root = workspace()
    const serviceA = createPlanService(root)
    const serviceB = createPlanService(root)
    const created = await serviceA.create({ objective: '跨实例并发写', kind: 'feature' }, 's-x')
    if (!created.ok || !created.plan) throw new Error('plan missing')
    const first = created.plan.todos[0]!.id

    const [addedA, updatedB, addedB] = await Promise.all([
      serviceA.addTodo({ title: '实例 A 新增' }, 's-x'),
      serviceB.updateTodo({ todoId: first, status: 'completed' }, 's-x'),
      serviceB.addTodo({ title: '实例 B 新增' }, 's-x'),
    ])
    expect(addedA.ok).toBe(true)
    expect(updatedB.ok).toBe(true)
    expect(addedB.ok).toBe(true)

    const after = await serviceA.read('s-x')
    expect(after!.todos.some((todo) => todo.title === '实例 A 新增')).toBe(true)
    expect(after!.todos.some((todo) => todo.title === '实例 B 新增')).toBe(true)
    expect(after!.todos.find((todo) => todo.id === first)!.status).toBe('completed')
  })
})
