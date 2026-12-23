import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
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

  it('rejects escaping, absolute, drive, UNC, and non-.waw/plans/<id> planDir values', async () => {
    const root = workspace()
    const badDirs = [
      '',
      '   ',
      '.',
      '.waw',
      '.waw/plans',
      '.waw/plans/',
      '.waw/goals',
      '.waw/goals/plan-1',
      'src',
      '.waw/plans/a/b',
      '.waw/plans/a.b',
      '.waw/plans/.',
      '.waw/plans/..',
      './.waw/plans/plan-1',
      '.waw/plans/plan\0id',
      '../outside',
      '.waw/plans/../../outside',
      join(root, '.waw', 'plans', 'abs'),
      '/abs/plan',
      '\\abs\\plan',
      'C:\\outside\\plan',
      'C:relative',
      '\\\\server\\share\\plan',
      '//server/share/plan',
    ]
    for (const planDir of badDirs) {
      const plan = samplePlan()
      plan.planDir = planDir
      await expect(writePlan(root, plan), `planDir=${JSON.stringify(planDir)}`).rejects.toThrow()
    }
    expect(existsSync(join(root, '.waw', 'plans', 'sess-1.json'))).toBe(false)
  })

  it('rejects intermediate symlinked/junctioned .waw and .waw/plans directories', async () => {
    const base = workspace()
    const root = join(base, 'ws')
    const outside = join(base, 'outside')
    mkdirSync(root, { recursive: true })
    mkdirSync(join(outside, 'plans'), { recursive: true })
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'

    symlinkSync(outside, join(root, '.waw'), linkType)
    await expect(writePlan(root, samplePlan())).rejects.toThrow()
    expect(existsSync(join(outside, 'plans', 'plan-1', 'meta.json'))).toBe(false)

    rmSync(join(root, '.waw'), { recursive: true, force: true })
    mkdirSync(join(root, '.waw'), { recursive: true })
    symlinkSync(outside, join(root, '.waw', 'plans'), linkType)
    await expect(writePlan(root, samplePlan())).rejects.toThrow()
    expect(existsSync(join(outside, 'plan-1', 'meta.json'))).toBe(false)
  })

  it('writes to caller sessionId key and leaves session file untouched on mirror failure', async () => {
    const root = workspace()
    const plan = samplePlan()
    plan.sessionId = 'other-session'
    await writePlan(root, plan, 'caller-session')
    expect(existsSync(join(root, '.waw', 'plans', 'caller-session.json'))).toBe(true)
    expect(existsSync(join(root, '.waw', 'plans', 'other-session.json'))).toBe(false)

    const sessionFile = join(root, '.waw', 'plans', 'caller-session.json')
    const originalContent = readFileSync(sessionFile, 'utf8')
    const blockerPlan = samplePlan()
    blockerPlan.planDir = '.waw/plans/blocker'
    blockerPlan.title = 'should-not-commit'
    writeFileSync(join(root, '.waw', 'plans', 'blocker'), 'not a directory', 'utf8')

    await expect(writePlan(root, blockerPlan, 'caller-session')).rejects.toThrow()
    expect(readFileSync(sessionFile, 'utf8')).toBe(originalContent)
  })

  it('supports locked readPlan quarantine without deadlocking', async () => {
    const root = workspace()
    const dir = join(root, '.waw', 'plans')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'sess-1.json'), '{ broken json', 'utf8')

    expect(await readPlan(root, 'sess-1', { locked: true })).toBeNull()
    const names = readdirSync(dir)
    expect(names.some((name) => name.startsWith('sess-1.json.corrupt-'))).toBe(true)
    expect(names).not.toContain('sess-1.json')
    expect(names.filter((name) => name.endsWith('.lock'))).toEqual([])
  })

  it('rejects symlinked/junctioned planDir targets', async () => {
    const base = workspace()
    const root = join(base, 'ws')
    const outside = join(base, 'outside')
    const insideTarget = join(root, 'real-dir')
    mkdirSync(join(root, '.waw', 'plans'), { recursive: true })
    mkdirSync(outside, { recursive: true })
    mkdirSync(insideTarget, { recursive: true })

    const linkType = process.platform === 'win32' ? 'junction' : 'dir'

    const escapeLink = join(root, '.waw', 'plans', 'escape-link')
    symlinkSync(outside, escapeLink, linkType)
    const escapePlan = samplePlan()
    escapePlan.planDir = join('.waw', 'plans', 'escape-link')
    await expect(writePlan(root, escapePlan)).rejects.toThrow()
    expect(existsSync(join(outside, 'meta.json'))).toBe(false)
    expect(existsSync(join(outside, 'todos.json'))).toBe(false)

    const internalLink = join(root, '.waw', 'plans', 'internal-link')
    symlinkSync(insideTarget, internalLink, linkType)
    const internalPlan = samplePlan()
    internalPlan.planDir = join('.waw', 'plans', 'internal-link')
    await expect(writePlan(root, internalPlan)).rejects.toThrow()
    expect(existsSync(join(insideTarget, 'meta.json'))).toBe(false)
  })
})
