import { describe, expect, it, vi } from 'vitest'
import type { BdyService } from './bdy-service.js'
import { bdyTreePort } from './bdy-tree-port.js'

function setup(input: { guard?: (root: string, except?: string) => Promise<void> } = {}) {
  const switchNode = vi.fn(async (_root: string, commitId: string) => ({
    commitId,
    kind: 'native',
  }))
  const mergeApply = vi.fn(async (args: { root: string; ours: string; theirs: string }) => ({
    applied: true,
    commitId: 'm1',
    parentId: args.ours,
    branch: 'main',
    seq: 9,
    relation: 'diverged',
    conflicts: 0,
    filesChanged: 1,
  }))
  const port = bdyTreePort({
    service: { switchNode, mergeApply } as unknown as BdyService,
    configDir: '/tmp/config',
    ...(input.guard ? { assertNoLiveRuns: input.guard } : {}),
  })
  return { port, switchNode, mergeApply }
}

describe('bdyTreePort.checkout', () => {
  it('refuses before touching the worktree when another conversation is live', async () => {
    const guard = vi.fn(async () => {
      throw new Error('这个项目里有会话正在运行')
    })
    const { port, switchNode } = setup({ guard })
    await expect(port.checkout('/tmp/tree', 'n2', 's1')).rejects.toThrow('正在运行')
    expect(guard).toHaveBeenCalledWith('/tmp/tree', 's1')
    expect(switchNode).not.toHaveBeenCalled()
  })

  it('lets the calling conversation through and switches the node', async () => {
    const guard = vi.fn(async () => undefined)
    const { port, switchNode } = setup({ guard })
    const result = await port.checkout('/tmp/tree', 'n2', 's1')
    expect(guard).toHaveBeenCalledWith('/tmp/tree', 's1')
    expect(switchNode).toHaveBeenCalledWith('/tmp/tree', 'n2')
    expect(result.commitId).toBe('n2')
  })
})

describe('bdyTreePort.mergeApply', () => {
  it('refuses when another conversation is live, without merging', async () => {
    const guard = vi.fn(async () => {
      throw new Error('这个项目里有会话正在运行')
    })
    const { port, mergeApply } = setup({ guard })
    await expect(
      port.mergeApply({ root: '/tmp/tree', sessionId: 's1', ours: 'n1', theirs: 'n2' }),
    ).rejects.toThrow('正在运行')
    expect(guard).toHaveBeenCalledWith('/tmp/tree', 's1')
    expect(mergeApply).not.toHaveBeenCalled()
  })

  it('lets the caller merge its own change', async () => {
    const guard = vi.fn(async () => undefined)
    const { port, mergeApply } = setup({ guard })
    const result = await port.mergeApply({
      root: '/tmp/tree',
      sessionId: 's1',
      ours: 'n1',
      theirs: 'n2',
    })
    expect(guard).toHaveBeenCalledWith('/tmp/tree', 's1')
    expect(mergeApply).toHaveBeenCalled()
    expect(result.applied).toBe(true)
  })
})
