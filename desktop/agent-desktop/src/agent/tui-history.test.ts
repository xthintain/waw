/**
 * History replay must rebuild the same tool cards the live stream built — the
 * two-beat card included: the reasoning the kernel stamped on the block has to
 * survive the run→done merge.
 */
import { describe, expect, it } from 'vitest'
import { messagesFromTuiBlocks } from './tui-history'

describe('messagesFromTuiBlocks — reasoning beat', () => {
  it('keeps the kernel-stamped reasoning on the merged card', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'thinking', text: '先看 store，再改卡片。' },
      {
        kind: 'tool',
        name: 'fs::write_file',
        status: 'run',
        intent: '写入',
        thinking: '先看 store，再改卡片。',
        thinkingMs: 2400,
      },
      {
        kind: 'tool',
        name: 'fs::write_file',
        status: 'done',
        output: 'ok',
        thinking: '先看 store，再改卡片。',
        thinkingMs: 2400,
      },
    ])
    const tools = messages.flatMap((m) => m.tools)
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({
      status: 'done',
      thinking: '先看 store，再改卡片。',
      thinkingMs: 2400,
    })
  })

  it('opens a card without a beat when the block carried none', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'tool', name: 'fs::read_file', status: 'done', intent: '读文件', output: 'x' },
    ])
    expect(messages[0]?.tools[0]?.thinking).toBeUndefined()
  })
})
