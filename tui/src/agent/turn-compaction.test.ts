import { describe, expect, it } from 'vitest'
import type { LlmMessage } from '@waw/llm-compat'
import type { AgentEvent } from '../feed/events.js'
import type { LlmProvider } from './llm.js'
import { safeRecentStart } from './context-summary.js'
import { runTurnCompaction } from './turn-compaction.js'

function mockSummaryLlm(summary = '紧凑摘要：保留关键结论。'): LlmProvider {
  return {
    async *stream() {
      yield { type: 'text', text: summary }
    },
  }
}

function makeToolChain(rounds: number, bodySize = 800): LlmMessage[] {
  const messages: LlmMessage[] = [
    { role: 'user', content: '[上下文压缩]\n历史摘要' },
    { role: 'user', content: '把设计树全部实现' },
  ]
  for (let i = 0; i < rounds; i += 1) {
    messages.push({
      role: 'assistant',
      content: '',
      tool_calls: [{ id: `c${i}`, function: { name: 'shell::exec', arguments: `{"i":${i}}` } }],
    })
    messages.push({
      role: 'tool',
      tool_call_id: `c${i}`,
      content: `step-${i}: ` + 'x'.repeat(bodySize),
    })
  }
  return messages
}

describe('runTurnCompaction & single-turn tool chain cutting', () => {
  it('cuts inside a long single-turn tool chain instead of rewinding to index 1', () => {
    const messages = makeToolChain(40, 400)
    // Candidate near the tail (index 68): no user after 68, last user is at index 1.
    const start = safeRecentStart(messages, 68)
    expect(start).toBeGreaterThan(20)
    expect(messages[start]?.role).toBe('assistant')
  })

  it('triggers blocking compaction when calibrated tokens cross threshold even if raw tokens are below', async () => {
    const messages = makeToolChain(20, 600)
    const blocks = [] as never[]
    const hardLimit = { passes: 0, stalled: false, warned: false }
    const compactAcc = { current: null }
    const events: AgentEvent[] = []

    const gen = runTurnCompaction({
      messages,
      blocks,
      signal: new AbortController().signal,
      llm: mockSummaryLlm(),
      limit: 10_000,
      threshold: 0.4, // 4,000 tokens
      overhead: 200,
      calibration: 1.5, // calibrated exceeds 4,000 even when raw is ~3,400
      autoCompact: true,
      compactionMode: 'summary',
      compactAcc,
      hardLimit,
    })

    let next = await gen.next()
    while (!next.done) {
      events.push(next.value)
      next = await gen.next()
    }

    const statsEvents = events.filter((e) => e.type === 'context_stats')
    expect(
      statsEvents.some((e) => e.type === 'context_stats' && e.blocking && e.phase === 'compacting'),
    ).toBe(true)
    expect(
      statsEvents.some((e) => e.type === 'context_stats' && e.phase === 'done' && e.compressed),
    ).toBe(true)
    expect(next.value.compressedThisTurn).toBe(true)
    expect(next.value.used).toBeLessThan(4_000)
    expect(hardLimit.passes).toBe(0)
    expect(hardLimit.stalled).toBe(false)
  })

  it('supports more than 3 threshold compactions across a long multi-step run', async () => {
    const messages = makeToolChain(15, 600)
    const hardLimit = { passes: 0, stalled: false, warned: false }
    const compactAcc = { current: null }

    for (let cycle = 0; cycle < 5; cycle += 1) {
      // Simulate 12 more tool steps accumulating after each compaction.
      for (let i = 0; i < 12; i += 1) {
        const id = `cy${cycle}-${i}`
        messages.push({
          role: 'assistant',
          content: '',
          tool_calls: [{ id, function: { name: 'shell::exec', arguments: '{}' } }],
        })
        messages.push({ role: 'tool', tool_call_id: id, content: 'y'.repeat(1200) })
      }
      const gen = runTurnCompaction({
        messages,
        blocks: [],
        signal: new AbortController().signal,
        llm: mockSummaryLlm(`第 ${cycle + 1} 次压缩摘要`),
        limit: 10_000,
        threshold: 0.4,
        overhead: 100,
        calibration: 1,
        autoCompact: true,
        compactionMode: 'summary',
        compactAcc,
        hardLimit,
      })
      let res = await gen.next()
      while (!res.done) res = await gen.next()
      expect(res.value.compressedThisTurn, `cycle ${cycle + 1}`).toBe(true)
      expect(res.value.used, `cycle ${cycle + 1}`).toBeLessThan(4_000)
    }
  })

  it('compresses non-system-prompt conversation history by at least 90% and stamps archive read-back info', async () => {
    // 100 tool steps (~260k raw history tokens) + 26k fixed system/tool overhead.
    const messages = makeToolChain(100, 10_000)
    const hardLimit = { passes: 0, stalled: false, warned: false }
    const compactAcc = { current: null }
    const events: AgentEvent[] = []
    let archivedCount = 0

    const gen = runTurnCompaction({
      messages,
      blocks: [],
      signal: new AbortController().signal,
      llm: mockSummaryLlm('摘要：已完成 100 步构建与验证，保留核心路径与未完成待办。'),
      limit: 1_000_000,
      threshold: 0.4,
      overhead: 26_000,
      calibration: 1.5, // calibrated total ~420k (> 400k threshold)
      autoCompact: true,
      compactionMode: 'summary',
      saveArchive: async (input) => {
        archivedCount = input.messages.length
        return 'cmp-test-archive-01'
      },
      compactAcc,
      hardLimit,
    })

    let res = await gen.next()
    while (!res.done) {
      events.push(res.value)
      res = await gen.next()
    }

    expect(res.value.compressedThisTurn).toBe(true)
    expect(archivedCount).toBeGreaterThan(150)
    // Summary message must advertise the archive id and read-back tool.
    expect(String(messages[0]?.content ?? '')).toContain('cmp-test-archive-01')
    expect(String(messages[0]?.content ?? '')).toContain('session::read_compacted')

    const compactBlock = events.find(
      (e) => e.type === 'block' && e.block.kind === 'meta' && e.block.metaKind === 'compaction',
    )
    expect(compactBlock).toBeDefined()
    if (compactBlock?.type === 'block' && compactBlock.block.kind === 'meta') {
      const c = compactBlock.block.compaction
      expect(c).toBeDefined()
      expect(c?.archiveId).toBe('cmp-test-archive-01')
      expect(c?.historyReductionPct).toBeGreaterThanOrEqual(90)
      expect(c!.historyAfterTokens!).toBeLessThanOrEqual(c!.historyBeforeTokens! * 0.1)
    }
  })
})
