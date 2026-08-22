import { describe, expect, it } from 'vitest'
import {
  activeStreamingThinking,
  appendAssistantThinking,
  appendAssistantToken,
  appendAssistantToolCall,
  assistantBlocksFromSession,
  finishAssistantTool,
  finishRunningTools,
  parseLegacyAssistantText,
  textFromBlocks,
} from '../src/lib/assistant-blocks'

describe('assistant-blocks', () => {
  it('token 与 tool 按顺序交错', () => {
    let blocks = appendAssistantToken([], '前文')
    blocks = appendAssistantToolCall(blocks, 'c1', 'shell_exec', { command: 'echo' })
    blocks = appendAssistantToken(blocks, '后文')
    expect(blocks.map((b) => b.kind)).toEqual(['text', 'tool', 'text'])
    expect(textFromBlocks(blocks)).toBe('前文后文')
  })

  it('thinking 与正文交错；streaming 可识别', () => {
    let blocks = appendAssistantThinking([], '推理')
    expect(activeStreamingThinking(blocks)?.text).toBe('推理')
    blocks = appendAssistantToken(blocks, '结论')
    expect(blocks.map((b) => b.kind)).toEqual(['thinking', 'text'])
    expect(blocks[0]).toMatchObject({ kind: 'thinking', status: 'done' })
    expect(activeStreamingThinking(blocks)).toBeUndefined()
    expect(textFromBlocks(blocks)).toBe('结论')
  })

  it('finishAssistantTool 更新对应卡片', () => {
    let blocks = appendAssistantToolCall([], 'c1', 'shell_exec', {})
    blocks = finishAssistantTool(blocks, 'c1', {
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
    })
    expect(blocks[0]?.kind).toBe('tool')
    if (blocks[0]?.kind === 'tool') {
      expect(blocks[0].run.status).toBe('success')
    }
  })

  it('parseLegacyAssistantText 从 🔧 行还原工具卡片', () => {
    const blocks = parseLegacyAssistantText(
      '先说\n🔧 shell_exec({"description":"查输出","command":"echo hi"})\n→ exit 0 · hi',
    )
    expect(blocks.map((b) => b.kind)).toEqual(['text', 'tool'])
    expect(textFromBlocks(blocks)).toBe('先说')
    if (blocks[1]?.kind === 'tool') {
      expect(blocks[1].run.tool).toBe('shell_exec')
      expect(blocks[1].run.status).toBe('success')
    }
  })

  it('assistantBlocksFromSession 优先 blocks 字段', () => {
    const blocks = assistantBlocksFromSession({
      role: 'assistant',
      text: '纯文本',
      blocks: [
        { kind: 'text', text: 'A' },
        {
          kind: 'tool',
          run: {
            callId: 'c1',
            tool: 'shell_exec',
            args: {},
            status: 'success',
            startedAt: 1,
            finishedAt: 2,
            result: { content: [{ type: 'text', text: 'ok' }] },
          },
        },
      ],
    })
    expect(blocks?.map((b) => b.kind)).toEqual(['text', 'tool'])
  })
})

describe('finishRunningTools 收尾运行中工具卡', () => {
  it('把仍 running 的工具块标记为已中断（error）', () => {
    const blocks = appendAssistantToolCall([], 'c1', 'shell_exec', { command: 'sleep 9' })
    expect(blocks[0]?.kind).toBe('tool')
    if (blocks[0]?.kind === 'tool') {
      expect(blocks[0].run.status).toBe('running')
    }
    const closed = finishRunningTools(blocks)
    expect(closed[0]?.kind).toBe('tool')
    if (closed[0]?.kind === 'tool') {
      expect(closed[0].run.status).toBe('error')
      expect(closed[0].run.finishedAt).toBeTypeOf('number')
    }
  })

  it('不影响已完成/思考块', () => {
    let blocks = appendAssistantToken([], '前文')
    blocks = appendAssistantToolCall(blocks, 'c1', 'shell_exec', {})
    blocks = finishAssistantTool(blocks, 'c1', {
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
    })
    const out = finishRunningTools(blocks)
    expect(out[0]?.kind).toBe('text')
    if (out[1]?.kind === 'tool') {
      expect(out[1].run.status).toBe('success')
    }
  })
})
