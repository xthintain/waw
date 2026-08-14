import type { WorkflowNodeProgress, WorkflowNodeRunStatus } from '@waw/shared-types'

type WorkflowNodeStepperProps = {
  nodes?: WorkflowNodeProgress[]
  currentNodeId?: string
}

const STATUS_META: Record<
  WorkflowNodeRunStatus,
  { mark: string; className: string; label: string; pip: string }
> = {
  pending: {
    mark: '',
    className: 'text-gray-400',
    label: 'pending',
    pip: 'border-gray-300 bg-white',
  },
  running: {
    mark: '',
    className: 'text-amber-700',
    label: 'running',
    pip: 'border-amber-500 bg-amber-500 shadow-[0_0_0_3px_rgb(196_92_38/0.22)]',
  },
  completed: {
    mark: '✓',
    className: 'text-lime-700',
    label: 'completed',
    pip: 'border-lime-500 bg-lime-500 text-[9px] text-white',
  },
  failed: {
    mark: '×',
    className: 'text-red-600',
    label: 'failed',
    pip: 'border-red-500 bg-red-500 text-[9px] text-white',
  },
  skipped: {
    mark: '–',
    className: 'text-gray-400',
    label: 'skipped',
    pip: 'border-gray-300 bg-gray-100 text-[9px] text-gray-500',
  },
}

export function WorkflowNodeStepper({ nodes, currentNodeId }: WorkflowNodeStepperProps) {
  if (!nodes || nodes.length === 0) {
    return (
      <div className="ui-accordion-panel max-h-[200px] overflow-y-auto px-3.5 py-3 text-xs text-[var(--color-ink-muted)]">
        节点进度暂不可用
      </div>
    )
  }

  return (
    <div className="ui-accordion-panel max-h-[220px] overflow-y-auto px-3.5 py-3 text-xs">
      <ol className="relative space-y-0">
        {nodes.map((node, index) => {
          const meta = STATUS_META[node.status]
          const isCurrent = node.id === currentNodeId
          const isLast = index === nodes.length - 1
          return (
            <li key={node.id} className="relative flex min-w-0 gap-3 pb-3 last:pb-0">
              {!isLast ? (
                <span
                  className="absolute top-4 bottom-0 left-[0.55rem] w-px bg-[var(--color-line)]"
                  aria-hidden
                />
              ) : null}
              <span
                className={`relative z-[1] mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${meta.pip}`}
              >
                {meta.mark}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="w-4 shrink-0 font-mono text-[10px] text-gray-400">
                    {index + 1}
                  </span>
                  <span
                    className={
                      isCurrent
                        ? 'min-w-0 truncate font-medium text-[var(--color-ink)]'
                        : 'min-w-0 truncate text-gray-700'
                    }
                  >
                    {node.classType}
                  </span>
                  <span className={`ml-auto shrink-0 ${meta.className}`}>{meta.label}</span>
                </div>
                {node.error ? (
                  <div className="mt-0.5 ml-4 truncate text-[11px] text-red-600">{node.error}</div>
                ) : null}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
