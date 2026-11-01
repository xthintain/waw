import { useState } from 'react'
import type { ToolHookReport } from '@waw/shared-types'
import { toolLabel } from '../fixtures'
import { UiSlot } from '../plugin/UiSlot'
import type { ToolCard } from '../types'

/** Headline is the model's description. A missing one is an error, never a fixed sentence. */
function cardCopy(tool: ToolCard): { summary: string; command: string } {
  const command = tool.args.trim()
  const raw = tool.description.trim()
  if (tool.status === 'error') {
    return { summary: raw || '缺少 description', command }
  }
  const summary = raw && raw !== tool.name && raw !== command ? raw : ''
  return { summary, command: command && command !== summary ? command : '' }
}

/** 对齐 web ToolExecutionCard：说明在上、命令在下，折叠在左侧。 */
export function ToolRow({ tool }: { tool: ToolCard }) {
  const [open, setOpen] = useState(false)
  const [argsOpen, setArgsOpen] = useState(false)
  const [resultOpen, setResultOpen] = useState(true)
  const [hooksOpen, setHooksOpen] = useState(false)
  const running = tool.status === 'running'
  const failed = tool.status === 'error'
  const done = tool.status === 'done' || failed
  const { summary, command } = cardCopy(tool)
  const displayName = toolLabel(tool.name)
  const hooks = tool.hooks ?? []
  const hookDetails = hooks.filter((h) => h.detail)

  return (
    <UiSlot id="tool.row">
      <div className={`tool-card${running ? ' is-run' : done ? ' is-done' : ''}`}>
        <button
          type="button"
          className={`tool-card-head${command ? ' has-sub' : ''}`}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="tool-chevron" data-open={open ? '1' : '0'} aria-hidden>
            ▾
          </span>
          <span className="tool-card-main">
            <span className={`tool-card-action${running ? ' breathe' : ''}`}>{summary}</span>
            <code className="tool-card-name">{displayName}</code>
          </span>
          <span className="tool-card-meta">
            <span className={`tool-badge ${running ? 'run' : failed ? 'err' : 'ok'}`}>
              {running ? (
                <>
                  <i className="tool-spin" aria-hidden />
                  Running
                </>
              ) : failed ? (
                'Error'
              ) : (
                'Done'
              )}
            </span>
          </span>
          {command ? <span className="tool-card-cmd">{command}</span> : null}
        </button>

        {hooks.length > 0 ? (
          <div className="tool-hooks">
            {hooks.map((hook) => (
              <HookChip key={hook.pluginId} report={hook} />
            ))}
          </div>
        ) : null}

        {open ? (
          <div className="tool-card-body">
            <div className="tool-block">
              <button
                type="button"
                className="tool-block-toggle"
                aria-expanded={argsOpen}
                onClick={() => setArgsOpen((v) => !v)}
              >
                <span data-open={argsOpen ? '1' : '0'}>▸</span>
                参数
              </button>
              {argsOpen ? <pre className="tool-pre">{tool.args || '—'}</pre> : null}
            </div>
            {hookDetails.length > 0 ? (
              <div className="tool-block">
                <button
                  type="button"
                  className="tool-block-toggle"
                  aria-expanded={hooksOpen}
                  onClick={() => setHooksOpen((v) => !v)}
                >
                  <span data-open={hooksOpen ? '1' : '0'}>▸</span>
                  Hook 详情
                </button>
                {hooksOpen ? (
                  <pre className="tool-pre">{hookDetails.map((h) => h.detail).join('\n\n')}</pre>
                ) : null}
              </div>
            ) : null}
            {done ? (
              <div className="tool-block">
                <button
                  type="button"
                  className="tool-block-toggle"
                  aria-expanded={resultOpen}
                  onClick={() => setResultOpen((v) => !v)}
                >
                  <span data-open={resultOpen ? '1' : '0'}>▸</span>
                  结果
                </button>
                {resultOpen ? <pre className="tool-pre">{tool.result || '—'}</pre> : null}
              </div>
            ) : (
              <p className="tool-running-hint">
                <i className="tool-spin" aria-hidden /> 执行中…
              </p>
            )}
          </div>
        ) : null}
      </div>
    </UiSlot>
  )
}

/**
 * One post-tool guard report, aligned with the web agent's `HookStatusChip`.
 *
 * The chip is the report; the injected text (failures only) is already part of
 * the tool output below it, so nothing here is duplicated into the model.
 */
function HookChip({ report }: { report: ToolHookReport }) {
  const label = report.status === 'fail' ? '问题' : report.status === 'skip' ? '跳过' : '通过'
  return (
    <span className={`hook-chip ${report.status}`} title={report.detail ?? report.summary}>
      <span className="hook-chip-name">{report.name}</span>
      <span className="hook-chip-status">{label}</span>
      <span className="hook-chip-summary">{report.summary}</span>
      {report.inject ? <span className="hook-chip-inject">已注入</span> : null}
    </span>
  )
}
