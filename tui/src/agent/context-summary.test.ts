import { describe, expect, it } from 'vitest'
import type { LlmMessage } from '@waw/llm-compat'
import {
  applyModelSummary,
  buildCompressionPrompt,
  compressContextExtractively,
  isSummaryMessage,
  MAX_COMPRESS_TOKENS,
  modelCompressContext,
  safeRecentStart,
  SUMMARY_MARKER,
} from './context-summary.js'
import { estimateMessageTokens } from './context.js'
import type { LlmProvider } from './llm.js'

function tool(i: number, body: string): LlmMessage {
  return { role: 'tool', tool_call_id: `t${i}`, content: body }
}

describe('context-summary', () => {
  it('counts images and assistant tool_calls', () => {
    const messages: LlmMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image_url', image_url: { url: 'x'.repeat(100_000) } },
        ],
      },
      {
        role: 'assistant',
        content: 'ok',
        tool_calls: [{ id: 'c1', function: { name: 'fs', arguments: '{"path":"a"}' } }],
      },
    ]
    // The image is capped at 24k chars; the tool-call JSON is counted too.
    expect(estimateMessageTokens(messages)).toBeGreaterThan(6_000)
    expect(estimateMessageTokens(messages)).toBeLessThan(7_000)
  })

  it('builds a prompt with the priority guide and the 10k cap', () => {
    const prompt = buildCompressionPrompt([
      { role: 'user', content: 'keep this goal' },
      tool(1, 'very long output'),
    ])
    expect(prompt).toContain('优先级')
    expect(prompt).toContain(String(MAX_COMPRESS_TOKENS))
    expect(prompt).toContain('keep this goal')
    expect(prompt).toContain('very long output')
  })

  it('collects a model summary and truncates at 10k tokens', async () => {
    const huge = 'x'.repeat(MAX_COMPRESS_TOKENS * 4 + 100)
    const llm: LlmProvider = {
      async *stream() {
        yield { type: 'text', text: huge }
      },
    }
    const result = await modelCompressContext(llm, [{ role: 'user', content: 'old' }])
    expect(result.compressed).toBe(true)
    expect(result.summary.length).toBeLessThanOrEqual(MAX_COMPRESS_TOKENS * 4 + 20)
    expect(result.summary).toContain('[摘要截断]')
  })

  it('reports an empty model answer as not compressed', async () => {
    const llm: LlmProvider = {
      async *stream() {
        yield { type: 'text', text: '   ' }
      },
    }
    const result = await modelCompressContext(llm, [{ role: 'user', content: 'old' }])
    expect(result.compressed).toBe(false)
  })

  it('never starts the recent suffix on a tool message', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: 'u1' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c1', function: { name: 'x', arguments: '{}' } }],
      },
      tool(1, 'r1'),
      tool(2, 'r2'),
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'answer' },
    ]
    const start = safeRecentStart(messages, 2)
    expect(messages[start]?.role).not.toBe('tool')
  })

  it('folds older messages into a summary and keeps recent', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      tool(1, 'x'.repeat(400)),
      tool(2, 'y'.repeat(400)),
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
    ]
    const before = estimateMessageTokens(messages)
    const report = compressContextExtractively(messages, {
      thresholdTokens: 10,
      contextLimitTokens: 300,
      hardLimit: true,
    })
    expect(report).not.toBeNull()
    expect(estimateMessageTokens(messages)).toBeLessThan(before)
    expect(isSummaryMessage(messages[0]!)).toBe(true)
    expect((messages[0] as { content: string }).content.startsWith(SUMMARY_MARKER)).toBe(true)
  })

  it('applies a completed model summary and keeps a legal suffix', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      tool(1, 'x'.repeat(200)),
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
    ]
    const before = estimateMessageTokens(messages)
    const report = applyModelSummary(messages, 'model summary', {
      recentStart: 2,
      contextLimitTokens: 200,
      hardLimit: true,
    })
    expect(report).not.toBeNull()
    expect(estimateMessageTokens(messages)).toBeLessThan(before)
    expect(isSummaryMessage(messages[0]!)).toBe(true)
  })
})
