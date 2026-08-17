import { describe, expect, it } from 'vitest'
import {
  compressContextIfNeeded,
  computeContextDisplayStats,
  estimateMessageTokens,
} from '../src/business/context/context-compressor'
import { registerBuiltinTools, ToolRegistry } from '../src/business/tools'
import { RunToolSurface } from '../src/business/tools/run-tool-surface'
import { buildPostCompactSystemReminder } from '../src/agents/builtin-tools-prompt'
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
