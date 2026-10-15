import { useState } from 'react'
import { toolLabel } from '../fixtures'
import type { ToolCard } from '../types'

/** 对齐 web ToolExecutionCard：可折叠参数/结果、状态徽标、动作描述优先。 */
export function ToolRow({ tool }: { tool: ToolCard }) {
  const [open, setOpen] = useState(false)
  const [argsOpen, setArgsOpen] = useState(false)
  const [resultOpen, setResultOpen] = useState(true)
  const running = tool.status === 'running'
  const done = tool.status === 'done'
  const action =
    tool.description?.trim() && tool.description !== tool.name ? tool.description : null
  const displayName = toolLabel(tool.name)

  return (
    <div className={`tool-card${running ? ' is-run' : done ? ' is-done' : ''}`}>
      <button
        type="button"
        className="tool-card-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-card-icon" aria-hidden>
          ⌘
        </span>
        {action ? (
          <span className={`tool-card-action${running ? ' breathe' : ''}`}>{action}</span>
        ) : (
          <code className="tool-card-name">{displayName}</code>
        )}
        {action ? <code className="tool-card-name muted">{displayName}</code> : null}
        <span className="tool-card-meta">
          <span className={`tool-badge ${running ? 'run' : 'ok'}`}>
            {running ? (
              <>
                <i className="tool-spin" aria-hidden />
                运行中
              </>
            ) : (
              '完成'
            )}
          </span>
          <span className="tool-chevron" data-open={open ? '1' : '0'}>
            ▾
          </span>
        </span>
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
  )
}
