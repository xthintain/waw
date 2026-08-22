import { describe, expect, it } from 'vitest'
import type { SessionMessage } from '@waw/shared-types'
import {
  prepareUiMessagesForWire,
  sliceUiMessagesBefore,
  slimUiMessagesForWire,
} from '../src/business/session/slim-ui-messages'

function msg(id: string, role: 'user' | 'assistant' = 'user'): SessionMessage {
  return { id, role, text: id, createdAt: new Date().toISOString() }
}

describe('slim-ui-messages', () => {
  it('窗口只取最近 N 条并标记 hasMoreOlder', () => {
    const all = Array.from({ length: 100 }, (_, i) => msg(`m${i}`))
    const r = prepareUiMessagesForWire(all, { limit: 60 })
    expect(r.totalCount).toBe(100)
    expect(r.hasMoreOlder).toBe(true)
    expect(r.messages).toHaveLength(60)
    expect(r.messages[0]?.id).toBe('m40')
    expect(r.messages.at(-1)?.id).toBe('m99')
  })

  it('截断过长工具结果并标 truncated', () => {
    const long = 'x'.repeat(5000)
    const all: SessionMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        text: 'ok',
        createdAt: new Date().toISOString(),
        blocks: [
          {
            kind: 'tool',
            run: {
              callId: 'c1',
              tool: 'shell::exec',
              args: {},
              status: 'success',
              startedAt: 1,
              result: { content: [{ type: 'text', text: long }] },
            },
          },
        ],
      },
    ]
    const slim = slimUiMessagesForWire(all, 100)
    const run = slim[0]?.blocks?.[0]
    expect(run?.kind).toBe('tool')
    if (run?.kind !== 'tool') throw new Error('expected tool')
    expect(run.run.truncated).toBe(true)
    const text = run.run.result?.content[0]
    expect(text?.type).toBe('text')
    if (text?.type !== 'text') throw new Error('expected text')
    expect(text.text.length).toBeLessThan(200)
    expect(text.text).toContain('truncated')
  })

  it('before 锚点取更早一页', () => {
    const all = Array.from({ length: 10 }, (_, i) => msg(`m${i}`))
    const page = sliceUiMessagesBefore(all, 'm7', 3)
    expect(page.messages.map((m) => m.id)).toEqual(['m4', 'm5', 'm6'])
    expect(page.hasMoreOlder).toBe(true)
  })
})
