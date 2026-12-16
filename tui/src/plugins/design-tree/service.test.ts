import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BundledNested } from '../../plugin/bundled.js'
import { BUILTIN_TEMPLATES } from '../workflow/builtin-templates.js'
import { WorkflowRuns } from '../workflow/runs.js'
import { createDesignService, type DesignVerifier, type DesignVerifierOutcome } from './service.js'
import { featureFingerprint, nextNode, nodeById } from './tree.js'
import { readDesignTree, writeDesignTree } from './store.js'
import { INTEGRATE_SYSTEM } from './run/prompt.js'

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

/** Walk every node through start → complete → confirm (tree order is fine). */
async function confirmAll(service: ReturnType<typeof createDesignService>) {
  const tree = await service.read('s1')
  if (!tree) throw new Error('tree missing')
  for (const node of tree.nodes) {
    await service.startNode(node.id, 's1')
    await service.completeNode({ nodeId: node.id }, 's1')
    await service.confirmNodes([node.id], 's1')
  }
}

/** A verifier that passes whatever scope it is given and records that scope. */
function scopeVerifier(scopes: string[][]): DesignVerifier {
  return {
    start: async (tree, _sessionId, scope) => {
      const features = scope?.features ?? []
      scopes.push(features.map((feature) => feature.id))
      return {
        ok: true,
        runId: `run-${scopes.length}`,
        result: Promise.resolve({
          ok: true,
          checked: features.length,
          issues: [],
          features: Object.fromEntries(
            features.map((feature) => [
              feature.id,
              {
                fingerprint: featureFingerprint(tree, feature.id),
                ok: true,
                checkedAt: new Date().toISOString(),
              },
            ]),
          ),
        }),
      }
    },
  }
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

  it('rejects a non-atomic leaf tag in verify structural checks and keeps carried features', async () => {
    const scopes: string[][] = []
    const verifier = scopeVerifier(scopes)
    const start = vi.spyOn(verifier, 'start')
    const service = createDesignService(root, undefined, verifier)
    const { featureId, capId } = await seeded(service)
    await confirmAll(service)
    const first = await service.verify('s1')
    expect(first.ok).toBe(true)
    expect(start).toHaveBeenCalledTimes(1)
    const priorRecord = first.tree?.verification?.features?.[featureId]
    expect(priorRecord?.ok).toBe(true)

    const nonAtomic =
      '## 概述\n- 交付一\n- 交付二\n\n## 机制\n- 决定：说明\n\n## 验收\n- 单测\n- 集成'
    await service.updateNode({ nodeId: capId, tag: nonAtomic }, 's1')
    await service.startNode(capId, 's1')
    await service.completeNode({ nodeId: capId }, 's1')
    await service.confirmNodes([capId], 's1')
    const beforeRevision = (await service.read('s1'))?.revision

    const failed = await service.verify('s1')
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('结构检查未通过')
    expect(
      failed.issues?.some((issue) => issue.code === 'tag_not_atomic' && issue.nodeId === capId),
    ).toBe(true)
    expect(start).toHaveBeenCalledTimes(1)
    const reread = await service.read('s1')
    expect(reread?.verification?.status).toBe('failed')
    expect(reread?.verification?.endedAt).toBeTruthy()
    expect(reread?.verification?.checked).toBe(0)
    expect(reread?.verification?.revision).toBe(reread?.revision)
    expect(reread?.revision).toBe(beforeRevision)
    expect(reread?.verification?.features?.[featureId]).toEqual(priorRecord)

    const atomic = '## 概述\n表单校验\n\n## 机制\n- 决定：说明\n\n## 验收\n单测覆盖三种失败'
    await service.updateNode({ nodeId: capId, tag: atomic }, 's1')
    await service.startNode(capId, 's1')
    await service.completeNode({ nodeId: capId }, 's1')
    await service.confirmNodes([capId], 's1')
    const passed = await service.verify('s1')
    expect(passed.ok).toBe(true)
    expect(scopes[1]).toEqual([featureId])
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
      const confirmed = await service.confirmNodes([id], 's1')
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
    expect(tree?.verification?.endedAt).toBeTruthy()
    expect(tree?.verification?.revision).toBe(tree?.revision)
    expect((await service.close('done', 's1')).ok).toBe(true)
  })

  it('resets a confirmed node when its plan is edited (user changed their mind)', async () => {
    const service = createDesignService(root)
    const { moduleId, featureId, capId } = await seeded(service)
    for (const id of [moduleId, featureId, capId]) {
      await service.startNode(id, 's1')
      await service.completeNode({ nodeId: id }, 's1')
      await service.confirmNodes([id], 's1')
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
      await service.confirmNodes([id], 's1')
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
    // A system note for the model, not a verdict shown in the panel.
    expect(reread?.verification?.issues[0]?.code).toBe('interrupted')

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
      await service.confirmNodes([id], 's1')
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
  it('rolls interrupted execution nodes back to pending, persists once and emits once', async () => {
    const onChange = vi.fn()
    const service = createDesignService(root, onChange)
    const { featureId, capId } = await seeded(service)
    const extra = await service.addNode(
      { parentId: featureId, kind: 'capability', title: '已确认能力', tag: '已完成' },
      's1',
    )
    const doneId = extra.tree?.nodes.find((node) => node.title === '已确认能力')?.id
    if (!doneId) throw new Error('done id missing')
    const tree = await readDesignTree(root, 's1')
    if (!tree) throw new Error('tree missing')
    await writeDesignTree(root, {
      ...tree,
      nodes: tree.nodes.map((node) => {
        if (node.id === capId) return { ...node, status: 'in_progress' as const }
        if (node.id === doneId) return { ...node, status: 'done' as const }
        return node
      }),
      execution: {
        id: 'run-dead',
        status: 'running',
        phase: 'implementing',
        startedAt: '2026-01-01T00:00:00.000Z',
        maxConcurrent: 3,
        entries: [
          { nodeId: capId, state: 'running', dependsOn: [], attempts: 1 },
          { nodeId: doneId, state: 'implemented', dependsOn: [], attempts: 1 },
        ],
      },
    })
    onChange.mockClear()
    const reread = await service.read('s1')
    expect(reread?.execution?.status).toBe('interrupted')
    expect(reread ? nodeById(reread, capId)?.status : undefined).toBe('pending')
    expect(reread ? nodeById(reread, capId)?.note : undefined).toBe('运行被中断')
    expect(reread ? nodeById(reread, doneId)?.status : undefined).toBe('done')
    expect(reread ? nextNode(reread)?.id : undefined).toBe(capId)
    expect(onChange).toHaveBeenCalledTimes(1)
    const onDisk = await readDesignTree(root, 's1')
    expect(onDisk?.execution?.status).toBe('interrupted')
    expect(onDisk ? nodeById(onDisk, capId)?.status : undefined).toBe('pending')
    // Already normalized on disk: a second read neither rewrites nor re-emits.
    await service.read('s1')
    expect(onChange).toHaveBeenCalledTimes(1)
    const started = await service.startNode(capId, 's1')
    expect(started.ok).toBe(true)
  })

  it('returns soft atomicity warnings on add and update without rejecting', async () => {
    const service = createDesignService(root)
    const { featureId } = await seeded(service)
    const nonAtomic =
      '## 概述\n- 交付一\n- 交付二\n\n## 机制\n- 决定：说明\n\n## 验收\n- 单测\n- 集成'
    const added = await service.addNode(
      { parentId: featureId, kind: 'capability', title: '多交付', tag: nonAtomic },
      's1',
    )
    expect(added.ok).toBe(true)
    expect(added.atomicityWarnings?.map((issue) => issue.code)).toEqual(['tag_not_atomic'])
    const addedId = added.tree?.nodes.find((node) => node.title === '多交付')?.id
    if (!addedId) throw new Error('added id missing')
    const updated = await service.updateNode(
      { nodeId: addedId, tag: nonAtomic.replace('集成', '端到端') },
      's1',
    )
    expect(updated.ok).toBe(true)
    expect(updated.atomicityWarnings?.[0]?.nodeId).toBe(addedId)
  })

  it('cascades plan edits to downstream confirmed nodes in the same mutate', async () => {
    const service = createDesignService(root)
    const { featureId, capId } = await seeded(service)
    const add = async (title: string, dependsOn?: string[]): Promise<string> => {
      const result = await service.addNode(
        {
          parentId: featureId,
          kind: 'capability',
          title,
          tag: 'tag',
          ...(dependsOn ? { dependsOn } : {}),
        },
        's1',
      )
      if (!result.ok) throw new Error(result.error)
      const id = result.tree?.nodes.find((node) => node.title === title)?.id
      if (!id) throw new Error('missing id')
      return id
    }
    const direct = await add('直接下游', [capId])
    const transitive = await add('传递下游', [direct])
    const unrelated = await add('无关分支')
    const skipped = await add('跳过分支', [capId])
    const tree = await readDesignTree(root, 's1')
    if (!tree) throw new Error('tree missing')
    const statuses: Record<string, 'done' | 'awaiting_confirmation' | 'skipped'> = {
      [capId]: 'done',
      [direct]: 'done',
      [transitive]: 'awaiting_confirmation',
      [unrelated]: 'done',
      [skipped]: 'skipped',
    }
    await writeDesignTree(root, {
      ...tree,
      nodes: tree.nodes.map((node) =>
        statuses[node.id] ? { ...node, status: statuses[node.id]! } : node,
      ),
    })
    const before = (await service.read('s1'))!
    const updated = await service.updateNode({ nodeId: capId, tag: '新计划' }, 's1')
    expect(updated.ok).toBe(true)
    expect(updated.tree?.revision).toBe(before.revision + 1)
    expect(updated.cascaded?.map((row) => row.id).sort()).toEqual([direct, transitive].sort())
    const after = updated.tree
    if (!after) throw new Error('tree missing')
    expect(nodeById(after, capId)?.status).toBe('pending')
    expect(nodeById(after, direct)?.status).toBe('pending')
    expect(nodeById(after, transitive)?.status).toBe('pending')
    expect(nodeById(after, transitive)?.note).toContain('上游「表单校验」变更')
    expect(nodeById(after, unrelated)?.status).toBe('done')
    expect(nodeById(after, skipped)?.status).toBe('skipped')
  })
})

const integrationOk = {
  ok: true,
  text: '{"ok":true,"command":"pnpm test","summary":"接线完成，测试通过","rounds":1}',
}
const implementOk = { ok: true, text: '{"ok":true,"summary":"实现完成","files":["src/a.ts"]}' }

const successNested: BundledNested = async (input) =>
  input.system === INTEGRATE_SYSTEM ? integrationOk : implementOk

function gatedNested(): { nested: BundledNested; release: () => void } {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const nested: BundledNested = async (input, signal) => {
    if (input.system === INTEGRATE_SYSTEM) return integrationOk
    await new Promise<void>((resolve) => {
      const done = (): void => {
        signal.removeEventListener('abort', done)
        resolve()
      }
      signal.addEventListener('abort', done, { once: true })
      void gate.then(done)
    })
    return implementOk
  }
  return { nested, release: () => release() }
}

/**
 * The real registry, wired exactly as the workflow plugin wires it.
 *
 * The execution tests are integration tests on purpose: the design service now
 * owns no scheduling, so a fake port would test a copy of AgentDag instead of
 * the engine that actually runs the template.
 */
function createTestRuns(nested: BundledNested): WorkflowRuns {
  return new WorkflowRuns({
    nested,
    callTool: async () => ({ content: [] }),
    emitStatus: () => undefined,
    getTemplate: async (id) => BUILTIN_TEMPLATES.find((template) => template.id === id) ?? null,
    wake: () => ({ ok: true }),
  })
}

function createTestService(
  nested: BundledNested,
  verifier?: DesignVerifier,
): ReturnType<typeof createDesignService> {
  const runs = createTestRuns(nested)
  return createDesignService(root, undefined, verifier, () => runs)
}

async function waitForStatus(
  service: ReturnType<typeof createDesignService>,
  status: string,
): Promise<void> {
  await vi.waitFor(async () => {
    const tree = await service.read('s1')
    expect(tree?.execution?.status).toBe(status)
  })
}

describe('design service execution', () => {
  it('waits for the whole run and maps implemented leaves to awaiting_confirmation', async () => {
    const service = createTestService(successNested)
    const { capId } = await seeded(service)
    const result = await service.startExecution({ wait: true, testCommand: 'pnpm test' }, 's1')
    expect(result.ok).toBe(true)
    const tree = result.tree
    expect(tree?.execution?.status).toBe('passed')
    expect(tree?.execution?.test?.command).toBe('pnpm test')
    expect(tree ? nodeById(tree, capId)?.status : undefined).toBe('awaiting_confirmation')
    expect(tree?.currentNodeId).toBeUndefined()
  })

  it('lets the model confirm a finished node while a run is live', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let implementations = 0
    const nested: BundledNested = async (input, signal) => {
      if (input.system === INTEGRATE_SYSTEM) return integrationOk
      implementations += 1
      // The first unit completes and becomes awaiting_confirmation while the
      // second keeps the run alive. That is the state a model may confirm in.
      if (implementations > 1) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            signal.removeEventListener('abort', done)
            resolve()
          }
          signal.addEventListener('abort', done, { once: true })
          void gate.then(done)
        })
      }
      return implementOk
    }
    const service = createTestService(nested)
    const { capId, featureId } = await seeded(service)
    const second = await service.addNode(
      { parentId: featureId, kind: 'capability', title: '错误提示', tag: '错误文案' },
      's1',
    )
    expect(second.ok).toBe(true)
    const started = await service.startExecution({ maxConcurrent: 1 }, 's1')
    expect(started.ok).toBe(true)
    await vi.waitFor(async () => {
      const tree = await service.read('s1')
      expect(tree?.execution?.status).toBe('running')
      expect(tree ? nodeById(tree, capId)?.status : undefined).toBe('awaiting_confirmation')
    })

    const confirmed = await service.confirmNodes([capId], 's1')
    expect(confirmed.ok).toBe(true)
    const confirmedTree = confirmed.tree
    expect(confirmedTree ? nodeById(confirmedTree, capId)?.status : undefined).toBe('done')

    release()
    await waitForStatus(service, 'passed')
    const finished = await service.read('s1')
    expect(finished ? nodeById(finished, capId)?.status : undefined).toBe('done')
  })

  it('refuses design mutations while the run is live and allows them after cancel', async () => {
    const { nested, release } = gatedNested()
    const service = createTestService(nested)
    const { featureId, capId } = await seeded(service)
    const started = await service.startExecution({}, 's1')
    expect(started.ok).toBe(true)
    await waitForStatus(service, 'running')

    const add = await service.addNode(
      { parentId: featureId, kind: 'capability', title: '另一个', tag: 'tag' },
      's1',
    )
    expect(add.ok).toBe(false)
    expect(add.error).toContain('并行实现运行中')

    const update = await service.updateNode({ nodeId: capId, tag: '改计划' }, 's1')
    expect(update.ok).toBe(false)
    expect(update.error).toContain('并行实现运行中')

    const startedNode = await service.startNode(capId, 's1')
    expect(startedNode.ok).toBe(false)
    const verify = await service.verify('s1')
    expect(verify.ok).toBe(false)
    expect(verify.error).toContain('并行实现正在运行')

    const second = await service.startExecution({}, 's1')
    expect(second.ok).toBe(false)
    expect(second.error).toContain('已在运行')

    const cancelled = await service.cancelExecution('s1')
    expect(cancelled.ok).toBe(true)
    await waitForStatus(service, 'cancelled')
    const stopped = await service.read('s1')
    expect(stopped ? nodeById(stopped, capId)?.status : undefined).toBe('pending')

    release()
    const after = await service.addNode(
      { parentId: featureId, kind: 'capability', title: '另一个', tag: 'tag' },
      's1',
    )
    expect(after.ok).toBe(true)
  })

  it('reads an execution left running by a dead process as interrupted', async () => {
    const service = createTestService(successNested)
    const { capId } = await seeded(service)
    const tree = await readDesignTree(root, 's1')
    if (!tree) throw new Error('tree missing')
    await writeDesignTree(root, {
      ...tree,
      execution: {
        id: 'run-dead',
        status: 'running',
        phase: 'implementing',
        startedAt: '2026-01-01T00:00:00.000Z',
        maxConcurrent: 3,
        entries: [{ nodeId: capId, state: 'running', dependsOn: [], attempts: 1 }],
      },
    })

    const reread = await service.read('s1')
    expect(reread?.execution?.status).toBe('interrupted')
    expect(reread?.execution?.phase).toBeUndefined()
    expect(reread?.execution?.error).toContain('被中断')
    expect(reread?.execution?.entries[0]).toMatchObject({
      state: 'failed',
      note: '运行被中断',
    })
  })

  it('refuses to start without a tree, a workflow module or executable leaves', async () => {
    const bare = createDesignService(root)
    expect((await bare.startExecution({}, 's1')).error).toContain('还没有执行树')

    const noWorkflow = createDesignService(root)
    await seeded(noWorkflow)
    const refused = await noWorkflow.startExecution({}, 's1')
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain('workflow 模块未开启')

    const empty = createTestService(successNested)
    await empty.open({ title: '空树' }, 's2')
    const module = await empty.addNode({ kind: 'module', title: 'M', tag: 't' }, 's2')
    expect(module.ok).toBe(true)
    const noLeaves = await empty.startExecution({}, 's2')
    expect(noLeaves.ok).toBe(false)
    expect(noLeaves.error).toContain('没有可执行')
  })

  it('refuses to start on a tree that is no longer active', async () => {
    const service = createTestService(successNested)
    await seeded(service)
    const stored = await readDesignTree(root, 's1')
    if (!stored) throw new Error('tree missing')
    await writeDesignTree(root, { ...stored, status: 'done' })
    const finished = await service.startExecution({}, 's1')
    expect(finished.ok).toBe(false)
    expect(finished.error).toContain('已结束')
  })

  it('refuses to start while a verification workflow is running', async () => {
    let release: (value: { ok: boolean; checked: number; issues: never[] }) => void = () => {}
    const verifier: DesignVerifier = {
      start: async () => ({
        ok: true,
        runId: 'run-v',
        result: new Promise((resolve) => {
          release = resolve
        }),
      }),
    }
    const service = createTestService(successNested, verifier)
    const { moduleId, featureId, capId } = await seeded(service)
    for (const id of [moduleId, featureId, capId]) {
      await service.startNode(id, 's1')
      await service.completeNode({ nodeId: id }, 's1')
      await service.confirmNodes([id], 's1')
    }
    const verification = service.verify('s1')
    await vi.waitFor(async () => {
      expect((await service.read('s1'))?.verification?.status).toBe('running')
    })
    const refused = await service.startExecution({}, 's1')
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain('完整性验证正在运行')

    release({ ok: true, checked: 1, issues: [] })
    await verification
  })

  it('re-verifies only the feature whose subtree changed', async () => {
    const scopes: string[][] = []
    const service = createDesignService(root, undefined, scopeVerifier(scopes))
    const { moduleId, featureId } = await seeded(service)
    const second = await service.addNode(
      { parentId: moduleId, kind: 'feature', title: '退出', tag: '清理会话' },
      's1',
    )
    const secondId = second.tree?.nodes.find((node) => node.title === '退出')?.id
    if (!secondId) throw new Error('second feature id missing')
    await service.addNode(
      { parentId: secondId, kind: 'capability', title: '删除 token', tag: '清 cookie' },
      's1',
    )
    await confirmAll(service)

    expect((await service.verify('s1')).ok).toBe(true)
    expect(scopes[0]).toEqual([featureId, secondId])

    // Editing the plan sends the node back to pending; confirm it again.
    await service.updateNode({ nodeId: secondId, tag: '清理会话与 token' }, 's1')
    await service.startNode(secondId, 's1')
    await service.completeNode({ nodeId: secondId }, 's1')
    await service.confirmNodes([secondId], 's1')
    expect((await service.verify('s1')).ok).toBe(true)
    expect(scopes[1]).toEqual([secondId])
  })

  it('re-stamps a pass without a model call when nothing changed', async () => {
    const scopes: string[][] = []
    const service = createDesignService(root, undefined, scopeVerifier(scopes))
    await seeded(service)
    await confirmAll(service)

    expect((await service.verify('s1')).ok).toBe(true)
    const again = await service.verify('s1')
    expect(again.ok).toBe(true)
    expect(scopes).toHaveLength(1)
    expect(again.tree?.verification?.scope).toEqual([])
    expect(again.tree?.verification?.checked).toBe(1)
    expect(again.tree?.verification?.endedAt).toBeTruthy()
  })

  it('records endedAt on a failed verification verdict', async () => {
    const verifier: DesignVerifier = {
      start: async (_tree, _sessionId, scope) => ({
        ok: true,
        runId: 'run-fail',
        result: Promise.resolve({
          ok: false,
          checked: 1,
          issues: [
            {
              nodeId: scope?.features[0]?.id ?? '',
              code: 'not_implemented',
              message: '未实现',
            },
          ],
        }),
      }),
    }
    const service = createDesignService(root, undefined, verifier)
    await seeded(service)
    await confirmAll(service)
    const failed = await service.verify('s1')
    expect(failed.ok).toBe(false)
    expect(failed.tree?.verification?.status).toBe('failed')
    expect(failed.tree?.verification?.endedAt).toBeTruthy()
  })

  it('locks the tree while verification runs', async () => {
    let release: (value: DesignVerifierOutcome) => void = () => {}
    const verifier: DesignVerifier = {
      start: async () => ({
        ok: true,
        runId: 'run-lock',
        result: new Promise((resolve) => {
          release = resolve
        }),
      }),
    }
    const service = createDesignService(root, undefined, verifier)
    const { capId } = await seeded(service)
    await confirmAll(service)

    const verification = service.verify('s1')
    await vi.waitFor(async () => {
      expect((await service.read('s1'))?.verification?.status).toBe('running')
    })
    const edit = await service.updateNode({ nodeId: capId, tag: '改一下' }, 's1')
    expect(edit.ok).toBe(false)
    expect(edit.error).toContain('验证运行中')
    const closed = await service.close('done', 's1')
    expect(closed.ok).toBe(false)

    release({ ok: true, checked: 1, issues: [] })
    expect((await verification).ok).toBe(true)
  })

  it('refuses non-atomic leaves before starting a run and allows explicit override', async () => {
    const service = createTestService(successNested)
    const { capId } = await seeded(service)
    const nonAtomic =
      '## 概述\n- 交付一\n- 交付二\n\n## 机制\n- 决定：说明\n\n## 验收\n- 单测\n- 集成'
    expect((await service.updateNode({ nodeId: capId, tag: nonAtomic }, 's1')).ok).toBe(true)
    const refused = await service.startExecution({}, 's1')
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain('不是原子计划')
    expect(refused.issues?.map((issue) => issue.code)).toEqual(['tag_not_atomic'])
    expect((await service.read('s1'))?.execution).toBeUndefined()

    const allowed = await service.startExecution(
      { wait: true, allowNonAtomic: true, testCommand: 'pnpm test' },
      's1',
    )
    expect(allowed.ok).toBe(true)
    expect(allowed.atomicityWarnings?.[0]?.code).toBe('tag_not_atomic')
    expect(allowed.tree?.execution?.status).toBe('passed')
  })

  it('serializes landing conflicts and records them in the execution snapshot', async () => {
    const service = createTestService(successNested)
    const { featureId, capId } = await seeded(service)
    const atomic = (path: string): string =>
      `## 概述\n一件交付\n\n## 机制\n- 决定：说明\n\n## 架构\n- \`${path}\`\n\n## 验收\n单测通过`
    expect(
      (await service.updateNode({ nodeId: capId, tag: atomic('src/shared.ts') }, 's1')).ok,
    ).toBe(true)
    const second = await service.addNode(
      {
        parentId: featureId,
        kind: 'capability',
        title: '另一交付',
        tag: atomic('src/shared.ts'),
      },
      's1',
    )
    const secondId = second.tree?.nodes.find((node) => node.title === '另一交付')?.id
    if (!secondId) throw new Error('second id missing')

    const result = await service.startExecution({ wait: true }, 's1')
    expect(result.ok).toBe(true)
    const conflicts = result.tree?.execution?.conflicts ?? []
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.paths).toEqual(['src/shared.ts'])
    expect(conflicts[0]?.serialized).toEqual({ nodeId: secondId, dependsOn: capId })
  })
})
