import { useId, useState } from 'react'
import type { TuiNotice } from '@waw/shared-types'
import { NoticeDetailList } from './NoticeDetailList'

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const m = Math.floor(ms / 60_000)
  const s = Math.round((ms % 60_000) / 1000)
  return `${m}m${String(s).padStart(2, '0')}s`
}

export function reasonLabel(reason: string | undefined): string {
  if (!reason) return ''
  const map: Record<string, string> = {
    user_interrupt: '用户中断',
    client_abort: '客户端取消',
    regenerate: '重新生成',
    disconnect: '连接断开',
    aborted: '已取消',
  }
  return map[reason] ?? reason
}

function chipIcon(notice: TuiNotice): string {
  if (notice.kind === 'llm-retry-recovered') return '✓'
  switch (notice.kind) {
    case 'non-stream':
      return '⇢'
    case 'run-interrupted':
      return '■'
    case 'host-restart':
      return '↻'
    case 'continuation':
      return '↪'
    default:
      return notice.severity === 'success' ? '✓' : 'i'
  }
}

function chipLabel(notice: TuiNotice): string {
  if (notice.kind === 'llm-retry-recovered') {
    const count = notice.data?.retries ?? notice.data?.attempt
    return count !== undefined ? `已恢复 · 重试 ${count} 次` : '已恢复'
  }
  return notice.title || (notice.kind === 'run-interrupted' ? '已中断' : '提示')
}

function chipMeta(notice: TuiNotice): string[] {
  const out: string[] = []
  const d = notice.data
  if (!d) return out
  if (notice.kind === 'non-stream') {
    if (d.chars !== undefined) out.push(`整段 ${d.chars} 字`)
    if (d.durationMs !== undefined) {
      const text = formatMs(d.durationMs)
      if (text) out.push(`${text} 到达`)
    }
  } else if (notice.kind === 'run-interrupted' && d.reason) {
    out.push(reasonLabel(d.reason))
  } else if (notice.kind === 'continuation' && d.source) {
    out.push(d.source)
  }
  return out
}

function hasDetail(notice: TuiNotice): boolean {
  const d = notice.data
  if (!d) return false
  return Boolean(
    d.error ||
    d.url ||
    d.provider ||
    d.model ||
    d.attempt !== undefined ||
    d.retries !== undefined ||
    d.delayMs !== undefined ||
    d.chars !== undefined ||
    d.durationMs !== undefined ||
    d.reason ||
    d.source ||
    d.stage ||
    d.retryable !== undefined,
  )
}

/** Compact inline notice: recovered retries and info-level one-liners. */
export function NoticeChip({ notice }: { notice: TuiNotice }) {
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const expandable = hasDetail(notice)
  const meta = chipMeta(notice)
  const label = chipLabel(notice)

  const content = (
    <>
      <span className="notice-chip-icon" aria-hidden>
        {chipIcon(notice)}
      </span>
      <span className="notice-chip-label">{label}</span>
      {meta.map((item) => (
        <span className="notice-chip-meta" key={item}>
          {item}
        </span>
      ))}
      {expandable ? (
        <span className="notice-chip-chevron" data-open={open ? '1' : '0'} aria-hidden>
          ▾
        </span>
      ) : null}
    </>
  )

  return (
    <section
      className="notice-chip-wrap"
      data-severity={notice.severity}
      data-kind={notice.kind}
      data-open={open ? '1' : '0'}
    >
      {expandable ? (
        <button
          type="button"
          className="notice-chip"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((value) => !value)}
        >
          {content}
        </button>
      ) : (
        <span className="notice-chip">{content}</span>
      )}
      {open ? (
        <div className="notice-chip-detail" id={detailId}>
          <NoticeDetailList notice={notice} />
        </div>
      ) : null}
    </section>
  )
}
