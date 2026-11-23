import { describe, expect, it, vi } from 'vitest'
import type { BdyService } from './bdy-service.js'
import { bdyTreePort } from './bdy-tree-port.js'

function setup(input: { guard?: (root: string, except?: string) => Promise<void> } = {}) {
  const switchNode = vi.fn(async (_root: string, commitId: string) => ({
    commitId,
    kind: 'native',
  }))
  const port = bdyTreePort({
    service: { switchNode } as unknown as BdyService,
    configDir: '/tmp/config',
    ...(input.guard ? { assertNoLiveRuns: input.guard } : {}),
  })
  return { port, switchNode }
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
