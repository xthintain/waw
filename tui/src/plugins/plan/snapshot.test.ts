import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readPlan, writePlan, type Plan, type PlanStatus } from './store.js'
import { createPlanSnapshotStore, restorePlanSnapshots } from './snapshot.js'

const roots: string[] = []
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function plan(status: PlanStatus = 'active', patch: Partial<Plan> = {}): Plan {
  return {
    id: 'p1',
    sessionId: 's1',
    kind: 'feature',
    title: '计划',
    objective: '把事做完',
    status,
    planDir: '.waw/plans/p1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    todos: [
      {
        id: 't1',
        order: 1,
        title: '一',
        mustComplete: true,
        status: status === 'done' ? 'completed' : 'in_progress',
        scaffoldStep: 'implement',
        detailAnchor: '1',
      },
    ],
    ...patch,
  }
}

describe('plan snapshots ride with the conversation config', () => {
  it('saves and reads the current plan', async () => {
    const configDir = temp('waw-plan-snap-')
    const store = createPlanSnapshotStore(configDir)
    expect(await store.read('s1')).toBeNull()

    await store.save(plan(), 's1')
    expect((await store.read('s1'))?.id).toBe('p1')
  })

  it('records a cleared plan as null, so an older active copy cannot win', async () => {
    const configDir = temp('waw-plan-snap-')
    const store = createPlanSnapshotStore(configDir)
    await store.save(plan(), 's1')
    await store.save(null, 's1')
    expect(await store.read('s1')).toBeNull()
    expect(await store.active()).toEqual([])
  })

  it('offers only active plans as restore candidates', async () => {
    const configDir = temp('waw-plan-snap-')
    const store = createPlanSnapshotStore(configDir)
    await store.save(plan('active'), 's1')
    await store.save(plan('paused', { id: 'p2', sessionId: 's2' }), 's2')
    await store.save(plan('done', { id: 'p3', sessionId: 's3' }), 's3')
    expect((await store.active()).map((row) => row.sessionId)).toEqual(['s1'])
  })
})

describe('restoring snapshots into the current workspace root', () => {
  it('writes an active plan the root is missing', async () => {
    const configDir = temp('waw-plan-snap-')
    const workspace = temp('waw-plan-ws-')
    await createPlanSnapshotStore(configDir).save(plan(), 's1')

    expect(await restorePlanSnapshots(workspace, configDir)).toEqual(['s1'])
    expect((await readPlan(workspace, 's1'))?.id).toBe('p1')
    // Idempotent: the second boot has nothing left to write.
    expect(await restorePlanSnapshots(workspace, configDir)).toEqual([])
  })

  it('never overwrites the plan the root already has', async () => {
    const configDir = temp('waw-plan-snap-')
    const workspace = temp('waw-plan-ws-')
    await createPlanSnapshotStore(configDir).save(plan(), 's1')
    await writePlan(workspace, plan('active', { id: 'newer', title: 'disk wins' }))

    expect(await restorePlanSnapshots(workspace, configDir)).toEqual([])
    expect((await readPlan(workspace, 's1'))?.id).toBe('newer')
  })

  it('leaves a plan that was ended alone', async () => {
    const configDir = temp('waw-plan-snap-')
    const workspace = temp('waw-plan-ws-')
    await createPlanSnapshotStore(configDir).save(plan('done'), 's1')

    expect(await restorePlanSnapshots(workspace, configDir)).toEqual([])
    expect(await readPlan(workspace, 's1')).toBeNull()
  })

  it('survives a config dir that was never created', async () => {
    const configDir = join(temp('waw-plan-snap-'), 'missing')
    const workspace = temp('waw-plan-ws-')
    mkdirSync(workspace, { recursive: true })
    expect(await restorePlanSnapshots(workspace, configDir)).toEqual([])
  })
})
