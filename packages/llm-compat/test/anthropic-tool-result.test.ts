import { describe, expect, it } from 'vitest'
import { buildAnthropicBody } from '../src/wire/anthropic-messages'
import type { LlmMessage } from '../src/types'

describe('buildAnthropicBody tool_result', () => {
  it('同一轮多个 tool 结果合并为单条 user（多 tool_result block）', () => {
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

    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    const toolUser = out[2]!
    expect(Array.isArray(toolUser.content)).toBe(true)
    const blocks = toolUser.content as Array<{ type: string; tool_use_id: string }>
    expect(blocks).toHaveLength(2)
    expect(blocks.every((b) => b.type === 'tool_result')).toBe(true)
    expect(blocks.map((b) => b.tool_use_id)).toEqual(['call_1', 'call_2'])
  })

  it('缺少 tool_call_id 时直接抛错（不做兜底）', () => {
    const messages = [
      { role: 'user', content: 'x' },
      { role: 'tool', content: 'oops' } as LlmMessage,
    ]
    expect(() => buildAnthropicBody('m', 0.2, messages)).toThrow(/tool_call_id/)
  })
})
