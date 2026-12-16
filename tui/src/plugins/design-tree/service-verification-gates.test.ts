import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesignTree } from '@waw/shared-types'
import {
  clearSessionWorkspaces,
  localRootFor,
  localWorkspace,
  setSessionWorkspace,
} from '../../agent/session-workspace.js'
import { featureFingerprint } from './tree.js'
import { readDesignTree, writeDesignTree } from './store.js'
import { createDesignService, type DesignVerifier, type DesignVerifierOutcome } from './service.js'
import { createWorkflowDesignVerifier, type DesignWorkflowPort } from './verification.js'

const AT = '2026-01-01T00:00:00.000Z'
let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'waw-design-gates-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function archTag(path: string): string {
  return [
    '## 概述',
    '登录校验',
    '',
    '## 机制',
    '- 校验决定：空值拒绝',
    '',
    '## 架构',
    `- \`${path}\``,
    '',
    '## 验收',
    '单测通过',
  ].join('\n')
}

async function seeded(
  service: ReturnType<typeof createDesignService>,
  path = 'src/login.ts',
): Promise<{ moduleId: string; featureId: string; capId: string }> {
  const opened = await service.open({ title: '新项目', objective: '做一个东西' }, 's1')
  if (!opened.ok) throw new Error(opened.error)
  const module = await service.addNode({ kind: 'module', title: '核心', tag: '核心能力' }, 's1')
  if (!module.ok) throw new Error(module.error)
  const moduleId = module.tree?.nodes[0]?.id
  if (!moduleId) throw new Error('module id missing')
  const feature = await service.addNode(
    { parentId: moduleId, kind: 'feature', title: '登录', tag: '账号登录' },
    's1',
  )
  if (!feature.ok) throw new Error(feature.error)
  const featureId = feature.tree?.nodes.find((node) => node.kind === 'feature')?.id
  if (!featureId) throw new Error('feature id missing')
  const capability = await service.addNode(
    { parentId: featureId, kind: 'capability', title: '表单校验', tag: archTag(path) },
    's1',
  )
  if (!capability.ok) throw new Error(capability.error)
  const capId = capability.tree?.nodes.find((node) => node.title === '表单校验')?.id
  if (!capId) throw new Error('capability id missing')
  return { moduleId, featureId, capId }
}

async function confirmAll(service: ReturnType<typeof createDesignService>): Promise<void> {
  const tree = await service.read('s1')
  if (!tree) throw new Error('tree missing')
  for (const node of tree.nodes) {
    await service.startNode(node.id, 's1')
    await service.completeNode({ nodeId: node.id }, 's1')
    await service.confirmNodes([node.id], 's1')
  }
}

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

describe('verification code digest gate', () => {
  it('re-verifies when landing-point code changes and blocks close while stale', async () => {
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'login.ts'), 'v1')
    const scopes: string[][] = []
    const service = createDesignService(root, undefined, scopeVerifier(scopes))
    const { featureId } = await seeded(service)
    await confirmAll(service)

    const first = await service.verify('s1')
    expect(first.ok).toBe(true)
    expect(first.tree?.verification?.codeDigest).toBeTruthy()
    expect(first.tree?.verification?.features?.[featureId]?.codeDigest).toBeTruthy()
    expect(scopes).toHaveLength(1)

    // Unchanged code + unchanged tree: restamped without a model call.
    expect((await service.verify('s1')).ok).toBe(true)
    expect(scopes).toHaveLength(1)

    await writeFile(join(root, 'src', 'login.ts'), 'v2')
    const afterCodeChange = await service.verify('s1')
    expect(afterCodeChange.ok).toBe(true)
    expect(scopes).toHaveLength(2)
    expect(scopes[1]).toEqual([featureId])

    await writeFile(join(root, 'src', 'login.ts'), 'v3')
    const blocked = await service.close('done', 's1')
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toContain('验证后工作区落点代码已变更')

    expect((await service.verify('s1')).ok).toBe(true)
    expect((await service.close('done', 's1')).ok).toBe(true)
  })

  it('treats an old feature record without a codeDigest as dirty once code is declared', async () => {
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'login.ts'), 'v1')
    const scopes: string[][] = []
    const service = createDesignService(root, undefined, scopeVerifier(scopes))
    const { featureId } = await seeded(service)
    await confirmAll(service)
    expect((await service.verify('s1')).ok).toBe(true)
    const tree = await readDesignTree(root, 's1')
    if (!tree?.verification?.features?.[featureId]) throw new Error('feature record missing')
    const oldRecord = { ...tree.verification.features[featureId] }
    delete oldRecord.codeDigest
    await writeDesignTree(root, {
      ...tree,
      verification: {
        ...tree.verification,
        features: { ...tree.verification.features, [featureId]: oldRecord },
      },
    })
    expect((await service.verify('s1')).ok).toBe(true)
    expect(scopes).toHaveLength(2)
  })
})

describe('integration test gate', () => {
  function failedTestTree(tree: DesignTree): DesignTree {
    return {
      ...tree,
      execution: {
        id: 'exec-1',
        status: 'failed',
        startedAt: AT,
        maxConcurrent: 1,
        entries: [],
        test: { status: 'failed', command: 'pnpm test', summary: 'red' },
      },
    }
  }

  it('blocks verify before starting the read-only agent and blocks close', async () => {
    const start = vi.fn()
    const verifier: DesignVerifier = {
      start: async () => {
        start()
        return { ok: false, error: 'should not start' }
      },
    }
    const service = createDesignService(root, undefined, verifier)
    await seeded(service)
    await confirmAll(service)
    const tree = await readDesignTree(root, 's1')
    if (!tree) throw new Error('tree missing')
    await writeDesignTree(root, failedTestTree(tree))

    const result = await service.verify('s1')
    expect(result.ok).toBe(false)
    expect(start).not.toHaveBeenCalled()
    expect(result.issues?.[0]).toMatchObject({
      nodeId: '',
      code: 'integration_test_failed',
    })
    expect(result.issues?.[0]?.message).toContain('集成测试未通过')
    expect((await service.read('s1'))?.verification?.status).toBe('failed')

    const closed = await service.close('done', 's1')
    expect(closed.ok).toBe(false)
    expect(closed.error).toContain('集成测试未通过')
  })

  it('does not block once the latest integration test passed', async () => {
    const scopes: string[][] = []
    const service = createDesignService(root, undefined, scopeVerifier(scopes))
    await seeded(service)
    await confirmAll(service)
    const tree = await readDesignTree(root, 's1')
    if (!tree) throw new Error('tree missing')
    await writeDesignTree(root, {
      ...tree,
      execution: {
        id: 'exec-2',
        status: 'passed',
        startedAt: AT,
        maxConcurrent: 1,
        entries: [],
        test: { status: 'passed', command: 'pnpm test', summary: 'green' },
      },
    })
    expect(await service.verify('s1')).toMatchObject({ ok: true })
    expect(scopes).toHaveLength(1)
    expect((await service.close('done', 's1')).ok).toBe(true)
  })
})

describe('verification cancellation', () => {
  it('cancels a running verification, unlocks the tree and discards the late verdict', async () => {
    let release: (value: DesignVerifierOutcome) => void = () => {}
    const cancel = vi.fn(() => true)
    const verifier: DesignVerifier = {
      cancel,
      start: async () => ({
        ok: true,
        runId: 'run-cancel',
        result: new Promise<DesignVerifierOutcome>((resolve) => {
          release = resolve
        }),
      }),
    }
    const service = createDesignService(root, undefined, verifier)
    const { capId } = await seeded(service)
    await confirmAll(service)

    const pending = service.verify('s1')
    await vi.waitFor(async () => {
      expect((await service.read('s1'))?.verification?.status).toBe('running')
    })

    const cancelled = await service.cancelVerification('s1')
    expect(cancelled.ok).toBe(true)
    expect(cancel).toHaveBeenCalledWith('run-cancel')
    const tree = await service.read('s1')
    expect(tree?.verification?.status).toBe('failed')
    expect(tree?.verification?.endedAt).toBeTruthy()
    expect(tree?.verification?.issues[0]).toMatchObject({ nodeId: '', code: 'interrupted' })
    expect(tree?.verification?.issues[0]?.message).toContain('完整性验证已被取消')

    // The tree lock is released immediately.
    expect((await service.updateNode({ nodeId: capId, tag: '新计划' }, 's1')).ok).toBe(true)

    release({ ok: true, checked: 1, issues: [] })
    const late = await pending
    expect(late.ok).toBe(false)
    expect(late.error).toContain('已被取消')
    const finalTree = await service.read('s1')
    expect(finalTree?.verification?.status).toBe('failed')
    expect(finalTree?.verification?.issues[0]?.message).toContain('完整性验证已被取消')

    const again = await service.cancelVerification('s1')
    expect(again.ok).toBe(false)
    expect(again.error).toBe('当前没有运行中的完整性验证')
  })
})

describe('verification session root binding', () => {
  it('reads code digests and close gate from the session-bound root', async () => {
    const boundRoot = await mkdtemp(join(tmpdir(), 'waw-design-bound-'))
    try {
      await mkdir(join(boundRoot, 'src'), { recursive: true })
      await writeFile(join(boundRoot, 'src', 'login.ts'), 'bound-v1')
      setSessionWorkspace('s1', localWorkspace(boundRoot))
      const scopes: string[][] = []
      const service = createDesignService(root, undefined, scopeVerifier(scopes), undefined, {
        resolveRoot: (sessionId) => localRootFor(sessionId, root),
      })
      await seeded(service, 'src/login.ts')
      await confirmAll(service)

      const first = await service.verify('s1')
      expect(first.ok).toBe(true)
      expect(first.tree?.verification?.codeDigest).toBeTruthy()
      expect(scopes).toHaveLength(1)

      // Unchanged bound file: no new model call.
      expect((await service.verify('s1')).ok).toBe(true)
      expect(scopes).toHaveLength(1)

      // Changing the bound file re-verifies, even though the host root never had it.
      await writeFile(join(boundRoot, 'src', 'login.ts'), 'bound-v2')
      expect((await service.verify('s1')).ok).toBe(true)
      expect(scopes).toHaveLength(2)

      // close('done') compares against the bound root's current digest too.
      await writeFile(join(boundRoot, 'src', 'login.ts'), 'bound-v3')
      const closed = await service.close('done', 's1')
      expect(closed.ok).toBe(false)
      expect(closed.error).toContain('验证后工作区落点代码已变更')
    } finally {
      clearSessionWorkspaces()
      await rm(boundRoot, { recursive: true, force: true })
    }
  })
})

describe('verification retry cancellation', () => {
  it('cancels the retry batch run and keeps the cancelled state', async () => {
    const started: string[] = []
    const cancelled: string[] = []
    const pendingWaits: Array<() => void> = []
    const port: DesignWorkflowPort = {
      start() {
        const id = `run-${started.length + 1}`
        started.push(id)
        return { id }
      },
      wait(id) {
        if (id === 'run-1') {
          return Promise.resolve({ status: 'completed', outputs: {} })
        }
        return new Promise((resolve) => {
          pendingWaits.push(() => resolve({ status: 'cancelled', outputs: {} }))
        })
      },
      cancel(id) {
        cancelled.push(id)
        return true
      },
    }
    const service = createDesignService(
      root,
      undefined,
      createWorkflowDesignVerifier(() => port),
    )
    await seeded(service)
    await confirmAll(service)

    const pending = service.verify('s1')
    await vi.waitFor(async () => {
      expect((await service.read('s1'))?.verification?.status).toBe('running')
      expect(started).toHaveLength(2)
    })

    const result = await service.cancelVerification('s1')
    expect(result.ok).toBe(true)
    expect(cancelled).toEqual(['run-1', 'run-2'])
    // The retry wait was never resolved; cancellation still settles the verify.
    expect(pendingWaits).toHaveLength(1)
    const tree = await service.read('s1')
    expect(tree?.verification?.status).toBe('failed')
    expect(tree?.verification?.issues[0]).toMatchObject({ nodeId: '', code: 'interrupted' })
    expect(tree?.verification?.endedAt).toBeTruthy()

    const late = await pending
    expect(late.ok).toBe(false)
    expect(late.error).toContain('已被取消')
    const finalTree = await service.read('s1')
    expect(finalTree?.verification?.issues[0]?.message).toContain('完整性验证已被取消')
  })
})
