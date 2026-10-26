import { useState } from 'react'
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
  const running = tool.status === 'running'
  const failed = tool.status === 'error'
  const done = tool.status === 'done' || failed
  const { summary, command } = cardCopy(tool)
  const displayName = toolLabel(tool.name)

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
