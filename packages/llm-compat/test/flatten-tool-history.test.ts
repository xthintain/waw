import { describe, expect, it } from 'vitest'
import { prepareMessagesForWire } from '../src/flatten-tool-history'
import type { LlmMessage } from '../src/types'

const echoCall = (
  id: string,
  args = '{}',
): NonNullable<Extract<LlmMessage, { role: 'assistant' }>['tool_calls']>[number] => ({
  id,
  type: 'function',
  function: { name: 'misc::echo', arguments: args },
})

describe('prepareMessagesForWire', () => {
  it('新用户回合：历史 tool_calls 全部收成普通 assistant', () => {
    const out = prepareMessagesForWire([
      { role: 'user', content: '先读文件' },
      { role: 'assistant', tool_calls: [echoCall('c1', '{"text":"a"}')] },
      { role: 'tool', tool_call_id: 'c1', content: 'a-ok' },
      { role: 'assistant', content: '读完了' },
      { role: 'user', content: '继续' },
    ])
    expect(out.every((m) => m.role !== 'tool')).toBe(true)
    expect(out.some((m) => m.role === 'assistant' && m.tool_calls?.length)).toBe(false)
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant', 'user'])
    const folded = out[1]
    expect(folded).toMatchObject({ role: 'assistant' })
    if (folded.role === 'assistant') {
      expect(folded.content).toContain('已完成工具 misc::echo')
      expect(folded.content).toContain('a-ok')
      expect(folded.tool_calls).toBeUndefined()
    }
  })

  it('最后一条是 tool：只保留这最后一次执行为协议 tool_call', () => {
    const out = prepareMessagesForWire([
      { role: 'user', content: 'debug' },
      { role: 'assistant', tool_calls: [echoCall('old', '{"n":1}')] },
      { role: 'tool', tool_call_id: 'old', content: 'old-result' },
      { role: 'assistant', content: '再点一下', tool_calls: [echoCall('cur', '{"n":2}')] },
      { role: 'tool', tool_call_id: 'cur', content: 'cur-result' },
    ])
    const protocol = out.filter(
      (m) => m.role === 'tool' || (m.role === 'assistant' && m.tool_calls?.length),
    )
    expect(protocol).toHaveLength(2)
    expect(protocol[0]).toMatchObject({
      role: 'assistant',
      tool_calls: [{ id: 'cur' }],
    })
    expect(protocol[1]).toMatchObject({ role: 'tool', tool_call_id: 'cur', content: 'cur-result' })
    const folded = out.find(
      (m) => m.role === 'assistant' && !m.tool_calls?.length && m.content?.includes('old-result'),
    )
    expect(folded).toBeTruthy()
  })

  it('最后不是 tool 结果：未回结果的 tool_calls 也全部收成普通消息', () => {
    const out = prepareMessagesForWire([
      { role: 'user', content: 'run' },
      { role: 'assistant', tool_calls: [echoCall('pending')] },
    ])
    expect(out.every((m) => m.role !== 'tool')).toBe(true)
    expect(out.some((m) => m.role === 'assistant' && m.tool_calls?.length)).toBe(false)
    const folded = out[1]
    expect(folded?.role).toBe('assistant')
    if (folded?.role === 'assistant') {
      expect(folded.content).toContain('已完成工具 misc::echo')
      expect(folded.content).toContain('(无返回)')
    }
  })

  it('无 tool 历史时原样返回', () => {
    const msgs: LlmMessage[] = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]
    expect(prepareMessagesForWire(msgs)).toEqual(msgs)
  })

  it('同一条 assistant 多个 tool：只保留最后一次执行为协议 tool_call', () => {
    const out = prepareMessagesForWire([
      { role: 'user', content: 'x' },
      {
        role: 'assistant',
        content: '先做两个',
        tool_calls: [echoCall('a', '{"n":1}'), echoCall('b', '{"n":2}')],
      },
      { role: 'tool', tool_call_id: 'a', content: '1' },
      { role: 'tool', tool_call_id: 'b', content: '2' },
    ])
    expect(out.filter((m) => m.role === 'tool')).toHaveLength(1)
    expect(out.filter((m) => m.role === 'assistant' && m.tool_calls?.length)).toHaveLength(1)
    expect(out[out.length - 2]).toMatchObject({
      role: 'assistant',
      tool_calls: [{ id: 'b' }],
    })
    expect(out[out.length - 1]).toMatchObject({ role: 'tool', tool_call_id: 'b', content: '2' })
    const folded = out.find((m) => m.role === 'assistant' && !m.tool_calls?.length)
    expect(folded?.role === 'assistant' && folded.content).toContain('已完成工具 misc::echo')
    expect(folded?.role === 'assistant' && folded.content).toContain('"n":1')
    expect(
      out.some((m) => m.role === 'assistant' && m.tool_calls?.some((tc) => tc.id === 'a')),
    ).toBe(false)
  })
})
