import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDesignService, type DesignVerifier } from './service.js'
import { nodeById } from './tree.js'
import { readDesignTree, writeDesignTree } from './store.js'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'design-tree-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function seeded(service: ReturnType<typeof createDesignService>) {
  const opened = await service.open({ title: '新项目', objective: '做一个东西' }, 's1')
  if (!opened.ok) throw new Error(opened.error)
  const module = await service.addNode({ kind: 'module', title: '核心', tag: '核心能力' }, 's1')
  if (!module.ok) throw new Error(module.error)
  const moduleId = module.tree?.nodes[0]?.id
  if (!moduleId) throw new Error('module id missing')
  const feature = await service.addNode(
    { parentId: moduleId, kind: 'feature', title: '登录', tag: '账号登录；验收：能进入首页' },
    's1',
  )
  if (!feature.ok) throw new Error(feature.error)
  const featureId = feature.tree?.nodes.find((node) => node.kind === 'feature')?.id
  if (!featureId) throw new Error('feature id missing')
  const capability = await service.addNode(
    { parentId: featureId, kind: 'capability', title: '表单校验', tag: '空值/格式；验收：单测' },
    's1',
  )
  if (!capability.ok) throw new Error(capability.error)
  const capId = capability.tree?.nodes.find((node) => node.title === '表单校验')?.id
  if (!capId) throw new Error('capability id missing')
  return { moduleId, featureId, capId }
}

describe('design service', () => {
  it('persists per session and refuses a second tree', async () => {
    const service = createDesignService(root)
    await seeded(service)
    const onDisk = await readDesignTree(root, 's1')
    expect(onDisk?.title).toBe('新项目')
    expect(onDisk?.revision).toBe(3)
    const again = await service.open({ title: '另一棵' }, 's1')
    expect(again.ok).toBe(false)
    // Another session is independent.
    const other = await service.open({ title: '别的会话' }, 's2')
    expect(other.ok).toBe(true)
  })

  it('serializes concurrent mutations instead of losing one', async () => {
    const service = createDesignService(root)
    const { featureId } = await seeded(service)
    await Promise.all([
      service.addNode({ parentId: featureId, kind: 'capability', title: 'A', tag: 'a' }, 's1'),
      service.addNode({ parentId: featureId, kind: 'capability', title: 'B', tag: 'b' }, 's1'),
    ])
    const tree = await service.read('s1')
    expect(tree?.nodes.map((node) => node.title)).toEqual(expect.arrayContaining(['A', 'B']))
  })

  it('starts verification only after structural checks pass', async () => {
    const start = vi.fn()
    const verifier: DesignVerifier = {
      start: async () => {
        start()
        return { ok: false, error: 'verifier should not have been started' }
      },
    }
    const service = createDesignService(root, undefined, verifier)
    await seeded(service)
    const result = await service.verify('s1')
    expect(result.ok).toBe(false)
    expect(result.issues?.length).toBeGreaterThan(0)
    expect(start).not.toHaveBeenCalled()
    expect(result.tree?.verification?.status).toBe('failed')
  })

  it('writes running, then the workflow verdict, and gates close on it', async () => {
    let release: (value: { ok: boolean; checked: number; issues: never[] }) => void = () => {}
    const verifier: DesignVerifier = {
      start: async () => ({
        ok: true,
        runId: 'run-1',
        result: new Promise((resolve) => {
          release = resolve
        }),
      }),
    }
    const service = createDesignService(root, undefined, verifier)
    const { moduleId, featureId, capId } = await seeded(service)
    for (const id of [moduleId, featureId, capId]) {
      const started = await service.startNode(id, 's1')
      if (!started.ok) throw new Error(started.error)
      const done = await service.completeNode({ nodeId: id }, 's1')
      if (!done.ok) throw new Error(done.error)
      const confirmed = await service.confirmNode(id, 's1')
      if (!confirmed.ok) throw new Error(confirmed.error)
    }

    const pending = service.verify('s1')
    await vi.waitFor(async () => {
      const tree = await service.read('s1')
      expect(tree?.verification?.status).toBe('running')
      expect(tree?.verification?.runId).toBe('run-1')
    })
    expect((await service.close('done', 's1')).ok).toBe(false)

    release({ ok: true, checked: 1, issues: [] })
    const result = await pending
    expect(result.ok).toBe(true)
    const tree = await service.read('s1')
    expect(tree?.verification?.status).toBe('passed')
    expect(tree?.verification?.revision).toBe(tree?.revision)
    expect((await service.close('done', 's1')).ok).toBe(true)
  })

  it('resets a confirmed node when its plan is edited (user changed their mind)', async () => {
    const service = createDesignService(root)
    const { moduleId, featureId, capId } = await seeded(service)
    for (const id of [moduleId, featureId, capId]) {
      await service.startNode(id, 's1')
      await service.completeNode({ nodeId: id }, 's1')
      await service.confirmNode(id, 's1')
    }
    const updated = await service.updateNode({ nodeId: capId, tag: '改成先校验格式' }, 's1')
    expect(updated.ok).toBe(true)
    expect(updated.tree ? nodeById(updated.tree, capId)?.status : undefined).toBe('pending')
    // The tree now has unfinished work again; verification would have to rerun.
    expect((await service.close('done', 's1')).ok).toBe(false)
  })

  it('treats a verification left running by a dead process as interrupted', async () => {
    // A run lives in the workflow module's memory. A file that still says
    // `running` after a crash would otherwise block verify and close forever.
    const started = vi.fn()
    const verifier: DesignVerifier = {
      start: async () => {
        started()
        return {
          ok: true,
          runId: 'run-new',
          result: Promise.resolve({ ok: true, checked: 1, issues: [] }),
        }
      },
    }
    const service = createDesignService(root, undefined, verifier)
    const { moduleId, featureId, capId } = await seeded(service)
    for (const id of [moduleId, featureId, capId]) {
      await service.startNode(id, 's1')
      await service.completeNode({ nodeId: id }, 's1')
      await service.confirmNode(id, 's1')
    }
    const tree = await readDesignTree(root, 's1')
    if (!tree) throw new Error('tree missing')
    await writeDesignTree(root, {
      ...tree,
      verification: {
        status: 'running',
        at: '2026-01-01T00:00:00.000Z',
        revision: tree.revision,
        runId: 'run-dead',
        checked: 0,
        issues: [],
      },
    })

    const reread = await service.read('s1')
    expect(reread?.verification?.status).toBe('failed')
    expect(reread?.verification?.issues[0]?.code).toBe('no_verdict')

    const verified = await service.verify('s1')
    expect(started).toHaveBeenCalledTimes(1)
    expect(verified.ok).toBe(true)
  })

  it('marks a verification stale when the tree changes afterwards', async () => {
    const verifier: DesignVerifier = {
      start: async () => ({
        ok: true,
        runId: 'run-2',
        result: Promise.resolve({ ok: true, checked: 1, issues: [] }),
      }),
    }
    const service = createDesignService(root, undefined, verifier)
    const { moduleId, featureId, capId } = await seeded(service)
    for (const id of [moduleId, featureId, capId]) {
      await service.startNode(id, 's1')
      await service.completeNode({ nodeId: id }, 's1')
      await service.confirmNode(id, 's1')
    }
    const verified = await service.verify('s1')
    expect(verified.ok).toBe(true)

    // The user dropped a capability after the design was verified: deleting it
    // is a node change, so the passing verdict no longer covers the tree.
    const deleted = await service.deleteNode(capId, 's1')
    expect(deleted.ok).toBe(true)
    const closed = await service.close('done', 's1')
    expect(closed.ok).toBe(false)
    expect(closed.error).toContain('重新 verify')
    const reread = await service.read('s1')
    expect(reread ? nodeById(reread, capId) : undefined).toBeUndefined()
  })
})
