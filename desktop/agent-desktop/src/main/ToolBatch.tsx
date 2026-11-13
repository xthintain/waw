import { useState } from 'react'
import { batchHookBadge } from '../lib/tool-hooks'
import type { ToolCard } from '../types'
import { UiSlot } from '../plugin/UiSlot'
import { CollapseTail } from './CollapseTail'
import { SubagentCard } from './SubagentCard'
import { ToolRow } from './ToolRow'

/**
 * 连续工具进同一折叠栏，直到中间出现正文或其他打断。
 * 不再每 5 个硬拆——否则第 6–10 会看起来像「又折进上一栏」或栏粘连。
 * 有正文穿插时由上层按时间线分段后再各调一次本组件。
 */
export function ToolBatchList({ tools }: { tools: ToolCard[] }) {
  if (tools.length === 0) return null
  return (
    <UiSlot id="tool.batch">
      <div className="tools">
        <ToolBatch tools={tools} />
      </div>
    </UiSlot>
  )
}

function ToolBatch({ tools }: { tools: ToolCard[] }) {
  const running = tools.some((tool) => tool.status === 'running')
  const failed = tools.some((tool) => tool.status === 'error')
  // A fan-out is the point of the turn, not a detail behind "ran N tools":
  // open the batch so the subagent card is visible without a click.
  const [open, setOpen] = useState(() => tools.some((tool) => tool.name === 'cmd::subagent'))

  const count = tools.length
  const label = count === 1 ? 'ran 1 tool' : `ran ${count} tools`
  // Guard reports are drawn inside the card; the closed bar has to say that
  // one of them found a problem, or the user never opens it to look.
  const hookBadge = batchHookBadge(tools)

  return (
    <div className={`tool-batch${running ? ' is-run' : ''}${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="tool-batch-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-chevron" data-open={open ? '1' : '0'} aria-hidden>
          ▾
        </span>
        <span className="tool-batch-label">
          <span className="tool-batch-mark" aria-hidden>
            ⌘
          </span>
          {label}
        </span>
        <span className="tool-batch-meta">
          {hookBadge ? (
            <span
              className={`tool-batch-hook ${hookBadge.tone}`}
              title={hookBadge.title}
              data-tone={hookBadge.tone}
            >
              {hookBadge.label}
            </span>
          ) : null}
          {running ? (
            <span className="tool-badge run">
              <i className="tool-spin" aria-hidden />
              Running
            </span>
          ) : failed ? (
            <span className="tool-badge err">Error</span>
          ) : (
            <span className="tool-badge ok">Done</span>
          )}
        </span>
      </button>
      {open ? (
        <div className="tool-batch-body">
          {tools.map((tool) =>
            // A subagent fan-out gets its own card: the generic row can only
            // dump the JSON answer, and that is the one thing the reader needs
            // broken into children.
            tool.name === 'cmd::subagent' ? (
              <SubagentCard key={tool.id} tool={tool} />
            ) : (
              <ToolRow key={tool.id} tool={tool} />
            ),
          )}
        </div>
      ) : null}
      {open ? <CollapseTail onClick={() => setOpen(false)} /> : null}
    </div>
  )
}
