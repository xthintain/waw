import { useState } from 'react'
import { compactionMetrics, formatCompactTokens } from '../lib/compaction-card'
import type { CompactionCardData } from '../types'

/**
 * Structured inline transcript card for a context-compaction event.
 *
 * Replaces the old `（提示）已压缩上下文…` plain-text paragraph with a calm,
 * scannable card showing total & non-system-prompt history reduction, a
 * proportional before/after bar, folded message count, and the pre-compaction
 * archive badge (`session::read_compacted`).
 */
export function CompactionCard({ compaction }: { compaction: CompactionCardData }) {
  const [open, setOpen] = useState(false)
  const m = compactionMetrics(compaction)
  const hasTotals = compaction.beforeTokens > 0 || compaction.afterTokens > 0
  const hasHistory =
    typeof compaction.historyBeforeTokens === 'number' &&
    compaction.historyBeforeTokens > 0 &&
    typeof compaction.historyAfterTokens === 'number'
  const triggerPct =
    compaction.limitTokens && compaction.thresholdTokens
      ? Math.round((compaction.thresholdTokens / compaction.limitTokens) * 100)
      : null

  return (
    <section
      className="compact-card"
      data-tone={m.tone}
      data-open={open ? '1' : '0'}
      aria-label={m.title}
    >
      <button
        type="button"
        className="compact-card-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="compact-card-icon" aria-hidden>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path
              d="M3 4.25h10M4.5 8h7M6 11.75h4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </span>
        <span className="compact-card-title">{m.title}</span>
        <span className="compact-card-mode">{m.modeLabel}</span>

        <span className="compact-card-kpis">
          {m.badgeLabel ? <span className="compact-card-badge">{m.badgeLabel}</span> : null}
          {hasTotals ? (
            <span className="compact-card-flow" title="压缩前 → 压缩后总上下文 tokens">
              <span className="cf-before">{formatCompactTokens(compaction.beforeTokens)}</span>
              <span className="cf-arrow" aria-hidden>
                →
              </span>
              <span className="cf-after">{formatCompactTokens(compaction.afterTokens)}</span>
            </span>
          ) : null}
          <span className="compact-card-chevron" data-open={open ? '1' : '0'} aria-hidden>
            ▾
          </span>
        </span>
      </button>

      <div className="compact-card-body">
        {!m.isWarning && hasTotals ? (
          <div
            className="compact-card-bar"
            role="img"
            aria-label={`上下文压缩对比：总计从 ${formatCompactTokens(compaction.beforeTokens)} 压缩至 ${formatCompactTokens(compaction.afterTokens)}`}
          >
            {m.overheadPct > 0 ? (
              <i
                className="cb-overhead"
                style={{ width: `${m.overheadPct.toFixed(1)}%` }}
                title={`系统提示与工具开销：${formatCompactTokens(m.overheadTokens ?? 0)}`}
              />
            ) : null}
            {m.keptHistoryPct > 0 ? (
              <i
                className="cb-kept"
                style={{ width: `${m.keptHistoryPct.toFixed(1)}%` }}
                title={
                  hasHistory
                    ? `压缩后对话历史：${formatCompactTokens(compaction.historyAfterTokens!)}`
                    : `压缩后上下文：${formatCompactTokens(compaction.afterTokens)}`
                }
              />
            ) : null}
            {m.reclaimedPct > 0 ? (
              <i
                className="cb-freed"
                style={{ width: `${m.reclaimedPct.toFixed(1)}%` }}
                title={`已释放空间：${formatCompactTokens(m.savedTokens)}`}
              />
            ) : null}
          </div>
        ) : null}

        {m.isWarning && compaction.text ? (
          <p className="compact-card-warn-text">{compaction.text}</p>
        ) : (
          <div className="compact-card-chips">
            {compaction.droppedCount > 0 ? (
              <span className="compact-chip">
                {compaction.mode === 'tool-trim'
                  ? `裁剪 ${compaction.droppedCount} 条工具结果`
                  : `折叠 ${compaction.droppedCount} 条消息`}
              </span>
            ) : null}
            {hasHistory ? (
              <span className="compact-chip compact-chip-mono">
                非系统历史 {formatCompactTokens(compaction.historyBeforeTokens!)} →{' '}
                {formatCompactTokens(compaction.historyAfterTokens!)}
              </span>
            ) : null}
            {compaction.archiveId ? (
              <span
                className="compact-chip compact-chip-archive"
                title={`完整原文已归档（${compaction.archiveId}），模型可通过 session::read_compacted 按需回查`}
              >
                <span className="compact-chip-dot" aria-hidden />
                <span>已归档 · 可工具回查</span>
                <code>{compaction.archiveId}</code>
              </span>
            ) : null}
          </div>
        )}
      </div>

      {open ? (
        <div className="compact-card-detail">
          <dl className="compact-detail-grid">
            {hasTotals ? (
              <>
                <dt>总上下文</dt>
                <dd>
                  <code>
                    {formatCompactTokens(compaction.beforeTokens)} →{' '}
                    {formatCompactTokens(compaction.afterTokens)}
                  </code>
                  {m.savedTokens > 0 ? (
                    <span className="compact-detail-sub">
                      （释放 {formatCompactTokens(m.savedTokens)}
                      {compaction.limitTokens
                        ? ` · 窗口 ${formatCompactTokens(compaction.limitTokens)}`
                        : ''}
                      {triggerPct ? ` · 阈值 ${triggerPct}%` : ''}）
                    </span>
                  ) : null}
                </dd>
              </>
            ) : null}
            {hasHistory ? (
              <>
                <dt>非系统历史</dt>
                <dd>
                  <code>
                    {formatCompactTokens(compaction.historyBeforeTokens!)} →{' '}
                    {formatCompactTokens(compaction.historyAfterTokens!)}
                  </code>
                  {compaction.historyReductionPct !== undefined ? (
                    <span className="compact-detail-sub">
                      （压缩 {compaction.historyReductionPct}%）
                    </span>
                  ) : null}
                </dd>
              </>
            ) : null}
            {m.overheadTokens !== null && m.overheadTokens > 0 ? (
              <>
                <dt>固定开销</dt>
                <dd>
                  <code>{formatCompactTokens(m.overheadTokens)}</code>
                  <span className="compact-detail-sub">（系统提示词与工具定义，不参与折叠）</span>
                </dd>
              </>
            ) : null}
            {compaction.droppedCount > 0 ? (
              <>
                <dt>消息变化</dt>
                <dd>
                  {compaction.mode === 'tool-trim'
                    ? `裁剪 ${compaction.droppedCount} 条较早工具输出`
                    : `折叠 ${compaction.droppedCount} 条较早消息`}
                  {typeof compaction.keptCount === 'number'
                    ? `，保留最近 ${compaction.keptCount} 条原文`
                    : ''}
                </dd>
              </>
            ) : null}
            {compaction.archiveId ? (
              <>
                <dt>原文归档</dt>
                <dd>
                  <code>{compaction.archiveId}</code>
                  <span className="compact-detail-sub">
                    · 不确定历史细节时，模型可调用 <code>session::read_compacted</code> 检索或读取
                  </span>
                </dd>
              </>
            ) : null}
          </dl>
        </div>
      ) : null}
    </section>
  )
}
