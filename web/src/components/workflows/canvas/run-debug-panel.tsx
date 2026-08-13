import type { WorkflowRunStatus, WorkflowRunSummary } from '@waw/shared-types'

export type RunDebugPanelProps = {
  run: WorkflowRunSummary | null
  info: string | null
  err: string | null
}

const STATUS_LABEL: Record<WorkflowRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const STATUS_DOT: Record<WorkflowRunStatus, string> = {
  queued: 'bg-amber-400',
  running: 'bg-sky-500',
  completed: 'bg-emerald-500',
  failed: 'bg-red-500',
  cancelled: 'bg-gray-400',
}

function getProgress(run: WorkflowRunSummary | null): { done: number; total: number } {
  if (!run) return { done: 0, total: 0 }
  if (run.progress) return run.progress
  const total = run.nodes?.length ?? 0
  const done = run.nodes?.filter((node) => node.status === 'completed').length ?? 0
  return { done, total }
}

export function RunDebugPanel({ run, info, err }: RunDebugPanelProps): JSX.Element {
  const progress = getProgress(run)
  const currentNode =
    run?.nodes?.find((node) => node.id === run.currentNodeId) ??
    run?.nodes?.find((node) => node.status === 'running')
  const displayError = err ?? run?.error ?? null

  return (
    <aside className="flex h-full min-h-0 w-full flex-col border-l border-[var(--color-line)] bg-[var(--color-panel)]/40">
      <div className="shrink-0 border-b border-[var(--color-line)] px-3 py-2">
        <h3 className="text-sm font-semibold text-[var(--color-ink)]">运行调试</h3>
        <p className="mt-0.5 text-xs text-[var(--color-ink-muted)]">Run 状态、进度与输出</p>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        {run ? (
          <section className="space-y-2">
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[run.status]}`} />
              <span className="font-medium text-[var(--color-ink)]">
                {STATUS_LABEL[run.status]}
              </span>
              {run.sandboxMode ? (
                <span className="rounded bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-ink-muted)] ring-1 ring-[var(--color-line)]">
                  {run.sandboxMode}
                </span>
              ) : null}
            </div>

            <dl className="space-y-1.5 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--color-ink-muted)]">Run ID</dt>
                <dd className="truncate font-mono text-[var(--color-ink)]">{run.id}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--color-ink-muted)]">进度</dt>
                <dd className="tabular-nums text-[var(--color-ink)]">
                  {progress.total > 0 ? `${progress.done}/${progress.total}` : '未知'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="shrink-0 text-[var(--color-ink-muted)]">当前节点</dt>
                <dd className="truncate text-right font-mono text-[var(--color-ink)]">
                  {run.currentNodeId ?? currentNode?.id ?? '—'}
                  {currentNode?.classType ? (
                    <span className="ml-1 text-[var(--color-ink-muted)]">
                      ({currentNode.classType})
                    </span>
                  ) : null}
                </dd>
              </div>
            </dl>
          </section>
        ) : (
          <p className="text-xs text-[var(--color-ink-muted)]">
            尚未提交 Run。校验通过后点击「运行」。
          </p>
        )}

        {info ? (
          <p className="rounded-lg border border-lime-200 bg-lime-50 px-2.5 py-2 text-xs text-lime-800">
            {info}
          </p>
        ) : null}

        {displayError ? (
          <p className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-700">
            {displayError}
          </p>
        ) : null}

        {run?.outputs && Object.keys(run.outputs).length > 0 ? (
          <section>
            <div className="mb-1 text-xs font-medium text-[var(--color-ink-muted)]">outputs</div>
            <pre className="max-h-64 overflow-auto rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] p-2 font-mono text-[11px] leading-relaxed text-[var(--color-ink)]">
              {JSON.stringify(run.outputs, null, 2)}
            </pre>
          </section>
        ) : null}
      </div>
    </aside>
  )
}
