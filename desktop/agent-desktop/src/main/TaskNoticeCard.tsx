import { useState } from 'react'
import { openTaskPanel } from '../agent/task-panel-store'
import type { TaskNotice } from '../lib/task-notice'
import { UiSlot } from '../plugin/UiSlot'

/**
 * A settled task's message, drawn as the runtime's card instead of a person's
 * bubble.
 *
 * The text stays verbatim (it is what the model read, and what the JSONL
 * holds), but the header names the runtime and the row opens the panel on the
 * task it names — the "ticket" for the work that happened behind the chat.
 */
export function TaskNoticeCard({ notice }: { notice: TaskNotice }) {
  const [open, setOpen] = useState(false)
  const first = notice.taskIds[0]
  const preview = notice.details.slice(0, open ? notice.details.length : 3)

  return (
    <UiSlot id="transcript.task-notice">
      <div className="bgt-notice" data-tone={notice.tone}>
        <div className="bgt-notice-head">
          <span className="bgt-dot" data-tone={notice.tone} aria-hidden="true" />
          <span className="bgt-notice-title">{notice.title}</span>
          <span className="bgt-notice-count">
            {notice.taskIds.length > 1 ? `${notice.taskIds.length} 个任务` : '后台任务'}
          </span>
          <button
            type="button"
            className="bgt-notice-toggle"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? '收起' : '详情'}
          </button>
          {first ? (
            <button type="button" className="bgt-notice-open" onClick={() => openTaskPanel(first)}>
              查看输出
            </button>
          ) : null}
        </div>
        {preview.length > 0 ? (
          <div className="bgt-notice-body">
            {preview.map((line, index) => (
              <p key={`${index}-${line}`}>{line}</p>
            ))}
          </div>
        ) : null}
      </div>
    </UiSlot>
  )
}
