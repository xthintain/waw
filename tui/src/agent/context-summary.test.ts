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
  summarizeOlderMessages,
} from './context-summary.js'
import { estimateMessageTokens, estimateTokens } from './context.js'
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

/**
 * What a compaction keeps is the whole point of compacting.
 *
 * The old rules clipped every message to its first 160/120/80 characters, kept
 * only the last 40 lines, printed tool calls as names only, and re-clipped a
 * previous summary to a single 160-char line. A coding session's substance —
 * paths, commands, branches, the error at the end of an output — lived exactly
 * in the parts those rules threw away, so the model "forgot" what it had done.
 */
describe('context-summary — what survives', () => {
  const command = {
    id: 'call-1',
    function: {
      name: 'shell::exec',
      arguments: '{"command":"git checkout -b feature/ctx-quality"}',
    },
  }

  it('shows the summarizer the tool arguments and both ends of a result', () => {
    const prompt = buildCompressionPrompt([
      { role: 'user', content: 'U1 必须用 pnpm' },
      { role: 'assistant', content: '', tool_calls: [command] },
      tool(1, 'head-line\n' + 'x'.repeat(4_000) + '\nRESULT-TAIL: port 8787 in use'),
    ])
    expect(prompt).toContain('feature/ctx-quality')
    expect(prompt).toContain('head-line')
    expect(prompt).toContain('RESULT-TAIL: port 8787 in use')
    // The elided middle is named rather than silently dropped.
    expect(prompt).toContain('省略')
    // And the summarizer is told what it must not lose.
    expect(prompt).toContain('必须原样保留')
    expect(prompt).toContain('报错原文')
  })

  it('carries a previous summary into the prompt instead of compressing it away', () => {
    const earlier = `${SUMMARY_MARKER}\n${'上一轮已经确定的历史结论。'.repeat(80)}`
    const prompt = buildCompressionPrompt([
      { role: 'user', content: earlier },
      { role: 'user', content: 'U2 新的一轮' },
    ])
    expect(prompt).toContain('上一轮压缩摘要')
    expect(prompt).toContain('上一轮已经确定的历史结论。'.repeat(80))
  })

  it('keeps a previous summary verbatim through repeated extractive folds', () => {
    const text = summarizeOlderMessages(
      [
        { role: 'user', content: `${SUMMARY_MARKER}\n${'长期结论 KEEP-ALL。'.repeat(40)}` },
        { role: 'user', content: 'U2 新的约束' },
        { role: 'assistant', content: 'A2 好的' },
      ],
      { budgetTokens: 4_000 },
    )
    // 200+ characters, not the old 160-character snippet.
    expect(text).toContain('长期结论 KEEP-ALL。'.repeat(40))
    expect(text).toContain('U2 新的约束')
    // One marker line, not one per pass.
    expect(text.startsWith(SUMMARY_MARKER)).toBe(false)
  })

  it('keeps the oldest lines when the budget has room (no fixed 40-line cut)', () => {
    const older: LlmMessage[] = []
    for (let i = 0; i < 60; i += 1) {
      older.push({ role: 'user', content: `U${i} 第 ${i} 轮` })
      older.push({ role: 'assistant', content: `A${i} 第 ${i} 轮` })
    }
    const text = summarizeOlderMessages(older, { budgetTokens: 8_000 })
    expect(text).toContain('U0 第 0 轮')
    expect(text).toContain('U59 第 59 轮')
  })

  it('drops the oldest lines only when the budget runs out', () => {
    const older: LlmMessage[] = []
    for (let i = 0; i < 60; i += 1) {
      older.push({ role: 'user', content: `U${i} 第${i}轮${'填充。'.repeat(25)}` })
      older.push({ role: 'assistant', content: `A${i} 第${i}轮${'回答。'.repeat(25)}` })
    }
    const text = summarizeOlderMessages(older, { budgetTokens: 1_000 })
    expect(estimateTokens(text)).toBeLessThanOrEqual(1_100)
    expect(text).toContain('U59 ')
    expect(text).not.toContain('U0 ')
  })

  it('folds the messages the hard-limit escape would otherwise destroy', () => {
    // A huge user paste plus the reply after it: applying the (small) model
    // summary leaves the array over the 90% line, so the split advances past
    // both. They were never in the summary — before this they vanished.
    const paste = 'P-' + 'x'.repeat(220_000) + ' PASTE-MARKER'
    const messages: LlmMessage[] = [
      { role: 'user', content: 'U1 约束' },
      { role: 'assistant', content: 'A1 回答' },
      { role: 'user', content: paste },
      { role: 'assistant', content: 'A-paste 对粘贴内容的回答' },
      { role: 'user', content: 'U-tail 最近的用户消息' },
      { role: 'assistant', content: 'A-tail 最近的助手回答' },
    ]
    const report = applyModelSummary(messages, 'MODEL-SUMMARY: 只覆盖 U1/A1 之前', {
      recentStart: 2,
      contextLimitTokens: 60_000,
      hardLimit: true,
    })
    expect(report).not.toBeNull()
    const kept = JSON.stringify(messages)
    expect(kept).toContain('PASTE-MARKER')
    expect(kept).toContain('A-paste')
    // …and the summary says where the extra part came from.
    expect(kept).toContain('硬上限')
  })

  it('caps a CJK summary by tokens, not by characters', async () => {
    const huge = '压缩摘要。'.repeat(10_000) // 50k chars ≈ 50k tokens
    const llm: LlmProvider = {
      async *stream() {
        yield { type: 'text', text: huge }
      },
    }
    const result = await modelCompressContext(llm, [{ role: 'user', content: 'old' }])
    expect(estimateTokens(result.summary)).toBeLessThanOrEqual(MAX_COMPRESS_TOKENS)
    expect(result.summary).toContain('[摘要截断]')
  })

  it('caps the summary a fold keeps at a quarter of the window, in tokens', () => {
    const filler = (tokens: number) =>
      'lorem ipsum dolor sit amet '.repeat(Math.ceil((tokens * 4) / 27))
    const messages: LlmMessage[] = [
      { role: 'user', content: 'U1 早先 ' + filler(4_000) },
      { role: 'assistant', content: 'A1 早先 ' + filler(4_000) },
      { role: 'user', content: 'U2 后来 ' + filler(4_000) },
      { role: 'assistant', content: 'A2 后来 ' + filler(4_000) },
    ]
    const report = compressContextExtractively(messages, {
      thresholdTokens: 1,
      contextLimitTokens: 20_000,
      modelSummary: '摘要正文。'.repeat(20_000), // 100k CJK chars ≈ 100k tokens
      hardLimit: true,
    })
    expect(report).not.toBeNull()
    const summary = (messages[0] as { content: string }).content
    expect(estimateTokens(summary)).toBeLessThanOrEqual(20_000 * 0.25 + 50)
  })
})
