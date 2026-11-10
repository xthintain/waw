import { useState } from 'react'
import { firstLine, parseSubagentResult } from '../lib/subagent-result'
import { UiSlot } from '../plugin/UiSlot'
import type { ToolCard } from '../types'
import { CollapseTail } from './CollapseTail'
import { formatDuration } from './RunStatus'

/**
 * A `cmd::subagent` call, drawn as what it is: one or more isolated children.
 *
 * The generic tool row can only show the call and dump its JSON answer. This
 * card reads that answer (`lib/subagent-result.ts`) and gives each child its own
 * row — status, id and the first line of what it found — so a fan-out is
 * scannable instead of a wall of text. A background dispatch has no answer yet,
 * so the card shows the run id and says where to poll, rather than pretending
 * the work is done.
 *
 * Collapsed and expanded are two views of the same list, never both at once:
 * collapsed shows the first three one-liners, expanded replaces each row with
 * that child's full answer.
 */
export function SubagentCard({ tool }: { tool: ToolCard }) {
  const [open, setOpen] = useState(false)
  const report = parseSubagentResult(tool.result)
  const running = tool.status === 'running'
  const failed = tool.status === 'error'

  const children = report.kind === 'finished' || report.kind === 'status' ? report.children : []
  const total =
    report.kind === 'finished' || report.kind === 'background' ? report.count : children.length
  const okCount = children.filter((child) => child.ok).length
  const badCount = children.length - okCount

  const state = running ? '调用中' : failed ? '失败' : '完成'
  const tone = running ? 'run' : failed ? 'err' : 'ok'
  const spent =
    !running && typeof tool.durationMs === 'number' && tool.durationMs >= 100
      ? formatDuration(tool.durationMs)
      : ''

  const summary =
    report.kind === 'background'
      ? `后台派发 ${report.count} 个子代理`
      : children.length > 0
        ? `${children.length} 个子代理 · ${okCount} 成功${badCount > 0 ? ` · ${badCount} 失败` : ''}`
        : report.kind === 'raw'
          ? tool.description || '子代理结果'
          : `${total} 个子代理`

  return (
    <UiSlot id="tool.subagent">
      <div className={`subagent-card card-b${open ? ' is-open' : ''}`} data-tone={tone}>
        <div className="b-head">
          <button
            type="button"
            className="b-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <span className="b-caret" data-open={open ? '1' : '0'} aria-hidden>
              ▾
            </span>
            <span className="b-state" data-tone={tone}>
              {state}
            </span>
            <code className="b-name">子代理</code>
            <span className="subagent-count">{summary}</span>
            {spent ? <span className="b-time">{spent}</span> : null}
          </button>
        </div>

        {open ? (
          <div className="subagent-detail">
            {children.map((child) => (
              <div className="subagent-answer" key={child.id} data-tone={child.ok ? 'ok' : 'err'}>
                <div className="subagent-answer-head">
                  <i className="subagent-dot" aria-hidden />
                  <code className="subagent-id">{child.id}</code>
                  <span>{child.ok ? '完成' : '失败'}</span>
                </div>
                <pre className="b-out">
                  {child.ok ? child.text?.trim() || '（无输出）' : child.error || '失败'}
                </pre>
              </div>
            ))}
          </div>
        ) : children.length > 0 ? (
          <ul className="subagent-list">
            {children.slice(0, 3).map((child) => (
              <li className="subagent-row" key={child.id} data-tone={child.ok ? 'ok' : 'err'}>
                <i className="subagent-dot" aria-hidden />
                <code className="subagent-id">{child.id}</code>
                <span className="subagent-line">
                  {child.ok ? firstLine(child.text) || '（无输出）' : child.error || '失败'}
                </span>
              </li>
            ))}
            {children.length > 3 ? (
              <li className="subagent-more">还有 {children.length - 3} 个，展开查看</li>
            ) : null}
          </ul>
        ) : null}

        {report.kind === 'background' ? (
          <p className="subagent-note">
            后台运行，结果不自动回传；用 <code>cmd::subagent</code> 的 <code>action=status</code> +{' '}
            <code>runId={report.runId}</code> 查询。
          </p>
        ) : null}

        {report.kind === 'status' ? (
          <p className="subagent-note">
            runId <code>{report.runId}</code> · 状态 {report.status}
          </p>
        ) : null}

        {report.kind === 'raw' && tool.result.trim() ? (
          <pre className="b-out">{open ? tool.result : firstLine(tool.result)}</pre>
        ) : null}

        {running ? (
          <p className="tool-running-hint">
            <i className="tool-spin" aria-hidden /> 子代理执行中…
          </p>
        ) : null}

        {open ? <CollapseTail onClick={() => setOpen(false)} /> : null}
      </div>
    </UiSlot>
  )
}
