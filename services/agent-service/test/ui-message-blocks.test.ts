import { describe, expect, it } from 'vitest'
import {
  appendUiThinking,
  appendUiToken,
  appendUiToolCall,
  finalizeUiBlocks,
  finishUiTool,
  retractUiBlocks,
  textFromUiBlocks,
} from '../src/business/ui-message-blocks'
import { sanitizeUiBlocks } from '../src/business/tool-output-sanitize'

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

describe('retractUiBlocks 撤掉重试前的半截输出', () => {
  it('按字符数从末尾回撤正文与思考，保留更早的内容', () => {
    let blocks = appendUiToken([], '上一轮')
    blocks = appendUiThinking(blocks, '先想')
    blocks = appendUiToken(blocks, '半截答案')
    const out = retractUiBlocks(blocks, { text: 2, thinking: 1 })
    expect(textFromUiBlocks(out)).toBe('上一轮半截')
    expect(out.filter((b) => b.kind === 'thinking')).toEqual([
      expect.objectContaining({ kind: 'thinking', text: '先' }),
    ])
  })

  it('整块撤完时移除该块', () => {
    let blocks = appendUiToken([], '完成')
    blocks = appendUiToken(blocks, '失败')
    const out = retractUiBlocks(blocks, { text: 2 })
    expect(textFromUiBlocks(out)).toBe('完成')
  })
})

describe('finalizeUiBlocks 收尾运行中工具块', () => {
  it('把仍 running 的工具块标记为 error（落盘不再显示运行中）', () => {
    const blocks = appendUiToolCall([], 'c1', 'shell::exec', { command: 'sleep 9' })
    expect(blocks[0]?.kind).toBe('tool')
    if (blocks[0]?.kind === 'tool') {
      expect(blocks[0].run.status).toBe('running')
    }
    const finalized = finalizeUiBlocks(blocks)
    expect(finalized[0]?.kind).toBe('tool')
    if (finalized[0]?.kind === 'tool') {
      expect(finalized[0].run.status).toBe('error')
      expect(finalized[0].run.finishedAt).toBeTypeOf('number')
    }
  })

  it('不影响已完成的工具块', () => {
    let blocks = appendUiToolCall([], 'c1', 'shell::exec', {})
    blocks = finishUiTool(blocks, 'c1', { content: [{ type: 'text', text: 'ok' }], isError: false })
    const out = finalizeUiBlocks(blocks)
    if (out[0]?.kind === 'tool') {
      expect(out[0].run.status).toBe('success')
    }
  })
})

describe('纯空白 thinking 分片不成块', () => {
  it('只有换行的分片不新开思考块', () => {
    let blocks = appendUiThinking([], '\n\n')
    expect(blocks).toHaveLength(0)
    blocks = appendUiThinking(blocks, '   ')
    expect(blocks).toHaveLength(0)
  })

  it('已有内容块时，后续空白分片只追加不新开块', () => {
    let blocks = appendUiThinking([], '先想一步')
    blocks = appendUiThinking(blocks, '\n\n')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ kind: 'thinking', text: '先想一步\n\n' })
  })

  it('清洗阶段丢弃纯空白思考块，保留有内容块', () => {
    const cleaned = sanitizeUiBlocks([
      { kind: 'thinking', id: 't1', text: '\n\n', status: 'done', startedAt: 1 },
      { kind: 'thinking', id: 't2', text: '有内容', status: 'done', startedAt: 1 },
    ])
    expect(cleaned).toHaveLength(1)
    expect(cleaned[0]).toMatchObject({ kind: 'thinking', text: '有内容' })
  })
})
