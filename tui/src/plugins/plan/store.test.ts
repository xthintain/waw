import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readPlan, writePlan, type Plan } from './store.js'

const roots: string[] = []
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-plan-store-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function samplePlan(): Plan {
  const now = '2026-11-09T00:00:00.000Z'
  return {
    id: 'plan-1',
    sessionId: 'sess-1',
    kind: 'feature',
    weight: 'quick',
    title: 'sample',
    objective: 'sample objective',
    status: 'active',
    todos: [
      {
        id: 't1',
        order: 1,
        title: 'step',
        mustComplete: true,
        status: 'in_progress',
        scaffoldStep: 'frame',
        detailAnchor: '1-step',
        stage: 'locate',
      },
    ],
    planDir: join('.waw', 'plans', 'plan-1'),
    createdAt: now,
    updatedAt: now,
  }
}

describe('plan store durability', () => {
  it('writes through a temp file and leaves no half-written sibling', async () => {
    const root = workspace()
    await writePlan(root, samplePlan())
    const names = readdirSync(join(root, '.waw', 'plans'))
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(names.filter((name) => name.endsWith('.json'))).toEqual(['sess-1.json'])
    expect((await readPlan(root, 'sess-1'))?.id).toBe('plan-1')
  })

  it('quarantines a file it cannot parse instead of pretending there is no plan', async () => {
    const root = workspace()
    const dir = join(root, '.waw', 'plans')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'sess-1.json'), '{ this is not json', 'utf8')

    expect(await readPlan(root, 'sess-1')).toBeNull()

    const names = readdirSync(dir)
    expect(names.some((name) => name.startsWith('sess-1.json.corrupt-'))).toBe(true)
    // The bad copy is kept, not deleted: it is the evidence a human needs.
    expect(names).not.toContain('sess-1.json')
  })
})
