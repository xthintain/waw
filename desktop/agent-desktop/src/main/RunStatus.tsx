/** 对齐 web ChatStatusBar：运行中指示 + 阶段 + 耗时；有工具时展示当前工具卡摘要。 */
import { useEffect, useState } from 'react'
import { toolLabel } from '../fixtures'
import { useDesktop } from '../store'
import type { ToolCard } from '../types'

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  const m = Math.floor(s / 60)
  const rest = Math.round(s % 60)
  return `${m}:${String(rest).padStart(2, '0')}`
}

function activeTool(tools: ToolCard[]): ToolCard | null {
  for (let i = tools.length - 1; i >= 0; i -= 1) {
    if (tools[i].status === 'running') return tools[i]
  }
  return null
}

export function RunStatus() {
  const { state, session } = useDesktop()
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!state.running) return
    const id = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(id)
  }, [state.running])

  if (!state.running && !state.runPhase) return null

  const elapsed = state.runStartedAt != null ? Math.max(0, now - state.runStartedAt) : 0

  const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant')
  const tool = state.running && lastAssistant ? activeTool(lastAssistant.tools) : null
  const action =
    tool?.description?.trim() && tool.description !== tool.name ? tool.description : null

  return (
    <div className="run-status" role="status" aria-live="polite" data-tool={tool ? '1' : undefined}>
      {state.running ? <i className="run-status-spin" aria-hidden /> : null}
      {tool ? (
        <div className="run-status-tool">
          <span className="run-status-tool-mark" aria-hidden>
            ⌘
          </span>
          {action ? (
            <span className="run-status-tool-action">{action}</span>
          ) : (
            <code className="run-status-tool-name">{toolLabel(tool.name)}</code>
          )}
          {action ? (
            <code className="run-status-tool-name muted">{toolLabel(tool.name)}</code>
          ) : null}
          <span className="tool-badge run">运行中</span>
        </div>
      ) : (
        <span className="run-status-label">
          {state.running ? state.runPhase || '生成中' : state.runPhase || '已完成'}
        </span>
      )}
      {state.runStartedAt != null ? (
        <span className="run-status-time">{formatDuration(elapsed)}</span>
      ) : null}
    </div>
  )
}
