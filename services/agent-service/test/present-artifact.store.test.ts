import { afterEach, describe, expect, it } from 'vitest'
import { PresentArtifactStore } from '../src/business/tools/builtin/present-artifact.store'

function bytesArt(userId = 'u1') {
  return {
    userId,
    mime: 'image/png',
    filename: 'a.png',
    roots: ['/tmp'],
    itemKind: 'image',
    origin: 'data_url' as const,
    source: 'bytes' as const,
    body: Buffer.from('x'),
    sessionId: 's1',
    requestId: 'r1',
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

describe('PresentArtifactStore TTL', () => {
  let store: PresentArtifactStore

  afterEach(() => {
    store?.dispose()
  })

  it('等待 HITL 期间 hold，到期 hold_ttl 清掉', async () => {
    store = new PresentArtifactStore({ holdTtlMs: 40, graceTtlMs: 5_000, sweepMs: 5 })
    expect(store.put('c1', 'i1', bytesArt()).ok).toBe(true)
    expect(store.get('u1', 'c1', 'i1')).toBeTruthy()
    expect(store.inspect('c1')?.phase).toBe('hold')
    await sleep(80)
    expect(store.get('u1', 'c1', 'i1')).toBeUndefined()
  })

  it('同 callId 续写不延长 hold', async () => {
    store = new PresentArtifactStore({ holdTtlMs: 50, graceTtlMs: 5_000, sweepMs: 5 })
    store.put('c1', 'i1', bytesArt())
    await sleep(30)
    store.put('c1', 'i2', { ...bytesArt(), filename: 'b.png' })
    expect(store.inspect('c1')?.size).toBe(2)
    await sleep(40)
    expect(store.get('u1', 'c1', 'i1')).toBeUndefined()
    expect(store.get('u1', 'c1', 'i2')).toBeUndefined()
  })

  it('scheduleDrop 进入 grace，短于 hold 即清', async () => {
    store = new PresentArtifactStore({ holdTtlMs: 5_000, graceTtlMs: 40, sweepMs: 5 })
    store.put('c1', 'i1', bytesArt())
    store.scheduleDrop('c1')
    expect(store.inspect('c1')?.phase).toBe('grace')
    await sleep(80)
    expect(store.get('u1', 'c1', 'i1')).toBeUndefined()
  })

  it('工作区路径在 scheduleDrop 后仍按 hold 保留', () => {
    let t = 1_000
    store = new PresentArtifactStore({
      holdTtlMs: 200,
      graceTtlMs: 10,
      sweepMs: 60_000,
      now: () => t,
    })
    const root = '/tmp'
    store.put('c1', 'i1', {
      userId: 'u1',
      mime: 'image/png',
      filename: 'a.png',
      roots: [root],
      itemKind: 'image',
      origin: 'workspace',
      source: 'path',
      absPath: '/tmp/a.png',
      size: 1,
    })
    store.scheduleDrop('c1')
    t = 1_050
    store.sweepExpired()
    expect(store.get('u1', 'c1', 'i1')).toBeTruthy()
    t = 1_250
    store.sweepExpired()
    expect(store.get('u1', 'c1', 'i1')).toBeUndefined()
  })

  it('sweep 清过期条目', () => {
    let t = 1_000
    store = new PresentArtifactStore({
      holdTtlMs: 50,
      graceTtlMs: 10,
      sweepMs: 60_000,
      now: () => t,
    })
    store.put('c1', 'i1', bytesArt())
    expect(store.get('u1', 'c1', 'i1')).toBeTruthy()
    t = 1_080
    store.sweepExpired()
    expect(store.get('u1', 'c1', 'i1')).toBeUndefined()
  })
})
