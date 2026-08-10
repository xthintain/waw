// SessionStore 单测：创建、按用户列举、跨用户隔离、获取不存在。
import { describe, expect, it } from 'vitest'
import { InMemorySessionStore } from '../src/business/session-store'

describe('InMemorySessionStore', () => {
  it('创建并按用户列举', () => {
    const store = new InMemorySessionStore()
    const s1 = store.create('u1', '第一个')
    const s2 = store.create('u1', '第二个')
    const s3 = store.create('u2', '他人')
    expect(store.list('u1').map((s) => s.id)).toEqual([s1.id, s2.id])
    expect(store.list('u2').map((s) => s.id)).toEqual([s3.id])
  })

  it('跨用户隔离：u1 不能取 u2 的会话', () => {
    const store = new InMemorySessionStore()
    const s = store.create('u2')
    expect(store.get('u1', s.id)).toBeUndefined()
    expect(store.get('u2', s.id)).toBeDefined()
  })

  it('获取不存在的会话返回 undefined', () => {
    const store = new InMemorySessionStore()
    expect(store.get('u1', 'nope')).toBeUndefined()
  })
})
