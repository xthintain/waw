import type { ReactNode } from 'react'
import type { TuiNotice } from '@waw/shared-types'

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const m = Math.floor(ms / 60_000)
  const s = Math.round((ms % 60_000) / 1000)
  return `${m}m${String(s).padStart(2, '0')}s`
}

/** Structured key/value rows shared by NoticeCard / NoticeChip / RetryCard. */
export function NoticeDetailList({ notice, id }: { notice: TuiNotice; id?: string }) {
  const d = notice.data
  if (!d) return null
  const attempt = d.attempt
  const maxAttempts = d.maxAttempts
  const retries = d.retries
  const rows: Array<{ label: string; value: ReactNode }> = []

  if (attempt !== undefined && maxAttempts !== undefined) {
    rows.push({ label: '进度', value: `第 ${attempt}/${maxAttempts} 次` })
  } else if (attempt !== undefined) {
    rows.push({ label: '进度', value: `第 ${attempt} 次` })
  }
  if (retries !== undefined) rows.push({ label: '重试次数', value: `${retries} 次` })
  if (d.delayMs !== undefined)
    rows.push({ label: '等待', value: `${Math.round(d.delayMs / 1000)}s` })
  if (d.chars !== undefined) rows.push({ label: '字数', value: `${d.chars} 字` })
  if (d.durationMs !== undefined) {
    const text = formatDuration(d.durationMs)
    if (text) rows.push({ label: '耗时', value: text })
  }
  if (d.provider) rows.push({ label: '供应商', value: d.provider })
  if (d.model) rows.push({ label: '模型', value: d.model })
  if (d.reason) rows.push({ label: '原因', value: d.reason })
  if (d.source) rows.push({ label: '来源', value: d.source })
  if (d.stage) rows.push({ label: '阶段', value: d.stage })
  if (d.retryable !== undefined) rows.push({ label: '可重试', value: d.retryable ? '是' : '否' })
  if (d.url) {
    rows.push({
      label: '端点',
      value: (
        <code className="notice-url" title={d.url}>
          {d.url}
        </code>
      ),
    })
  }
  if (d.error) {
    rows.push({
      label: '错误详情',
      value: <pre className="notice-error-text">{d.error}</pre>,
    })
  }

  if (rows.length === 0) return null
  return (
    <dl className="notice-detail-grid" id={id}>
      {rows.map((row) => (
        <div className="notice-detail-row" key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}
