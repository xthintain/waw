// StreamTextCoalescer：合并连续 token / thinking 帧。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TOKEN_COALESCE_MS,
  StreamTextCoalescer,
} from '../src/business/agent-gateway/token-coalesce'

describe('StreamTextCoalescer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('时间窗内合并多条 token', () => {
    const emitted: unknown[] = []
    const c = new StreamTextCoalescer('token', TOKEN_COALESCE_MS, (e) => emitted.push(e))
    c.push({ type: 'token', text: 'a', requestId: 'r1' })
    c.push({ type: 'token', text: 'b', requestId: 'r1' })
    expect(emitted).toEqual([])
    vi.advanceTimersByTime(TOKEN_COALESCE_MS)
    expect(emitted).toEqual([{ type: 'token', text: 'ab', requestId: 'r1' }])
  })

  it('flush 立即冲刷；非 token 前应先 flush', () => {
    const emitted: unknown[] = []
    const c = new StreamTextCoalescer('token', TOKEN_COALESCE_MS, (e) => emitted.push(e))
    c.push({ type: 'token', text: 'x', requestId: 'r1' })
    c.flush()
    expect(emitted).toEqual([{ type: 'token', text: 'x', requestId: 'r1' }])
  })

  it('thinking 合并为 thinking 事件', () => {
    const emitted: unknown[] = []
    const c = new StreamTextCoalescer('thinking', TOKEN_COALESCE_MS, (e) => emitted.push(e))
    c.push({ type: 'thinking', text: '想', requestId: 'r1' })
    c.push({ type: 'thinking', text: '法', requestId: 'r1' })
    vi.advanceTimersByTime(TOKEN_COALESCE_MS)
    expect(emitted).toEqual([{ type: 'thinking', text: '想法', requestId: 'r1' }])
  })

  it('discard 丢弃缓冲且不 emit', () => {
    const emitted: unknown[] = []
    const c = new StreamTextCoalescer('token', TOKEN_COALESCE_MS, (e) => emitted.push(e))
    c.push({ type: 'token', text: 'a', requestId: 'r1' })
    c.discard()
    vi.advanceTimersByTime(TOKEN_COALESCE_MS)
    expect(emitted).toEqual([])
  })
})
