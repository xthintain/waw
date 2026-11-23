import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts, TreePort, TreePortNode } from '../../desktop-ports/types.js'
import type { ToolContext } from '../../types.js'
import { registerDesktopTreeTools } from './tree.js'

function node(overrides: Partial<TreePortNode> & { id: string }): TreePortNode {
  return {
    branch: 'main',
    seq: 1,
    message: 'node',
    timeMs: 1,
    kind: 'native',
    ...overrides,
  }
}

function context(sessionId = 's1', workspaceRoot = '/tmp/tree'): ToolContext {
  return {
    requestId: 'r1',
    signal: new AbortController().signal,
    workspaceRoot,
    sessionId,
  }
}

function setup(overrides: Partial<TreePort> = {}) {
  const emit = vi.fn()
  const nodes = [
    node({ id: 'n1', seq: 1, message: '工程树初始化', timeMs: 10 }),
    node({ id: 'n2', seq: 2, message: '加入登录页', timeMs: 20, parentId: 'n1' }),
    node({ id: 'n3', seq: 3, message: '合并登录分支', timeMs: 30, mergeSources: ['n2'] }),
    node({ id: 'git:abc', seq: 4, message: 'git commit', timeMs: 40, kind: 'git' }),
  ]
  const tree: TreePort = {
    available: () => true,
    unavailableReason: () => '',
    isNodeTree: () => true,
    list: async () => nodes,
    status: async () => ({
      head: 'n3',
      branch: 'main',
      nodes: nodes.length,
      nativeNodes: 3,
      branches: [{ branch: 'main', nodes: 4, tip: 'git:abc' }],
    }),
    manifest: async () => ({ commitId: 'n1', manifestOid: 'm', files: [], totalBytes: 0 }),
    diff: async (_root, from, to) => ({
      from,
      to,
      files: [{ path: 'a.txt', status: 'modified', additions: 2, deletions: 1 }],
      additions: 2,
      deletions: 1,
      added: 0,
      modified: 1,
      deleted: 0,
    }),
    file: async () => ({ commitId: 'n1', path: 'a.txt', oid: 'o', size: 1, text: 'x' }),
    snapshot: async (input) => ({
      commitId: 'n4',
      seq: 4,
      branch: 'main',
      message: input.message,
      sessionId: input.sessionId,
    }),
    increment: async () => ({ imported: 1, branch: 'main', nodes: [node({ id: 'n5' })] }),
    checkout: async (_root, commitId) => ({ commitId, kind: 'native' }),
    mergePlan: async (_root, ours, theirs) => ({
      ours,
      theirs,
      baseId: 'n1',
      relation: 'diverged',
      files: [{ path: 'a.txt', status: 'modified' }],
      conflicts: 0,
      additions: 1,
      deletions: 0,
    }),
    mergeApply: async (input) => ({
      applied: true,
      commitId: 'm1',
      parentId: input.ours,
      branch: 'main',
      seq: 4,
      relation: 'diverged',
      conflicts: 0,
      filesChanged: 1,
    }),
    ...overrides,
  }
  const registry = new ToolRegistry()
  const ports = { emit } as unknown as DesktopToolPorts
  registerDesktopTreeTools(registry, ports, tree)
  const call = async (name: string, args: Record<string, unknown> = {}, ctx = context()) => {
    const handler = registry.get(name)?.handler
    if (!handler) throw new Error(`missing tool ${name}`)
    const result = await handler(args, ctx)
    const text = result.content[0]
    const raw = text && text.type === 'text' ? text.text : ''
    let parsed: unknown = null
    try {
      parsed = raw ? JSON.parse(raw) : null
    } catch {
      parsed = null
    }
    const value = (parsed ?? {}) as {
      nodes?: Array<TreePortNode & { head?: boolean }>
      branches?: Array<{ branch: string }>
      hits?: TreePortNode[]
      parentId?: string | null
      diff?: { files: Array<{ path: string }> } | null
      commitId?: string
      sessionId?: string
      relation?: string
      applied?: boolean
    }
    return { isError: result.isError === true, value, text: raw }
  }
  return { registry, tree, emit, call }
}

describe('cmd::tree tools', () => {
  it('lists native nodes with HEAD marked and hides git pointers by default', async () => {
    const { call } = setup()
    const result = await call('cmd::tree::list')
    expect(result.isError).toBe(false)
    expect((result.value.nodes ?? []).map((n) => n.id)).toEqual(['n1', 'n2', 'n3'])
    expect((result.value.nodes ?? []).find((n) => n.id === 'n3')?.head).toBe(true)
    expect(result.value.branches?.[0]?.branch).toBe('main')
  })

  it('searches by message and by #seq', async () => {
    const { call } = setup()
    const byText = await call('cmd::tree::search', { query: '登录' })
    expect((byText.value.hits ?? []).map((n) => n.id)).toEqual(['n3', 'n2'])
    const bySeq = await call('cmd::tree::search', { query: '#3' })
    expect(bySeq.value.hits?.[0]?.id).toBe('n3')
  })

  it('reviews a node against its parent and returns a manifest for a root', async () => {
    const { call } = setup()
    const reviewed = await call('cmd::tree::review', { nodeId: 'n2' })
    expect(reviewed.value.parentId).toBe('n1')
    expect(reviewed.value.diff?.files[0]?.path).toBe('a.txt')

    const root = await call('cmd::tree::review', { nodeId: 'n1' })
    expect(root.value.parentId).toBeNull()
    expect(root.value.diff).toBeNull()
  })

  it('adds a node for the calling session and announces the change', async () => {
    const { call, emit } = setup()
    const result = await call('cmd::tree::add_node', { message: '快照', parentId: 'n1' })
    expect(result.value.commitId).toBe('n4')
    expect(result.value.sessionId).toBe('s1')
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tree_changed', root: '/tmp/tree', reason: 'snapshot' }),
    )
  })

  it('asks before checkout and passes the caller session only after approval', async () => {
    const checkout = vi.fn(async (_root: string, commitId: string) => ({
      commitId,
      kind: 'native' as const,
    }))
    const { call } = setup({ checkout })
    const first = await call('cmd::tree::checkout_node', { nodeId: 'n2' })
    expect(checkout).not.toHaveBeenCalled()
    expect(first.text).toContain('__waw_tool_confirm_required__')
    expect(first.text).toContain('cmd::tree::checkout_node')

    const approved = await call(
      'cmd::tree::checkout_node',
      { nodeId: 'n2' },
      { ...context('s1'), confirmApproved: true },
    )
    expect(approved.isError).toBe(false)
    expect(checkout).toHaveBeenCalledWith('/tmp/tree', 'n2', 's1')
  })

  it('plans a merge by default and only applies with mode=apply', async () => {
    const { call, emit } = setup()
    const plan = await call('cmd::tree::merge', { theirs: 'n2' })
    expect(plan.value.relation).toBe('diverged')
    expect(emit).not.toHaveBeenCalled()

    const applied = await call('cmd::tree::merge', { theirs: 'n2', mode: 'apply' })
    expect(applied.value.applied).toBe(true)
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tree_changed', nodeId: 'm1', reason: 'merge' }),
    )
  })

  it('refuses outside a node-tree project and without a session', async () => {
    const off = setup({ isNodeTree: () => false })
    const outside = await off.call('cmd::tree::status')
    expect(outside.isError).toBe(true)
    expect(outside.text).toContain('.bdynd')

    const { call } = setup()
    const noSession = await call(
      'cmd::tree::add_node',
      { message: 'x' },
      {
        ...context(),
        sessionId: undefined,
      },
    )
    expect(noSession.isError).toBe(true)
    expect(noSession.text).toContain('会话 id')
  })
})
