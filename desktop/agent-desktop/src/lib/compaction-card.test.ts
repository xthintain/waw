import { describe, expect, it } from 'vitest'
import {
  compactionFromBlock,
  compactionMetrics,
  formatCompactTokens,
  isCompactionMetaBlock,
} from './compaction-card'

describe('compaction-card', () => {
  it('prefers structured compaction payload from host', () => {
    const card = compactionFromBlock({
      id: 'cmp-1',
      text: '已压缩上下文',
      compaction: {
        beforeTokens: 407_000,
        afterTokens: 56_000,
        historyBeforeTokens: 381_000,
        historyAfterTokens: 30_000,
        historyReductionPct: 92,
        limitTokens: 1_000_000,
        thresholdTokens: 400_000,
        droppedCount: 517,
        keptCount: 6,
        mode: 'model-summary',
        archiveId: 'cmp-abc123',
      },
    })
    expect(card.archiveId).toBe('cmp-abc123')
    expect(card.historyReductionPct).toBe(92)
    const m = compactionMetrics(card)
    expect(m.badgeLabel).toBe('历史 −92%')
    expect(m.modeLabel).toBe('摘要压缩')
    expect(m.overheadTokens).toBe(26_000)
    expect(m.reclaimedPct).toBeGreaterThan(80)
  })

  it('upgrades legacy plain-text compaction lines into structured card data', () => {
    const legacy =
      '已压缩上下文 · 517 条较早消息 → 摘要 · 上下文 407k → 103k tokens（上限 1000k，触发 40% → 目标 28%）'
    expect(isCompactionMetaBlock({ text: legacy })).toBe(true)
    const card = compactionFromBlock({ id: 'legacy-1', text: legacy })
    expect(card.beforeTokens).toBe(407_000)
    expect(card.afterTokens).toBe(103_000)
    expect(card.limitTokens).toBe(1_000_000)
    expect(card.thresholdTokens).toBe(400_000)
    expect(card.droppedCount).toBe(517)
    expect(card.mode).toBe('model-summary')
  })

  it('parses new text format including history reduction and archive id', () => {
    const text =
      '已压缩上下文 · 折叠 517 条较早消息 · 对话历史 −92%（381k → 30k）· 上下文 407k → 56k tokens（上限 1000k，触发 40%）· 归档 cmp-m9x-ab12'
    const card = compactionFromBlock({ id: 'new-1', text })
    expect(card.historyReductionPct).toBe(92)
    expect(card.historyBeforeTokens).toBe(381_000)
    expect(card.historyAfterTokens).toBe(30_000)
    expect(card.archiveId).toBe('cmp-m9x-ab12')
  })

  it('formats token counts cleanly', () => {
    expect(formatCompactTokens(1_000_000)).toBe('1M')
    expect(formatCompactTokens(407_000)).toBe('407k')
    expect(formatCompactTokens(56_400)).toBe('56k')
    expect(formatCompactTokens(4_500)).toBe('4.5k')
    expect(formatCompactTokens(850)).toBe('850')
  })
})
