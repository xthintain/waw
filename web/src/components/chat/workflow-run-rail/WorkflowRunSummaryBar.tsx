import type { WorkflowRunStatus, WorkflowRunSummary } from '@waw/shared-types'
import { AccordionChevron, btnDangerClass, btnGhostClass } from '../../ui/chrome'

type WorkflowRunSummaryBarProps = {
  run: WorkflowRunSummary | null
  expanded: boolean
  onToggle: () => void
  onCancel: () => void
  onDismiss: () => void
}

const RUN_LABEL: Record<WorkflowRunStatus, string> = {
  queued: 'queued',
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
}

const STATUS_DOT: Record<WorkflowRunStatus, string> = {
  queued: 'bg-amber-400',
  running: 'bg-amber-500',
  completed: 'bg-lime-500',
  failed: 'bg-red-500',
  cancelled: 'bg-gray-400',
}

export function WorkflowRunSummaryBar({
  run,
  expanded,
  onToggle,
  onCancel,
  onDismiss,
}: WorkflowRunSummaryBarProps) {
  const currentNode =
    run?.nodes?.find((node) => node.id === run.currentNodeId) ??
    run?.nodes?.find((node) => node.status === 'running')
  const progress = getProgress(run)
  const percent = progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : 0
  const canCancel = run?.status === 'queued' || run?.status === 'running'
  const canDismiss =
    run?.status === 'completed' || run?.status === 'failed' || run?.status === 'cancelled'

  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onToggle()
        }
      }}
      className="relative cursor-pointer border-t border-[var(--color-line)] bg-[linear-gradient(180deg,#f7f9fb_0%,#ffffff_100%)] px-3.5 py-2.5 text-xs text-[var(--color-ink-muted)] transition hover:bg-[var(--color-panel)]"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ring-2 ring-white ${run ? STATUS_DOT[run.status] : 'bg-gray-300'}`}
        />
        <span className="shrink-0 font-semibold tracking-wide text-[var(--color-ink)] uppercase">
          {run ? RUN_LABEL[run.status] : 'syncing'}
        </span>
        <span className="min-w-0 truncate">{currentNode?.classType ?? '工作流进度'}</span>
        <span className="shrink-0 tabular-nums text-gray-400">
          {progress.total > 0 ? `${progress.done}/${progress.total}` : '进度未知'}
        </span>
        {run?.sandboxMode ? (
          <span className="shrink-0 rounded-md bg-[var(--color-panel-deep)] px-1.5 py-0.5 font-mono text-[11px] text-gray-500">
            {run.sandboxMode}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {canCancel ? (
            <button
              type="button"
              className={btnDangerClass + ' !px-2 !py-0.5 text-[11px]'}
              onClick={(event) => {
                event.stopPropagation()
                onCancel()
              }}
            >
              取消
            </button>
          ) : null}
          {canDismiss ? (
            <button
              type="button"
              className={btnGhostClass + ' !px-1.5 !py-0.5 text-gray-400'}
              aria-label="关闭工作流进度"
              onClick={(event) => {
                event.stopPropagation()
                onDismiss()
              }}
            >
              ×
            </button>
          ) : null}
          <AccordionChevron expanded={expanded} className="text-gray-400" />
        </div>
      </div>
      <div className="absolute inset-x-3 bottom-0 h-[2px] overflow-hidden rounded-full bg-[var(--color-panel-deep)]">
        <div
          className="h-full rounded-full bg-amber-500 transition-all duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  )
}

function getProgress(run: WorkflowRunSummary | null): { done: number; total: number } {
  if (!run) return { done: 0, total: 0 }
  if (run.progress) return run.progress
  const total = run.nodes?.length ?? 0
  const done = run.nodes?.filter((node) => node.status === 'completed').length ?? 0
  return { done, total }
}
