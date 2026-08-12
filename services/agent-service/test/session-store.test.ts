// SessionStore 单测：创建、按用户列举、跨用户隔离、获取不存在。
import { describe, expect, it } from 'vitest'
import { InMemorySessionStore } from '../src/business/session-store'

describe('InMemorySessionStore', () => {
  it('创建并按用户列举', async () => {
    const store = new InMemorySessionStore()
    const s1 = await store.create('u1', '第一个')
    const s2 = await store.create('u1', '第二个')
    const s3 = await store.create('u2', '他人')
    expect((await store.list('u1')).map((s) => s.id).sort()).toEqual([s1.id, s2.id].sort())
    expect((await store.list('u2')).map((s) => s.id)).toEqual([s3.id])
  })

  it('跨用户隔离：u1 不能取 u2 的会话', async () => {
    const store = new InMemorySessionStore()
    const s = await store.create('u2')
    expect(await store.get('u1', s.id)).toBeUndefined()
    expect(await store.get('u2', s.id)).toBeDefined()
  })

  it('获取不存在的会话返回 undefined', async () => {
    const store = new InMemorySessionStore()
    expect(await store.get('u1', 'nope')).toBeUndefined()
  })

  it('归档后默认列表不可见；可恢复；删除与清空活跃', async () => {
    const store = new InMemorySessionStore()
    const a = await store.create('u1', 'A')
    const b = await store.create('u1', 'B')
    await store.archive('u1', a.id)
    expect((await store.list('u1')).map((s) => s.id)).toEqual([b.id])
    expect((await store.list('u1', { includeArchived: true })).map((s) => s.id).sort()).toEqual(
      [a.id, b.id].sort(),
    )
    const restored = await store.unarchive('u1', a.id)
    expect(restored?.archived).toBe(false)
    expect((await store.list('u1')).map((s) => s.id).sort()).toEqual([a.id, b.id].sort())
    await store.archive('u1', a.id)
    await store.delete('u1', b.id)
    expect(await store.list('u1')).toEqual([])
    const c = await store.create('u1', 'C')
    expect(await store.clearActive('u1')).toEqual([c.id])
    expect((await store.list('u1', { includeArchived: true })).map((s) => s.id)).toEqual([a.id])
  })
})
