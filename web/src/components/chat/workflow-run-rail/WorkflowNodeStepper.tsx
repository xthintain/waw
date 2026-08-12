import type { WorkflowNodeProgress, WorkflowNodeRunStatus } from '@waw/shared-types'

type WorkflowNodeStepperProps = {
  nodes?: WorkflowNodeProgress[]
  currentNodeId?: string
}

const STATUS_META: Record<
  WorkflowNodeRunStatus,
  { mark: string; className: string; label: string }
> = {
  pending: { mark: '○', className: 'text-gray-400', label: 'pending' },
  running: { mark: '●', className: 'text-sky-600', label: 'running' },
  completed: { mark: '✓', className: 'text-emerald-600', label: 'completed' },
  failed: { mark: '×', className: 'text-red-600', label: 'failed' },
  skipped: { mark: '–', className: 'text-gray-400', label: 'skipped' },
}

export function WorkflowNodeStepper({ nodes, currentNodeId }: WorkflowNodeStepperProps) {
  if (!nodes || nodes.length === 0) {
    return (
      <div className="max-h-[200px] overflow-y-auto border-t bg-gray-50 px-3 py-2 text-xs text-gray-500">
        节点进度暂不可用
      </div>
    )
  }

  return (
    <div className="max-h-[200px] overflow-y-auto border-t bg-gray-50 px-3 py-2 text-xs">
      <ol className="space-y-1.5">
        {nodes.map((node, index) => {
          const meta = STATUS_META[node.status]
          const isCurrent = node.id === currentNodeId
          return (
            <li key={node.id} className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-5 shrink-0 text-right font-mono text-gray-400">{index + 1}</span>
                <span className={`w-4 shrink-0 text-center ${meta.className}`}>{meta.mark}</span>
                <span
                  className={
                    isCurrent
                      ? 'min-w-0 truncate font-medium text-gray-900'
                      : 'min-w-0 truncate text-gray-700'
                  }
                >
                  {node.classType}
                </span>
                <span className={`ml-auto shrink-0 ${meta.className}`}>{meta.label}</span>
              </div>
              {node.error ? (
                <div className="ml-11 mt-0.5 truncate text-[11px] text-red-600">{node.error}</div>
              ) : null}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
