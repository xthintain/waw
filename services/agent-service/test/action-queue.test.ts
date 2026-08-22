import { describe, expect, it } from 'vitest'
import { ActionQueue } from '../src/shared/action-queue'

describe('ActionQueue 运行动作队列', () => {
  it('工具调用先入队，dequeue 按序取单个 tool', () => {
    const q = new ActionQueue()
    q.pushTool({ tool: 'shell::exec', args: { command: 'a' }, callId: 'c1' })
    q.pushTool({ tool: 'web::fetch', args: { url: 'x' }, callId: 'c2' })
    const d1 = q.dequeue()
    expect(d1).toEqual({
      kind: 'tool',
      action: { kind: 'tool', tool: 'shell::exec', args: { command: 'a' }, callId: 'c1' },
    })
    const d2 = q.dequeue()
    expect(d2 && d2.kind === 'tool').toBe(true)
    expect(q.dequeue()).toBeNull()
  })

  it('用户消息入队：dequeue 批量取走连续 user', () => {
    const q = new ActionQueue()
    q.pushTool({ tool: 'shell::exec', args: {}, callId: 'c1' })
    const seq1 = q.pushUser('P1 先处理甲')
    const seq2 = q.pushUser('乙也要')
    expect(seq1).toBe(1)
    expect(seq2).toBe(2)
    // 队首是 tool
    expect(q.dequeue()!.kind).toBe('tool')
    // 剩下连续 user，批量取走
    const d = q.dequeue()
    expect(d && d.kind === 'user').toBe(true)
    if (d && d.kind === 'user') {
      expect(d.actions).toHaveLength(2)
      expect(d.actions[0]!.text).toBe('P1 先处理甲')
      expect(d.actions[1]!.text).toBe('乙也要')
    }
    expect(q.dequeue()).toBeNull()
  })

  it('用户消息插在工具间：按序消费', () => {
    const q = new ActionQueue()
    q.pushTool({ tool: 'a', args: {}, callId: '1' })
    q.pushUser('插队')
    q.pushTool({ tool: 'b', args: {}, callId: '2' })
    expect(q.dequeue()!.kind).toBe('tool') // a
    expect(q.dequeue()!.kind).toBe('user') // 插队（合并）
    expect(q.dequeue()!.kind).toBe('tool') // b
  })

  it('对话结束 clear 清空', () => {
    const q = new ActionQueue()
    q.pushTool({ tool: 'a', args: {}, callId: '1' })
    q.pushUser('x')
    q.clear()
    expect(q.length).toBe(0)
    expect(q.dequeue()).toBeNull()
  })
})
