import type { WorkflowRunStatus, WorkflowRunSummary } from '@waw/shared-types'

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
  running: 'bg-sky-500',
  completed: 'bg-emerald-500',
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
  const canDismiss = run?.status === 'failed' || run?.status === 'cancelled'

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
      className="relative min-h-8 cursor-pointer border-t bg-white px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${run ? STATUS_DOT[run.status] : 'bg-gray-300'}`}
        />
        <span className="shrink-0 font-medium text-gray-900">
          {run ? RUN_LABEL[run.status] : 'syncing'}
        </span>
        <span className="min-w-0 truncate text-gray-600">
          {currentNode?.classType ?? '工作流进度'}
        </span>
        <span className="shrink-0 text-gray-400">
          {progress.total > 0 ? `${progress.done}/${progress.total}` : '进度未知'}
        </span>
        {run?.sandboxMode ? (
          <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] text-gray-500">
            {run.sandboxMode}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {canCancel ? (
            <button
              type="button"
              className="rounded border border-red-200 px-2 py-0.5 text-red-700 hover:bg-red-50"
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
              className="rounded px-1.5 py-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
              aria-label="关闭工作流进度"
              onClick={(event) => {
                event.stopPropagation()
                onDismiss()
              }}
            >
              ×
            </button>
          ) : null}
          <span className="w-4 text-center text-gray-400">{expanded ? '▴' : '▾'}</span>
        </div>
      </div>
      <div className="absolute inset-x-0 bottom-0 h-px bg-gray-100">
        <div className="h-px bg-sky-500 transition-all" style={{ width: `${percent}%` }} />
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
