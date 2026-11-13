import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listGoals, readGoal, writeGoal, type Goal } from './store.js'

const roots: string[] = []
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-goal-store-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function sampleGoal(): Goal {
  return {
    objective: 'ship the thing',
    status: 'active',
    startedAt: '2026-11-09T00:00:00.000Z',
    updatedAt: '2026-11-09T00:00:00.000Z',
    tokensUsed: 0,
    timeUsedSeconds: 0,
    iterationCount: 0,
    pursuitPhase: 'audit',
  }
}

describe('goal store durability', () => {
  it('writes through a temp file and reads the session back', async () => {
    const root = workspace()
    await writeGoal(root, sampleGoal(), 'sess-1')
    const names = readdirSync(join(root, '.waw', 'goals'))
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(names.filter((name) => name.endsWith('.json'))).toEqual(['sess-1.json'])
    expect((await readGoal(root, 'sess-1'))?.objective).toBe('ship the thing')
  })

  it('lists live goals and skips cleared ones', async () => {
    const root = workspace()
    await writeGoal(root, sampleGoal(), 'sess-1')
    await writeGoal(root, { ...sampleGoal(), status: 'cleared' }, 'sess-2')
    const rows = await listGoals(root)
    expect(rows.map((row) => row.sessionId)).toEqual(['sess-1'])
  })

  it('quarantines a file it cannot parse', async () => {
    const root = workspace()
    const dir = join(root, '.waw', 'goals')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'sess-1.json'), '{ not json', 'utf8')

    expect(await readGoal(root, 'sess-1')).toBeNull()
    const names = readdirSync(dir)
    expect(names.some((name) => name.startsWith('sess-1.json.corrupt-'))).toBe(true)
    expect(names).not.toContain('sess-1.json')
  })
})
