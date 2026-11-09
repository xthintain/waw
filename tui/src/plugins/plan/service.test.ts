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
