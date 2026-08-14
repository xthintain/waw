/** 聊天内工作流结果卡片：默认折叠，展开查看 outputs / 节点摘要 */
import { useState } from 'react'
import type { AssistantWorkflowResultBlock } from '../../lib/workflow-result-block'
import { AccordionChevron } from '../ui/chrome'

const STATUS_LABEL: Record<AssistantWorkflowResultBlock['status'], string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const STATUS_TONE: Record<AssistantWorkflowResultBlock['status'], string> = {
  queued: 'bg-amber-100 text-amber-800',
  running: 'bg-amber-100 text-amber-800',
  completed: 'bg-lime-100 text-lime-800',
  failed: 'bg-red-100 text-red-800',
  cancelled: 'bg-gray-100 text-gray-700',
}

export function WorkflowResultCard({ block }: { block: AssistantWorkflowResultBlock }) {
  const [open, setOpen] = useState(false)
  const progress = block.progress
  const outputKeys = block.outputs ? Object.keys(block.outputs) : []
  const summary =
    block.status === 'failed'
      ? block.error?.trim() || '运行失败'
      : block.status === 'cancelled'
        ? '运行已取消'
        : outputKeys.length > 0
          ? `${outputKeys.length} 个输出 · ${outputKeys.slice(0, 3).join(', ')}${outputKeys.length > 3 ? '…' : ''}`
          : progress
            ? `节点 ${progress.done}/${progress.total}`
            : '工作流结果'

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--color-line)] bg-[var(--color-panel)]/60 text-left shadow-[var(--shadow-field)]">
      <button
        type="button"
        className="ui-accordion-trigger px-3 py-2.5 text-xs text-[var(--color-ink)] hover:bg-[var(--color-panel-deep)]/50"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span aria-hidden className="text-[13px]">
          ⬡
        </span>
        <span className="font-medium not-italic font-[family-name:var(--font-sans)]">
          工作流结果
        </span>
        <span
          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium font-[family-name:var(--font-sans)] ${STATUS_TONE[block.status]}`}
        >
          {STATUS_LABEL[block.status]}
        </span>
        <span className="min-w-0 flex-1 truncate text-[var(--color-ink-muted)] font-[family-name:var(--font-sans)]">
          {summary}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-[var(--color-ink-muted)] font-[family-name:var(--font-mono)]">
          {block.runId.slice(0, 8)}
        </span>
        <AccordionChevron expanded={open} className="text-[var(--color-ink-muted)]" />
      </button>
      {open ? (
        <div className="space-y-2 border-t border-[var(--color-line)] bg-[var(--color-surface)] px-3 py-2.5">
          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px] font-[family-name:var(--font-sans)]">
            <span className="text-[var(--color-ink-muted)]">Run</span>
            <span className="font-mono break-all">{block.runId}</span>
            {block.endedAt ? (
              <>
                <span className="text-[var(--color-ink-muted)]">结束</span>
                <span>{new Date(block.endedAt).toLocaleString()}</span>
              </>
            ) : null}
            {block.sandboxMode ? (
              <>
                <span className="text-[var(--color-ink-muted)]">沙箱</span>
                <span className="font-mono">{block.sandboxMode}</span>
              </>
            ) : null}
            {progress ? (
              <>
                <span className="text-[var(--color-ink-muted)]">进度</span>
                <span>
                  {progress.done}/{progress.total}
                </span>
              </>
            ) : null}
          </div>

          {block.error ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[12px] text-red-800">
              {block.error}
            </div>
          ) : null}

          {block.outputs && outputKeys.length > 0 ? (
            <div>
              <div className="mb-1 text-[11px] font-medium text-[var(--color-ink-muted)] font-[family-name:var(--font-sans)]">
                Outputs
              </div>
              <pre className="max-h-56 overflow-auto rounded-lg bg-[var(--color-ink)] p-2.5 font-mono text-[11px] leading-relaxed text-[#f7efe6]">
                {JSON.stringify(block.outputs, null, 2)}
              </pre>
            </div>
          ) : null}

          {block.nodes && block.nodes.length > 0 ? (
            <div>
              <div className="mb-1 text-[11px] font-medium text-[var(--color-ink-muted)] font-[family-name:var(--font-sans)]">
                节点
              </div>
              <ul className="space-y-1 text-[11px] font-[family-name:var(--font-sans)]">
                {block.nodes.map((n) => (
                  <li
                    key={n.id}
                    className="flex items-center gap-2 rounded-md bg-[var(--color-panel)] px-2 py-1 ring-1 ring-[var(--color-line)]"
                  >
                    <span className="font-mono text-[10px] text-[var(--color-ink-muted)]">
                      #{n.id}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">{n.classType}</span>
                    <span className="text-[var(--color-ink-muted)]">{n.status}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
