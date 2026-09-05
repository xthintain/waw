import { describe, expect, it } from 'vitest'
import { buildAnthropicBody } from '../src/wire/anthropic-messages'
import type { LlmMessage } from '../src/types'

describe('buildAnthropicBody tool_result', () => {
  it('同一条 assistant 多个 tool 时只把最后一次执行为 tool_use / tool_result', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: '建工作流' },
      {
        role: 'assistant',
        content: '先查节点',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'workflow_list_nodes', arguments: '{}' },
          },
          {
            id: 'call_2',
            type: 'function',
            function: { name: 'workflow_list_nodes', arguments: '{"category":"agent"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '[{"class_type":"Agent"}]' },
      { role: 'tool', tool_call_id: 'call_2', content: '[{"class_type":"Agent"}]' },
    ]

    const body = buildAnthropicBody('deepseek-v4-flash', 0.2, messages)
    expect(body).not.toHaveProperty('temperature')
    const out = body.messages as Array<{ role: string; content: unknown }>

    expect(out.map((m) => m.role)).toEqual(['user', 'user', 'assistant', 'user'])
    expect(JSON.stringify(out[1]!.content)).toContain('非当前调用')
    expect(JSON.stringify(out[1]!.content)).toContain('class_type')
    const asstBlocks = out[2]!.content as Array<{ type: string; id?: string; text?: string }>
    expect(asstBlocks.some((b) => b.type === 'text' && b.text === '先查节点')).toBe(true)
    expect(asstBlocks.filter((b) => b.type === 'tool_use').map((b) => b.id)).toEqual(['call_2'])
    const blocks = out[3]!.content as Array<{ type: string; tool_use_id: string }>
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'call_2' })
  })

  it('最后一条 tool 缺少 tool_call_id 时折成普通消息，不再走协议', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: 'x' },
      {
        role: 'assistant',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'echo', arguments: '{}' } }],
      },
      { role: 'tool', content: 'oops' } as LlmMessage,
    ]
    const body = buildAnthropicBody('m', 0.2, messages)
    const out = body.messages as Array<{ role: string; content: unknown }>
    expect(JSON.stringify(out)).not.toContain('tool_result')
  })
})
