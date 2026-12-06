import { useEffect, useState } from 'react'
import { sessionOwnsRun, useDesktop } from '../store'

const RECEIPT_TTL_MS = 15_000

function formatTok(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(Math.round(n))
}

function reasonBadge(reason?: string): string {
  switch (reason) {
    case 'hard-limit':
      return '90% 硬上限保护'
    case 'manual':
      return '手动 /compact'
    case 'fallback':
      return '抽取式降级压缩'
    case 'summary-ready':
    case 'threshold':
      return '阈值自动摘要'
    default:
      return '上下文压缩'
  }
}

/**
 * 显式阻塞压缩状态卡（输入框正上方）：
 * - 阻塞进行中：与顶部 ContextCard 共享同一帧 context_stats，展示触发原因、实时水位条、
 *   流光进度、耗时以及可中止控制；同时 Composer 显式锁定发送，完成后自动继续。
 * - 完成回执态：展示压缩前后精确对比与释放比例，4.5s 后柔和收起或点关闭。
 */
export function ContextCompactingStrip() {
  const { state, session, cancel } = useDesktop()
  const stats = state.contextBySession[session.id]
  const active = Boolean(stats?.blocking || stats?.compressing || stats?.phase === 'compacting')
  const ownsRun = sessionOwnsRun(state, session.id)
  const [seconds, setSeconds] = useState(0)
  const [dismissedSeq, setDismissedSeq] = useState<number | null>(null)
  const [receiptVisible, setReceiptVisible] = useState(false)

  useEffect(() => {
    if (!active) {
      setSeconds(0)
      return
    }
    const startedAt = Date.now()
    const id = window.setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 1000)
    return () => window.clearInterval(id)
  }, [active])

  const receipt = stats?.lastCompact
  const receiptSeq = receipt?.seq ?? null
  const receiptAt = receipt?.at ?? 0

  useEffect(() => {
    setDismissedSeq(null)
  }, [session.id])

  useEffect(() => {
    if (active || !receipt || receiptSeq == null || dismissedSeq === receiptSeq) {
      setReceiptVisible(false)
      return
    }
    const remaining = RECEIPT_TTL_MS - (Date.now() - receiptAt)
    if (remaining <= 0) {
      setReceiptVisible(false)
      return
    }
    setReceiptVisible(true)
    const timer = window.setTimeout(() => setReceiptVisible(false), remaining)
    return () => window.clearTimeout(timer)
  }, [active, receipt, receiptSeq, receiptAt, dismissedSeq])

  if (active && stats) {
    const used = stats.beforeTokens ?? stats.usedTokens
    const limit = stats.limitTokens
    const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0
    const thresholdPct =
      limit > 0 && stats.thresholdTokens > 0
        ? Math.min(100, Math.round((stats.thresholdTokens / limit) * 100))
        : 85

    return (
      <div className="ctx-compacting is-blocking" role="status" aria-live="polite">
        <div className="ctx-compacting-top">
          <span className="ctx-compacting-spinner" aria-hidden />
          <span className="ctx-compacting-badge">{reasonBadge(stats.reason)}</span>
          <span className="ctx-compacting-title">正在显式压缩上下文…</span>
          <span className="ctx-compacting-elapsed">{seconds > 0 ? `${seconds}s` : '处理中'}</span>
          {ownsRun ? (
            <button
              type="button"
              className="ctx-compacting-stop"
              onClick={() => cancel(session.id)}
            >
              中止
            </button>
          ) : null}
        </div>

        <div className="ctx-compacting-meter">
          <div className="ctx-compacting-track" aria-hidden>
            <div className="ctx-compacting-fill" style={{ width: `${Math.max(8, pct)}%` }} />
            <span
              className="ctx-compacting-threshold"
              style={{ left: `${thresholdPct}%` }}
              title={`压缩阈值 ${thresholdPct}%`}
            />
          </div>
          <span className="ctx-compacting-nums">
            {limit > 0 ? `${formatTok(used)} / ${formatTok(limit)} (${pct}%)` : formatTok(used)}
          </span>
        </div>

        <div className="ctx-compacting-sub">
          <span>输入已暂挂，正在提炼历史摘要，完成后自动继续当前轮次</span>
        </div>
      </div>
    )
  }

  if (receiptVisible && receipt) {
    const dropPct =
      receipt.beforeTokens > 0
        ? Math.max(0, Math.round((receipt.savedTokens / receipt.beforeTokens) * 100))
        : 0
    return (
      <div className="ctx-compacting is-done" role="status" aria-live="polite">
        <div className="ctx-compacting-top">
          <span className="ctx-compacting-check" aria-hidden>
            ✓
          </span>
          <span className="ctx-compacting-title">上下文压缩完成</span>
          <span className="ctx-compacting-diff">
            {formatTok(receipt.beforeTokens)} → {formatTok(receipt.afterTokens)}
            {receipt.savedTokens > 0
              ? ` · 释放 ${formatTok(receipt.savedTokens)} (-${dropPct}%)`
              : ''}
          </span>
          <button
            type="button"
            className="ctx-compacting-close"
            aria-label="关闭压缩提示"
            onClick={() => setDismissedSeq(receipt.seq)}
          >
            ×
          </button>
        </div>
      </div>
    )
  }

  return null
}
