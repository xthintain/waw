import { describe, expect, it } from 'vitest'
import {
  appendUiThinking,
  appendUiToken,
  appendUiToolCall,
  finishUiTool,
  textFromUiBlocks,
} from '../src/business/ui-message-blocks'

describe('ui-message-blocks', () => {
  it('token 与 tool 交错，text 仅含纯文本', () => {
    let blocks = appendUiToken([], '前文')
    blocks = appendUiToolCall(blocks, 'c1', 'shell::exec', { command: 'misc::echo' })
    blocks = appendUiToken(blocks, '后文')
    blocks = finishUiTool(blocks, 'c1', {
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
    })
    expect(blocks.map((b) => b.kind)).toEqual(['text', 'tool', 'text'])
    expect(textFromUiBlocks(blocks)).toBe('前文后文')
    if (blocks[1]?.kind === 'tool') {
      expect(blocks[1].run.status).toBe('success')
    }
  })

  it('thinking 独立块；正文 token 到来时关闭思考', () => {
    let blocks = appendUiThinking([], '先想')
    blocks = appendUiThinking(blocks, '一下')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ kind: 'thinking', text: '先想一下', status: 'streaming' })
    blocks = appendUiToken(blocks, '回答')
    expect(blocks.map((b) => b.kind)).toEqual(['thinking', 'text'])
    expect(blocks[0]).toMatchObject({ kind: 'thinking', status: 'done', text: '先想一下' })
    expect(textFromUiBlocks(blocks)).toBe('回答')
  })
})
