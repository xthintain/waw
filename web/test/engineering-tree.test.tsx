import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decorateNodes } from '../src/components/engineering-tree/EngineeringTreePage'

const apiPost = vi.fn()
vi.mock('../src/services/api', () => ({
  apiPost: (...args: unknown[]) => apiPost(...args),
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

beforeEach(() => {
  apiPost.mockReset()
})

describe('EngineeringTreePage decorateNodes', () => {
  it('归一化 parentId 与时间标签', () => {
    const now = Date.now()
    const out = decorateNodes([
      { commitId: 'sha256:aaaa', branch: 'main', seq: 1, message: 'first', timeMs: now },
      {
        commitId: 'sha256:bbbb',
        parentId: 'sha256:aaaa',
        branch: 'main',
        seq: 2,
        message: 'second',
        timeMs: now - 120_000,
      },
    ])
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ id: 'sha256:aaaa', parentId: null, seq: 1, branch: 'main' })
    expect(out[1]?.parentId).toBe('sha256:aaaa')
    expect(out[0]?.timeLabel).toBe('刚刚')
    expect(out[1]?.timeLabel).toBe('2 分钟前')
  })
})

describe('treeApi HTTP', () => {
  it('list / snapshot / checkout / switch 走 /tree/*', async () => {
    const { treeApi } = await import('../src/services/tree-api')
    apiPost.mockResolvedValueOnce({
      nodes: [{ commitId: 'c1', branch: 'main', seq: 1, message: 'm', timeMs: 1 }],
    })
    const listed = await treeApi.list('/proj')
    expect(apiPost).toHaveBeenCalledWith('/tree/list', { root: '/proj' })
    expect(listed.nodes).toHaveLength(1)

    apiPost.mockResolvedValueOnce({
      commitId: 'c2',
      seq: 2,
      branch: 'main',
      message: 'n',
      forked: false,
    })
    await treeApi.snapshot('/proj', 'n', { sessionId: 's1', parentId: 'c1' })
    expect(apiPost).toHaveBeenCalledWith('/tree/snapshot', {
      root: '/proj',
      message: 'n',
      archive: undefined,
      sessionId: 's1',
      parentId: 'c1',
    })

    apiPost.mockResolvedValueOnce({ commitId: 'c2' })
    expect(await treeApi.currentCheckout('/proj')).toBe('c2')
    expect(apiPost).toHaveBeenCalledWith('/tree/checkout', { root: '/proj' })

    apiPost.mockResolvedValueOnce({ commitId: 'c1' })
    await treeApi.switchTo('/proj', 'c1', 's1')
    expect(apiPost).toHaveBeenCalledWith('/tree/switch', {
      root: '/proj',
      commitId: 'c1',
      sessionId: 's1',
    })

    apiPost.mockResolvedValueOnce({
      tokenValid: false,
      pending: 1,
      appRoot: '/apps/baiduyunStorage',
    })
    await treeApi.netdiskStatus('/proj')
    expect(apiPost).toHaveBeenCalledWith('/tree/netdisk/status', { root: '/proj' })
  })
})
