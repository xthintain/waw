import { describe, expect, it } from 'vitest'
import {
  applyModelSummary,
  compressContextIfNeeded,
  computeContextDisplayStats,
  estimateMessageTokens,
  estimateTokens,
  extractiveBudget,
  isSummaryMessage,
  MAX_COMPRESS_TOKENS,
  SUMMARY_MARKER,
  summarizeOlderMessages,
} from '../src/business/context/context-compressor'
import { registerBuiltinTools, ToolRegistry } from '../src/business/tools'
import { RunToolSurface } from '../src/business/tools/surface/run-tool-surface'
import { buildPostCompactSystemReminder } from '../src/business/prompts/builtin-tools-prompt'
import type { LlmMessage } from '../src/business/llm-provider'

describe('context-compressor', () => {
  it('estimateMessageTokens 估算字符/token', () => {
    const msgs: LlmMessage[] = [{ role: 'user', content: 'a'.repeat(400) }]
    expect(estimateMessageTokens(msgs)).toBe(100)
  })

  it('未超阈值不压缩', () => {
    const msgs: LlmMessage[] = [{ role: 'user', content: 'hello' }]
    const r = compressContextIfNeeded(msgs, {
      thresholdTokens: 1000,
      contextLimitTokens: 8000,
    })
    expect(r.compressed).toBe(false)
    expect(r.messages).toHaveLength(1)
  })

  it('超阈值压缩为摘要 + 最近消息', () => {
    const msgs: LlmMessage[] = Array.from({ length: 20 }, (_, i) => ({
      role: 'user' as const,
      content: `message ${i} `.repeat(200),
    }))
    const before = estimateMessageTokens(msgs)
    expect(before).toBeGreaterThan(500)
    const r = compressContextIfNeeded(msgs, {
      thresholdTokens: 500,
      contextLimitTokens: 128000,
      keepRecentMessages: 4,
    })
    expect(r.compressed).toBe(true)
    expect(r.messages.length).toBeLessThan(msgs.length)
    expect(r.estimatedTokensAfter).toBeLessThan(before)
    // grok-build: recent… + summary（无 reminder）
    expect(r.messages).toHaveLength(5)
    expect(r.messages[4]?.role).toBe('user')
    expect(r.messages[4]?.content).toContain('上下文自动压缩')
    expect(r.messages[4]?.content).not.toContain('<system-reminder>')
  })

  it('Grok 式：顺序 agents_md → recent → summary → system_reminder', () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const reminder = buildPostCompactSystemReminder({ registry, toolSurface: surface })
    const agentsMd = '<system-reminder>\n## From: /repo/AGENTS.md\nUse pnpm.\n</system-reminder>'

    const msgs: LlmMessage[] = Array.from({ length: 20 }, (_, i) => ({
      role: 'user' as const,
      content: `message ${i} `.repeat(200),
    }))
    const r = compressContextIfNeeded(msgs, {
      thresholdTokens: 500,
      contextLimitTokens: 128000,
      keepRecentMessages: 4,
      agentsMdReminder: agentsMd,
      systemReminder: reminder,
    })

    expect(r.compressed).toBe(true)
    // agents + 4 recent + summary + reminder
    expect(r.messages).toHaveLength(7)
    expect(r.messages[0]?.content).toContain('AGENTS.md')
    expect(r.messages.slice(1, 5)).toHaveLength(4)
    expect(r.messages[5]?.content).toContain('上下文自动压缩')
    expect(r.messages[6]?.content).toContain('## Available Skills')
  })

  it('computeContextDisplayStats 按最新限制估算占用与是否超阈值', () => {
    const msgs: LlmMessage[] = [{ role: 'user', content: 'a'.repeat(400) }]
    const stats = computeContextDisplayStats(msgs, {
      contextTokens: 8000,
      compressThresholdTokens: 50,
    })
    expect(stats.usedTokens).toBe(100)
    expect(stats.limitTokens).toBe(8000)
    expect(stats.thresholdTokens).toBe(50)
    expect(stats.wouldCompress).toBe(true)
  })
})

/**
 * 压缩后留下什么，才是压缩的全部意义。
 *
 * 旧规则把每条消息截到头部 160/120/80 字符、只留最后 40 行、工具调用只给名字，
 * 并把上一轮摘要当成一条 user 消息再截到 160 字符。编码会话的实质——路径、命令、
 * 分支、藏在输出结尾的报错——恰好都住在这些被丢掉的部分里。
 */
describe('context-compressor — 保留率', () => {
  const command = {
    id: 'call-1',
    function: {
      name: 'shell::exec',
      arguments: '{"command":"git checkout -b feature/ctx-quality"}',
    },
  }
  const toolResult = {
    role: 'tool' as const,
    tool_call_id: 'call-1',
    content: 'head-line\n' + 'x'.repeat(4_000) + '\nRESULT-TAIL: port 8787 in use',
  }

  it('抽取兜底带工具参数与结果头尾', () => {
    const text = summarizeOlderMessages(
      [
        { role: 'user', content: 'U1 必须用 pnpm' },
        { role: 'assistant', content: '', tool_calls: [command] },
        toolResult,
      ],
      { budgetTokens: 4_000 },
    )
    expect(text).toContain('feature/ctx-quality')
    expect(text).toContain('head-line')
    expect(text).toContain('RESULT-TAIL: port 8787 in use')
    // 中间被省略的部分明确标出，而不是静默消失。
    expect(text).toContain('省略')
  })

  it('上一轮摘要原文透传，不被截成一行', () => {
    const carried = '长期结论 KEEP-ALL。'.repeat(40)
    const text = summarizeOlderMessages(
      [
        { role: 'user', content: `${SUMMARY_MARKER}\n${carried}` },
        { role: 'user', content: 'U2 新的约束' },
        { role: 'assistant', content: 'A2 好的' },
      ],
      { budgetTokens: 4_000 },
    )
    expect(text).toContain(carried)
    expect(text).toContain('U2 新的约束')
    // 只保留一层标记，不随折叠次数嵌套。
    expect(text.startsWith(SUMMARY_MARKER)).toBe(false)
  })

  it('二次折叠不塌：上一轮摘要只增不减', () => {
    const first = summarizeOlderMessages(
      [
        { role: 'user', content: `${SUMMARY_MARKER}\n${'KEEP-ALL 结论。'.repeat(60)}` },
        { role: 'user', content: 'U2 约束' },
        { role: 'assistant', content: 'A2 回答' },
      ],
      { budgetTokens: 4_000 },
    )
    const second = summarizeOlderMessages(
      [
        { role: 'user', content: `${SUMMARY_MARKER}\n${first}` },
        { role: 'user', content: 'U3 新的一轮' },
      ],
      { budgetTokens: 4_000 },
    )
    expect(second).toContain('KEEP-ALL 结论。'.repeat(60))
    expect(estimateTokens(second)).toBeGreaterThanOrEqual(estimateTokens(first))
  })

  it('预算内保留最旧的轮次（不再固定砍 40 行）', () => {
    const older: LlmMessage[] = []
    for (let i = 0; i < 60; i += 1) {
      older.push({ role: 'user', content: `U${i} 第 ${i} 轮` })
      older.push({ role: 'assistant', content: `A${i} 第 ${i} 轮` })
    }
    const text = summarizeOlderMessages(older, { budgetTokens: 8_000 })
    expect(text).toContain('U0 第 0 轮')
    expect(text).toContain('U59 第 59 轮')
  })

  it('超预算只丢最旧的，且总量不超预算', () => {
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

  it('token 估算按 CJK 真实量级（不再一律 4 字符/token）', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100)
    expect(estimateTokens('中文'.repeat(200))).toBe(400)
    expect(extractiveBudget(60_000)).toBe(6_000)
    expect(extractiveBudget(1_000)).toBe(600)
    expect(extractiveBudget(1_000_000)).toBe(MAX_COMPRESS_TOKENS)
  })

  it('硬上限推进切分时，跨过的消息折进摘要并标注来源', () => {
    // 一段巨大的用户粘贴 + 它之后的回答：应用（很小的）模型摘要后仍超 90%，
    // 切分必须推进越过它们。它们不在摘要里——修复前会无声消失。
    const paste = 'P-' + 'x'.repeat(220_000) + ' PASTE-MARKER'
    const messages: LlmMessage[] = [
      { role: 'user', content: 'U1 约束' },
      { role: 'assistant', content: 'A1 回答' },
      { role: 'user', content: paste },
      { role: 'assistant', content: 'A-paste 对粘贴内容的回答' },
      { role: 'user', content: 'U-tail 最近的用户消息' },
      { role: 'assistant', content: 'A-tail 最近的助手回答' },
    ]
    const result = applyModelSummary(messages, 'MODEL-SUMMARY: 只覆盖 U1/A1 之前', {
      described: 2,
      contextLimitTokens: 60_000,
    })
    expect(result).not.toBeNull()
    const kept = JSON.stringify(result?.messages)
    expect(kept).toContain('PASTE-MARKER')
    expect(kept).toContain('A-paste')
    // …且摘要里注明这部分是怎么进来的。
    expect(kept).toContain('硬上限')
    expect(result?.foldedCount).toBeGreaterThan(0)
    expect(isSummaryMessage(result!.messages[0]!)).toBe(true)
  })

  it('模型摘要不覆盖到的后缀保持原文', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: 'U1 最早 ' + 'x'.repeat(10_000) },
      { role: 'assistant', content: 'A1 最早 ' + 'y'.repeat(10_000) },
      { role: 'user', content: 'U2 边界后 KEEP-VERBATIM' },
      { role: 'assistant', content: 'A2 边界后' },
    ]
    const result = applyModelSummary(messages, 'SUMMARY', {
      described: 2,
      contextLimitTokens: 128_000,
    })
    expect(result).not.toBeNull()
    expect(JSON.stringify(result?.messages)).toContain('KEEP-VERBATIM')
    expect(result?.foldedCount).toBe(0)
  })

  it('折叠上限按 token 保留头尾（摘要不会被拦腰砍掉尾部）', () => {
    // 最近 4 条本身很大，压缩必然触发 hard-limit 推进；被推进的段落要留在
    // 摘要里而不是被 slice(0, cap) 砍掉尾部。
    const marker = 'TAIL-MARKER-END'
    const messages: LlmMessage[] = []
    for (let i = 0; i < 10; i += 1) {
      messages.push({
        role: 'user',
        content: `U${i} ${'filler '.repeat(800)}${i === 6 ? marker : ''}`,
      })
    }
    const r = compressContextIfNeeded(messages, {
      thresholdTokens: 100,
      contextLimitTokens: 4_000,
      keepRecentMessages: 4,
    })
    expect(r.compressed).toBe(true)
    const summary = r.messages.find((m) => isSummaryMessage(m))
    expect(summary).toBeTruthy()
    expect(JSON.stringify(summary)).toContain(marker)
  })
})
