import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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

async function steps(specEnabled: boolean, weight?: 'quick' | 'standard' | 'deep') {
  const service = createPlanService(workspace(), undefined, { specEnabled: () => specEnabled })
  const result = await service.create({
    objective: '新增一个只读接口',
    kind: 'feature',
    ...(weight ? { weight } : {}),
  })
  if (!result.ok || !result.plan) throw new Error(result.ok ? 'plan missing' : result.error)
  return result.plan.todos.map((todo) => todo.scaffoldStep)
}

describe('plan templates and capabilities', () => {
  it('uses the spec workflow when the spec module is on', async () => {
    expect(await steps(true)).toEqual([
      'specify',
      'clarify',
      'spec-plan',
      'spec-tasks',
      'spec-analyze',
      'spec-implement',
      'spec-verify',
    ])
  })

  it('falls back to the plain feature template when spec is off', async () => {
    const rows = await steps(false)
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

  it('tells specEnabled which conversation the plan belongs to', async () => {
    // The plugin answers "spec on?" with a remote-workspace check, so the
    // callback must receive the session rather than assume the active one.
    const seen: Array<string | undefined> = []
    const service = createPlanService(workspace(), undefined, {
      specEnabled: (sessionId) => {
        seen.push(sessionId)
        return false
      },
    })
    await service.create({ objective: '远端任务', kind: 'feature' }, 's-remote')
    expect(seen).toEqual(['s-remote'])
  })

  it('never inserts a deep row the template already carries', async () => {
    const rows = await steps(false, 'deep')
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

  it('still adds all three deep rows to the spec template', async () => {
    const rows = await steps(true, 'deep')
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
    expect(await steps(false, 'quick')).toEqual(['frame', 'change', 'verify'])
    expect(await steps(true, 'quick')).toEqual(['frame', 'change', 'verify'])
  })
})
