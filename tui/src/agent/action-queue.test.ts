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

  it('keeps files that land after the text was enqueued', () => {
    // The feed enqueues the text first (so the ack is honest and a fast drain
    // cannot lose it) and assigns the resolved files a moment later.
    const q = new ActionQueue()
    const { item } = q.enqueue('看这张图')
    const attachment = {
      id: 'a'.repeat(64),
      filename: 'shot.png',
      contentType: 'image/png',
      size: 12,
      path: '/tmp/shot.png',
    }
    item.attachments = [attachment]
    item.content = [{ type: 'text', text: '看这张图' }]
    expect(q.dequeue()).toEqual([
      {
        text: '看这张图',
        attachments: [attachment],
        content: [{ type: 'text', text: '看这张图' }],
      },
    ])
  })

  it('refuses to drain while files are still being resolved', () => {
    // Draining mid-resolve would answer the interjection as text only, and the
    // screenshot could never be added afterwards.
    const q = new ActionQueue()
    q.enqueue('带图的消息')
    q.beginAttach()
    expect(q.dequeue()).toEqual([])
    expect(q.hasMore()).toBe(true)
    q.endAttach()
    expect(q.hasMore()).toBe(true)
    expect(q.dequeue().map((entry) => entry.text)).toEqual(['带图的消息'])
  })

  it('clear drops a pending attach so the next run is not blocked', () => {
    const q = new ActionQueue()
    q.enqueue('x')
    q.beginAttach()
    q.clear()
    expect(q.hasMore()).toBe(false)
    expect(q.dequeue()).toEqual([])
  })
})
