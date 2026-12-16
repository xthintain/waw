import { useId, useState } from 'react'
import type { TuiNotice } from '@waw/shared-types'
import { useDesktop } from '../store'
import { NoticeDetailList } from './NoticeDetailList'
import { reasonLabel } from './NoticeChip'

function iconOf(notice: TuiNotice): string {
  if (notice.kind === 'run-interrupted') return '■'
  if (notice.kind === 'context-warning') return '!'
  if (notice.kind === 'plugin' || notice.kind === 'host-restart') return '↻'
  if (notice.severity === 'error') return '✕'
  if (notice.severity === 'success') return '✓'
  return '!'
}

function summaryOf(notice: TuiNotice): string | undefined {
  const d = notice.data
  if (notice.severity === 'info') {
    if (notice.kind === 'run-interrupted' && d?.reason) return reasonLabel(d.reason)
    if (notice.kind === 'host-restart') return '宿主重启后的系统提示'
    if (notice.kind === 'continuation') return d?.source ? `(${d.source})` : undefined
  }
  switch (notice.kind) {
    case 'empty-response':
      return '没有文本、工具调用或思考返回'
    case 'context-warning':
      return '达到 90% 硬上限，本轮继续'
    case 'plugin':
      return '插件模块集加载失败，可展开查看原因'
    case 'host-restart':
      return '宿主重启后的系统提示'
    case 'tool-loop':
      return d?.stage === 'rounds'
        ? '工具已关闭，正在用已有内容收尾'
        : '工具调用未完整返回，本轮已停止'
    case 'continuation':
      return d?.source ? `来源：${d.source}` : undefined
    case 'llm-error':
      return d?.provider || d?.model ? [d.provider, d.model].filter(Boolean).join(' · ') : undefined
    case 'local':
    case 'generic':
      return d?.reason && d.reason !== notice.title ? d.reason : undefined
    default:
      return undefined
  }
}

function NoticeActions({ notice }: { notice: TuiNotice }) {
  const { dispatch, regenerate } = useDesktop()
  const action = notice.data?.action
  if (!action) return null
  const run = () => {
    if (action === 'regenerate') regenerate()
    else if (action === 'open-settings') dispatch({ type: 'dialog', dialog: 'settings' })
    else if (action === 'open-model') dispatch({ type: 'dialog', dialog: 'model' })
  }
  const label =
    action === 'regenerate' ? '重新生成' : action === 'open-settings' ? '打开设置' : '切换模型'
  return (
    <div className="notice-actions">
      <button type="button" className="notice-action" onClick={run}>
        {label}
      </button>
    </div>
  )
}

/** Collapsible structured notice card for warn/error (and multi-line) meta. */
export function NoticeCard({ notice }: { notice: TuiNotice }) {
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const title = notice.title || (notice.severity === 'error' ? '错误' : '提示')
  const summary = summaryOf(notice)
  const isAlert = notice.final === true && notice.severity === 'error'
  const hasDetails = Boolean(notice.data && Object.keys(notice.data).length > 0)

  return (
    <section
      className="notice-card"
      data-severity={notice.severity}
      data-kind={notice.kind}
      data-open={open ? '1' : '0'}
      role={isAlert ? 'alert' : undefined}
      aria-label={title}
    >
      {hasDetails ? (
        <button
          type="button"
          className="notice-card-head"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="notice-card-icon" aria-hidden>
            {iconOf(notice)}
          </span>
          <span className="notice-card-title">{title}</span>
          <span className="notice-card-chevron" data-open={open ? '1' : '0'} aria-hidden>
            ▾
          </span>
        </button>
      ) : (
        <div className="notice-card-head" data-static="1">
          <span className="notice-card-icon" aria-hidden>
            {iconOf(notice)}
          </span>
          <span className="notice-card-title">{title}</span>
        </div>
      )}
      <div className="notice-card-body">
        {summary ? <p className="notice-card-summary">{summary}</p> : null}
        <NoticeActions notice={notice} />
      </div>
      {open && hasDetails ? (
        <div className="notice-card-detail" id={detailId}>
          <NoticeDetailList notice={notice} />
        </div>
      ) : null}
    </section>
  )
}
