/**
 * The console pane: this conversation's tool calls, newest last.
 *
 * It has no stream of its own — the TUI kernel has no raw stdout channel to
 * the desktop — so it shows the calls and their results, which is what the
 * kernel does expose. The 100-call window keeps a long session's DOM small;
 * the transcript above the stage is still the full record.
 */
import { useDesktop } from '../../store'
import { useStickToBottom } from '../../lib/use-stick-to-bottom'
import { toolLabel } from '../../fixtures'
import type { ToolCard } from '../../types'

const WINDOW = 100
const RESULT_LINES = 6
const RESULT_CHARS = 600

const STATUS_TEXT: Record<ToolCard['status'], string> = {
  running: '运行中',
  done: '完成',
  error: '失败',
}

export function ConsoleSurface() {
  const { session } = useDesktop()
  const tools = session.messages.flatMap((message) => message.tools).slice(-WINDOW)
  // Follow the tail while output arrives, but never yank the view back from
  // someone reading an earlier call: the shared hook detaches on an upward
  // scroll and re-attaches at the bottom (or via the jump button).
  const signature = tools
    .map((tool) => `${tool.id}:${tool.status}:${tool.result?.length ?? 0}`)
    .join('|')
  const { listRef, onScroll, showJump, jumpToBottom } = useStickToBottom([signature], session.id)

  if (tools.length === 0) {
    return (
      <p className="surface-empty" aria-label="控制台">
        还没有工具调用。
      </p>
    )
  }

  return (
    <div className="console-wrap">
      <div className="console-scroll" ref={listRef} onScroll={onScroll}>
        <ol className="console" aria-label="控制台">
          {tools.map((tool) => (
            <li key={tool.id} className="console-row" data-status={tool.status}>
              <div className="console-head">
                <span className="console-dot" aria-hidden="true" />
                <span className="console-name">{toolLabel(tool.name)}</span>
                <span className="console-tool">{tool.name}</span>
                <span className="console-status">{STATUS_TEXT[tool.status]}</span>
                {tool.durationMs !== undefined ? (
                  <span className="console-time">{formatMs(tool.durationMs)}</span>
                ) : null}
              </div>
              {tool.description || tool.args ? (
                <div className="console-desc">{tool.description || tool.args}</div>
              ) : null}
              {tool.result ? <pre className="console-out">{preview(tool.result)}</pre> : null}
            </li>
          ))}
        </ol>
      </div>
      {showJump ? (
        <button
          type="button"
          className="console-jump"
          onClick={jumpToBottom}
          title="跳到最新"
          aria-label="跳到控制台底部"
        >
          <span aria-hidden>↓</span> 最新
        </button>
      ) : null}
    </div>
  )
}

function preview(result: string): string {
  const text = result.length > RESULT_CHARS ? `${result.slice(0, RESULT_CHARS)}\n…` : result
  const lines = text.split('\n')
  if (lines.length <= RESULT_LINES) return text
  return `${lines.slice(0, RESULT_LINES).join('\n')}\n… 共 ${lines.length} 行`
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}
