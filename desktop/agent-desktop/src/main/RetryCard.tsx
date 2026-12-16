import { useEffect, useId, useState } from 'react'
import type { TuiNotice } from '@waw/shared-types'
import { useDesktop } from '../store'
import { NoticeDetailList } from './NoticeDetailList'
import { NoticeChip } from './NoticeChip'

function useCountdown(targetAt: number | undefined, active: boolean): number | undefined {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active || targetAt === undefined) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active, targetAt])
  if (targetAt === undefined) return undefined
  return Math.max(0, Math.ceil((targetAt - now) / 1000))
}

function retryCount(notice: TuiNotice): number {
  return notice.data?.retries ?? notice.data?.attempt ?? 0
}

function RetryAction({ notice }: { notice: TuiNotice }) {
  const { dispatch, regenerate } = useDesktop()
  const action = notice.data?.action ?? (notice.severity === 'error' ? 'regenerate' : undefined)
  if (!action) return null
  const run = () => {
    if (action === 'regenerate') regenerate()
    else if (action === 'open-settings') dispatch({ type: 'dialog', dialog: 'settings' })
    else if (action === 'open-model') dispatch({ type: 'dialog', dialog: 'model' })
  }
  const label =
    action === 'open-settings' ? '打开设置' : action === 'open-model' ? '切换模型' : '重新生成'
  return (
    <div className="notice-actions">
      <button type="button" className="notice-action" onClick={run}>
        {label}
      </button>
    </div>
  )
}

/**
 * Retry-family card. One key merges all attempts:
 *   llm-retry           → progress card with count + countdown
 *   llm-retry-recovered → collapsed success chip "已恢复 · 重试 n 次"
 *   llm-retry-failed    → error card with action
 */
export function RetryCard({ notice }: { notice: TuiNotice }) {
  if (notice.kind === 'llm-retry-recovered') return <NoticeChip notice={notice} />
  return <RetryCardActive notice={notice} />
}

function RetryCardActive({ notice }: { notice: TuiNotice }) {
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const failed = notice.kind === 'llm-retry-failed'
  const attempt = notice.data?.attempt ?? 0
  const maxAttempts = notice.data?.maxAttempts ?? 0
  const delayMs = notice.data?.delayMs
  const targetAt =
    !failed && delayMs !== undefined ? (notice.at ?? Date.now()) + delayMs : undefined
  const remaining = useCountdown(targetAt, !failed)
  const countdownText =
    remaining === undefined ? '' : remaining > 0 ? `${remaining}s 后重试` : '即将重试'
  const title = notice.title || (failed ? '模型请求失败' : '模型请求重试')
  const pct = maxAttempts > 0 ? Math.min(100, Math.round((attempt / maxAttempts) * 100)) : 0
  const isAlert = failed && notice.severity === 'error'

  return (
    <section
      className="retry-card"
      data-state={failed ? 'failed' : 'retrying'}
      data-severity={failed ? notice.severity : 'warn'}
      data-open={open ? '1' : '0'}
      role={isAlert ? 'alert' : failed ? undefined : 'status'}
      aria-live={failed ? undefined : 'polite'}
      aria-label={title}
    >
      <div className="retry-card-main">
        <span className="retry-card-icon" aria-hidden>
          {failed ? '✕' : '↻'}
        </span>
        <div className="retry-card-copy">
          <div className="retry-card-title-row">
            <span className="retry-card-title">{title}</span>
            {failed ? (
              <span className="retry-card-count">已重试 {retryCount(notice)} 次</span>
            ) : (
              <span className="retry-card-count">
                第 {attempt}/{maxAttempts || '?'} 次{countdownText ? ` · ${countdownText}` : ''}
              </span>
            )}
          </div>
          {failed ? (
            <p className="retry-card-summary">重试后仍无法完成本次请求</p>
          ) : (
            <div
              className="retry-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={maxAttempts || 1}
              aria-valuenow={attempt}
              aria-label={`重试进度 ${attempt}/${maxAttempts}`}
            >
              <span className="retry-progress-fill" style={{ width: `${pct}%` }} />
            </div>
          )}
          {failed ? <RetryAction notice={notice} /> : null}
        </div>
        <button
          type="button"
          className="retry-card-toggle"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((value) => !value)}
        >
          详情
          <span className="retry-card-chevron" data-open={open ? '1' : '0'} aria-hidden>
            ▾
          </span>
        </button>
      </div>
      {open ? (
        <div className="retry-card-detail" id={detailId}>
          <NoticeDetailList notice={notice} />
        </div>
      ) : null}
    </section>
  )
}
