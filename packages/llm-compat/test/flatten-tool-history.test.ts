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
  it('新用户回合：历史 tool_calls 不进协议槽，结果挂 user', () => {
    const out = prepareMessagesForWire([
      { role: 'user', content: '先读文件' },
      { role: 'assistant', tool_calls: [echoCall('c1', '{"text":"a"}')] },
      { role: 'tool', tool_call_id: 'c1', content: 'a-ok' },
      { role: 'assistant', content: '读完了' },
      { role: 'user', content: '继续' },
    ])
    expect(out.every((m) => m.role !== 'tool')).toBe(true)
    expect(out.some((m) => m.role === 'assistant' && m.tool_calls?.length)).toBe(false)
    expect(out.map((m) => m.role)).toEqual(['user', 'user', 'assistant', 'user'])
    const archived = out[1]
    expect(archived).toMatchObject({ role: 'user' })
    if (archived.role === 'user') {
      expect(archived.content).toContain('name: misc::echo')
      expect(archived.content).toContain('a-ok')
      expect(archived.content).toContain('非当前调用')
    }
    expect(out.some((m) => m.role === 'assistant' && m.content?.includes('已完成工具'))).toBe(false)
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
      content: '再点一下',
      tool_calls: [{ id: 'cur' }],
    })
    expect(protocol[1]).toMatchObject({ role: 'tool', tool_call_id: 'cur', content: 'cur-result' })
    const archived = out.find((m) => m.role === 'user' && m.content.includes('old-result'))
    expect(archived).toBeTruthy()
    expect(out.filter((m) => m.role === 'assistant' && m.tool_calls?.length)).toHaveLength(1)
  })

  it('最后不是 tool 结果：未回结果的 tool_calls 不进协议槽', () => {
    const out = prepareMessagesForWire([
      { role: 'user', content: 'run' },
      { role: 'assistant', tool_calls: [echoCall('pending')] },
    ])
    expect(out.every((m) => m.role !== 'tool')).toBe(true)
    expect(out.some((m) => m.role === 'assistant' && m.tool_calls?.length)).toBe(false)
    const archived = out.find((m) => m.role === 'user' && m.content.includes('无返回'))
    expect(archived).toBeTruthy()
    expect(out.some((m) => m.role === 'assistant' && m.content?.includes('已完成工具'))).toBe(false)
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
      content: '先做两个',
      tool_calls: [{ id: 'b' }],
    })
    expect(out[out.length - 1]).toMatchObject({ role: 'tool', tool_call_id: 'b', content: '2' })
    const archived = out.find((m) => m.role === 'user' && m.content.includes('"n":1'))
    expect(archived).toBeTruthy()
    expect(
      out.some((m) => m.role === 'assistant' && m.tool_calls?.some((tc) => tc.id === 'a')),
    ).toBe(false)
  })
})
