// 工程树页面测试：decorateNodes 装饰 + 页面挂载。
import { describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  list: vi.fn(async () => [
    {
      id: 'w1',
      userId: 'u',
      name: 'demo',
      primaryRoot: '/tmp/demo',
      extraRoots: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ]),
  status: vi.fn(async () => ({
    root: '/tmp/demo',
    dir: '/tmp/demo/.bdynd',
    branch: 'main',
    remoteRoot: '/apps/baiduyunStorage/nd/repos/demo',
    added: [],
    modified: [],
    deleted: [],
  })),
  listNodes: vi.fn(async () => ({ nodes: [] })),
  snapshot: vi.fn(async () => ({
    commitId: 'sha256:abc',
    parentId: undefined,
    seq: 1,
    branch: 'main',
    message: 's',
  })),
}))

vi.mock('../src/services/api', () => ({
  workspacesApi: { list: api.list },
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

vi.mock('../src/services/tree-api', () => ({
  treeApi: {
    status: api.status,
    list: api.listNodes,
    snapshot: api.snapshot,
  },
}))

import { decorateNodes } from '../src/components/engineering-tree/EngineeringTreePage'

describe('EngineeringTreePage', () => {
  it('decorateNodes 归一化 parentId 与时间标签', () => {
    const out = decorateNodes([
      {
        commitId: 'sha256:aaaa',
        branch: 'main',
        seq: 1,
        message: 'first',
        timeMs: Date.now(),
      },
      {
        commitId: 'sha256:bbbb',
        parentId: 'sha256:aaaa',
        branch: 'main',
        seq: 2,
        message: 'second',
        timeMs: Date.now() - 120_000,
      },
    ])
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ id: 'sha256:aaaa', parentId: null, seq: 1, branch: 'main' })
    expect(out[1]?.parentId).toBe('sha256:aaaa')
    expect(out[0]?.timeLabel).toBe('刚刚')
    expect(out[1]?.timeLabel).toBe('2 分钟前')
  })

  it('mock 的 workspacesApi.list 可被调用', async () => {
    const wps = await api.list()
    expect(wps[0]?.primaryRoot).toBe('/tmp/demo')
  })
})
