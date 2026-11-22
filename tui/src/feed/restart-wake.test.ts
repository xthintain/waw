import { describe, expect, it } from 'vitest'
import type { LlmMessage } from '@waw/llm-compat'
import { findDanglingToolCall } from './restart-wake.js'

const call = (id: string, name: string) => ({
  id,
  type: 'function' as const,
  function: { name, arguments: '{}' },
})

describe('findDanglingToolCall', () => {
  it('finds the call the dead host never answered', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: 'restart the host' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [call('c1', 'host::restart')],
      },
    ]
    expect(findDanglingToolCall(messages)).toEqual({ id: 'c1', name: 'host::restart' })
  })

  it('reports the LAST unanswered call of a parallel batch', () => {
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        content: '',
        tool_calls: [call('a', 'fs::read_file'), call('b', 'host::restart')],
      },
      { role: 'tool', tool_call_id: 'a', content: 'file body' },
    ]
    expect(findDanglingToolCall(messages)).toEqual({ id: 'b', name: 'host::restart' })
  })

  it('returns null when every call has a result', () => {
    const messages: LlmMessage[] = [
      { role: 'assistant', content: '', tool_calls: [call('a', 'host::restart')] },
      { role: 'tool', tool_call_id: 'a', content: 'done' },
    ]
    expect(findDanglingToolCall(messages)).toBeNull()
  })

  it('ignores a call from an older, finished turn', () => {
    const messages: LlmMessage[] = [
      { role: 'assistant', content: '', tool_calls: [call('old', 'shell::exec')] },
      { role: 'tool', tool_call_id: 'old', content: 'ok' },
      { role: 'assistant', content: 'all done' },
      { role: 'user', content: 'again' },
      { role: 'assistant', content: '', tool_calls: [call('new', 'host::restart')] },
    ]
    expect(findDanglingToolCall(messages)).toEqual({ id: 'new', name: 'host::restart' })
  })

  it('keeps the call even when its name was dropped', () => {
    // Stored JSONL from an older build can lack `function`; the id is what the
    // protocol needs, so the name stays optional.
    const messages = [
      { role: 'assistant', content: '', tool_calls: [{ id: 'c9' }] },
    ] as unknown as LlmMessage[]
    expect(findDanglingToolCall(messages)).toEqual({ id: 'c9' })
  })
})
