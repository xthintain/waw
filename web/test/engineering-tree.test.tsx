// 工程树纯前端 mock 版测试：decorateNodes 装饰 + mock tree-api 本地闭环（快照新增节点）。
import { beforeEach, describe, expect, it } from 'vitest'

import { decorateNodes } from '../src/components/engineering-tree/EngineeringTreePage'

// 清理 localStorage，保证 seed 每次稳定
beforeEach(() => {
  localStorage.clear()
})

describe('EngineeringTreePage（纯前端 mock）', () => {
  it('decorateNodes 归一化 parentId 与时间标签', () => {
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

  it('mock treeApi 首次 list 返回种子节点', async () => {
    const { treeApi } = await import('../src/services/tree-api')
    const res = await treeApi.list('/workspaces/demo-project')
    expect(res.nodes.length).toBeGreaterThanOrEqual(3)
    expect(res.nodes[0]?.branch).toBe('main')
  })

  it('mock treeApi.snapshot 新增节点并成为当前 checkout', async () => {
    const { treeApi } = await import('../src/services/tree-api')
    const before = (await treeApi.list('/workspaces/demo-project')).nodes.length
    const created = await treeApi.snapshot('/workspaces/demo-project', '测试快照', true)
    const after = (await treeApi.list('/workspaces/demo-project')).nodes
    expect(after.length).toBe(before + 1)
    expect(after[after.length - 1]?.commitId).toBe(created.commitId)
    expect(created.seq).toBe(after.length)
    const checkout = await treeApi.currentCheckout()
    expect(checkout).toBe(created.commitId)
  })

  it('mock treeApi.switchTo 更新 checkout 并持久化', async () => {
    const { treeApi } = await import('../src/services/tree-api')
    const res = await treeApi.list('/workspaces/demo-project')
    const target = res.nodes[0]!
    await treeApi.switchTo(target.commitId)
    expect(await treeApi.currentCheckout()).toBe(target.commitId)
  })
})
