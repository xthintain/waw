import { describe, expect, it } from 'vitest'
import { ActionQueue } from './action-queue.js'

describe('ActionQueue', () => {
  it('pushes and batches consecutive messages in order on dequeue', () => {
    const q = new ActionQueue()
    expect(q.push('a')).toBe(1)
    expect(q.push('b')).toBe(2)
    expect(q.push('c')).toBe(3)
    expect(q.length).toBe(3)
    // dequeue drains the whole batch, preserving order.
    expect(q.dequeue()).toEqual([{ text: 'a' }, { text: 'b' }, { text: 'c' }])
    expect(q.length).toBe(0)
    expect(q.hasMore()).toBe(false)
  })

  it('dequeue on an empty queue returns an empty array', () => {
    const q = new ActionQueue()
    expect(q.dequeue()).toEqual([])
    expect(q.hasMore()).toBe(false)
  })

  it('clear resets items and the sequence counter', () => {
    const q = new ActionQueue()
    q.push('a')
    q.clear()
    expect(q.length).toBe(0)
    expect(q.push('b')).toBe(1) // seq restarts at 1
  })
})
