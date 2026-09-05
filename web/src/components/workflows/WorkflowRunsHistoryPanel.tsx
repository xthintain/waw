// 工作流 · 运行历史：全宽三栏 — 运行列表 | 分节点卡片 | 节点内容侧栏
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  WorkflowNodeRunStatus,
  WorkflowRunDetail,
  WorkflowRunStatus,
  WorkflowRunSummary,
} from '@waw/shared-types'
import { formatApiError, workflowsApi } from '../../services/api'
import { useUiStore } from '../../stores/ui.store'
import { messagesFromSession } from '../../lib/chat-stream-dispatch'
import { useWorkflowRunStore } from '../../stores/workflow-run.store'
import { buildNodeDisplayList, type NodeDisplayModel } from './node-display'

const STATUS_LABEL: Record<WorkflowRunStatus | WorkflowNodeRunStatus | 'unknown', string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  unknown: '未知',
  pending: '等待',
  skipped: '跳过',
}

const RUN_TONE: Record<WorkflowRunStatus, string> = {
  queued: 'bg-amber-100 text-amber-800',
  running: 'bg-amber-100 text-amber-800',
  completed: 'bg-lime-100 text-lime-800',
  failed: 'bg-red-100 text-red-700',
  cancelled: 'bg-gray-100 text-gray-600',
}

const NODE_TONE: Record<string, string> = {
  pending: 'border-gray-200 bg-white',
  running: 'border-amber-400 bg-amber-50/50',
  completed: 'border-lime-300 bg-lime-50/40',
  failed: 'border-red-300 bg-red-50/50',
  skipped: 'border-gray-200 bg-gray-50 opacity-70',
  unknown: 'border-gray-200 bg-white',
}

function formatTime(iso?: string): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString()
  } catch {
    return iso
  }
}

export function WorkflowRunsHistoryPanel({ active = true }: { active?: boolean }) {
  const openChatSession = useUiStore((s) => s.openChatSession)
  const [runs, setRuns] = useState<WorkflowRunSummary[]>([])
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<WorkflowRunDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const hasLoadedRef = useRef(false)

  const refresh = useCallback(async () => {
    const soft = hasLoadedRef.current
    if (soft) setRefreshing(true)
    else setInitialLoading(true)
    setErr(null)
    try {
      const list = await workflowsApi.listRuns({ limit: 80 })
      setRuns(list)
      hasLoadedRef.current = true
      setSelectedId((prev) => {
        if (prev && list.some((r) => r.id === prev)) return prev
        return list[0]?.id ?? null
      })
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setInitialLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      setSelectedNodeId(null)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    void workflowsApi
      .getRunDetail(selectedId)
      .then((d) => {
        if (cancelled) return
        setDetail(d)
        const nodes = buildNodeDisplayList(d.prompt ?? {}, d.run.nodes)
        setSelectedNodeId(nodes[0]?.id ?? null)
      })
      .catch((e) => {
        if (!cancelled) {
          setDetail(null)
          setErr(formatApiError(e))
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedId])

  // 列表刷新由 WS workflow_run_updated 推送驱动（替代 2s 轮询）：只有列表里还有进行中 run 时才刷新一次
  const lastTerminalRunId = useWorkflowRunStore((s) => s.lastTerminalRunId)
  useEffect(() => {
    if (!active || !lastTerminalRunId) return
    const busy = runs.some((r) => r.status === 'queued' || r.status === 'running')
    if (!busy) return
    void refresh()
  }, [active, lastTerminalRunId, refresh, runs])

  const nodes = useMemo(
    () => (detail ? buildNodeDisplayList(detail.prompt ?? {}, detail.run.nodes) : []),
    [detail],
  )
  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null
  const uiMessages = detail ? messagesFromSession(detail.messages) : []

  return (
    <div className="flex h-full min-h-0 gap-3">
      {/* 运行列表 */}
      <section className="flex w-64 shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] xl:w-72">
        <div className="flex items-center justify-between border-b border-[var(--color-line)] px-3 py-2.5">
          <div>
            <div className="text-sm font-semibold">运行记录</div>
            <div className="text-[11px] text-[var(--color-ink-muted)]">
              {initialLoading && runs.length === 0
                ? '加载中…'
                : refreshing
                  ? `同步中 · ${runs.length} 条`
                  : `${runs.length} 条`}
            </div>
          </div>
          <button
            type="button"
            className="ui-btn-ghost !px-2 !py-1 text-xs"
            onClick={() => void refresh()}
          >
            刷新
          </button>
        </div>
        {err && (
          <div className="border-b border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
            {err}
          </div>
        )}
        <ul
          className={`min-h-0 flex-1 overflow-y-auto transition-opacity duration-200 ${
            refreshing ? 'opacity-75' : 'opacity-100'
          }`}
        >
          {!initialLoading && runs.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-[var(--color-ink-muted)]">
              暂无运行记录
            </li>
          )}
          {runs.map((r) => {
            const active = r.id === selectedId
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(r.id)}
                  className={
                    active
                      ? 'flex w-full flex-col gap-1 border-b border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2.5 text-left'
                      : 'flex w-full flex-col gap-1 border-b border-[var(--color-line)] px-3 py-2.5 text-left hover:bg-[var(--color-panel)]/60'
                  }
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${RUN_TONE[r.status]}`}
                    >
                      {STATUS_LABEL[r.status]}
                    </span>
                    <span className="truncate font-mono text-[10px] text-[var(--color-ink-muted)]">
                      {r.id.slice(0, 8)}…
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--color-ink-muted)]">
                    {formatTime(r.createdAt)}
                    {r.progress ? ` · ${r.progress.done}/${r.progress.total}` : ''}
                  </div>
                </button>
              </li>
            )
          })}
        </ul>
      </section>

      {/* 分节点主区 */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)]">
        {!selectedId && (
          <div className="flex flex-1 items-center justify-center text-sm text-[var(--color-ink-muted)]">
            选择左侧一条运行记录
          </div>
        )}
        {selectedId && detailLoading && (
          <div className="px-5 py-8 text-sm text-orange-800">加载详情…</div>
        )}
        {selectedId && !detailLoading && detail && (
          <>
            <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-[var(--color-line)] px-4 py-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs font-medium ${RUN_TONE[detail.run.status]}`}
                  >
                    {STATUS_LABEL[detail.run.status]}
                  </span>
                  <span className="font-mono text-xs text-[var(--color-ink-muted)]">
                    {detail.run.id}
                  </span>
                  <span className="text-xs text-[var(--color-ink-muted)]">
                    {nodes.length} 个节点
                  </span>
                </div>
                <div className="mt-1 text-sm">
                  会话：{detail.sessionTitle ?? `${detail.run.sessionId.slice(0, 10)}…`}
                </div>
                {detail.run.error && (
                  <div className="mt-1 text-xs text-red-600">{detail.run.error}</div>
                )}
              </div>
              <button
                type="button"
                className="ui-btn-primary shrink-0"
                onClick={() => openChatSession(detail.run.sessionId)}
              >
                打开会话
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="mb-3 text-xs font-medium tracking-wide text-[var(--color-ink-muted)] uppercase">
                节点（点击查看脚本 / 入参）
              </div>
              {nodes.length === 0 ? (
                <p className="text-sm text-[var(--color-ink-muted)]">无节点数据</p>
              ) : (
                <ol className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                  {nodes.map((n, i) => (
                    <li key={n.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedNodeId(n.id)}
                        className={`flex w-full flex-col rounded-xl border p-3 text-left transition ${
                          NODE_TONE[n.status] ?? NODE_TONE.unknown
                        } ${
                          selectedNodeId === n.id
                            ? 'ring-2 ring-[var(--color-accent)] ring-offset-1'
                            : 'hover:border-[var(--color-line-strong)]'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-gray-400">#{i + 1}</span>
                          <span className="font-semibold text-[var(--color-ink)]">
                            {n.classType}
                          </span>
                          {n.toolName && (
                            <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] text-[var(--color-ink-muted)] ring-1 ring-[var(--color-line)]">
                              {n.toolName}
                            </span>
                          )}
                          <span className="ml-auto text-[11px] text-[var(--color-ink-muted)]">
                            {STATUS_LABEL[n.status] ?? n.status}
                          </span>
                        </div>
                        {n.kind === 'script' && n.primaryText && (
                          <pre className="mt-2 max-h-24 overflow-hidden rounded-lg bg-[var(--color-ink)]/95 p-2 font-mono text-[11px] leading-relaxed text-lime-100">
                            {n.primaryText}
                          </pre>
                        )}
                        {n.kind !== 'script' && n.primaryText && (
                          <p className="mt-2 line-clamp-3 text-xs text-[var(--color-ink-muted)]">
                            {n.primaryText}
                          </p>
                        )}
                        {n.error && <p className="mt-2 truncate text-xs text-red-600">{n.error}</p>}
                      </button>
                    </li>
                  ))}
                </ol>
              )}

              {detail.run.outputs && Object.keys(detail.run.outputs).length > 0 && (
                <div className="mt-6">
                  <div className="mb-2 text-xs font-medium tracking-wide text-[var(--color-ink-muted)] uppercase">
                    Run 输出
                  </div>
                  <pre className="max-h-48 overflow-auto rounded-xl bg-[var(--color-panel)] p-3 font-mono text-[11px]">
                    {JSON.stringify(detail.run.outputs, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {/* 节点内容侧栏 */}
      <aside className="flex w-[min(100%,22rem)] shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)] xl:w-[26rem]">
        <div className="border-b border-[var(--color-line)] px-4 py-2.5">
          <div className="text-sm font-semibold text-[var(--color-ink)]">节点详情</div>
          <div className="text-[11px] text-[var(--color-ink-muted)]">
            {selectedNode
              ? `${selectedNode.classType} · ${selectedNode.id}`
              : '选中中间节点后在此查看脚本与入参'}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {!selectedNode && <p className="text-sm text-[var(--color-ink-muted)]">尚未选择节点</p>}
          {selectedNode && (
            <NodeInspector
              node={selectedNode}
              runOutput={
                selectedNode.classType === 'Output' && detail?.run.outputs
                  ? detail.run.outputs
                  : undefined
              }
            />
          )}
        </div>

        <div className="flex max-h-[40%] min-h-0 flex-col border-t border-[var(--color-line)] bg-[var(--color-surface)]">
          <div className="shrink-0 px-4 py-2 text-xs font-medium tracking-wide text-[var(--color-ink-muted)] uppercase">
            会话对话
          </div>
          <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 pb-3">
            {uiMessages.length === 0 ? (
              <li className="px-1 text-xs text-[var(--color-ink-muted)]">暂无对话记录</li>
            ) : (
              uiMessages.map((m) => (
                <li
                  key={m.id}
                  className={
                    m.role === 'user'
                      ? 'rounded-lg bg-[var(--color-ink)] px-2.5 py-1.5 text-xs text-white'
                      : 'rounded-lg bg-[var(--color-panel)] px-2.5 py-1.5 text-xs text-[var(--color-ink)]'
                  }
                >
                  <div className="mb-0.5 text-[10px] opacity-50">{m.role}</div>
                  <div className="line-clamp-6 whitespace-pre-wrap break-words">{m.text}</div>
                </li>
              ))
            )}
          </ul>
        </div>
      </aside>
    </div>
  )
}

function NodeInspector({
  node,
  runOutput,
}: {
  node: NodeDisplayModel
  runOutput?: Record<string, unknown>
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 text-xs">
        <span className="rounded-md bg-white px-2 py-0.5 font-medium ring-1 ring-[var(--color-line)]">
          {STATUS_LABEL[node.status] ?? node.status}
        </span>
        {node.toolName && (
          <span className="rounded-md bg-white px-2 py-0.5 font-mono ring-1 ring-[var(--color-line)]">
            {node.toolName}
          </span>
        )}
        {node.kind === 'script' && (
          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-amber-800">脚本节点</span>
        )}
      </div>

      {(node.startedAt || node.endedAt) && (
        <div className="text-[11px] text-[var(--color-ink-muted)]">
          {node.startedAt && <div>开始 {formatTime(node.startedAt)}</div>}
          {node.endedAt && <div>结束 {formatTime(node.endedAt)}</div>}
        </div>
      )}

      {node.error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {node.error}
        </div>
      )}

      <div>
        <div className="mb-1.5 text-xs font-medium text-[var(--color-ink-muted)]">
          {node.primaryLabel}
        </div>
        {node.primaryText ? (
          <pre
            className={
              node.kind === 'script'
                ? 'max-h-[min(50vh,28rem)] overflow-auto rounded-xl bg-[#0f1419] p-3 font-mono text-[12px] leading-relaxed text-lime-100'
                : 'max-h-[min(40vh,20rem)] overflow-auto rounded-xl bg-white p-3 font-mono text-[11px] leading-relaxed text-[var(--color-ink)] ring-1 ring-[var(--color-line)]'
            }
          >
            {node.primaryText}
          </pre>
        ) : (
          <p className="text-xs text-[var(--color-ink-muted)]">无字面量内容（可能来自上游连线）</p>
        )}
      </div>

      <div>
        <div className="mb-1.5 text-xs font-medium text-[var(--color-ink-muted)]">全部入参</div>
        <pre className="max-h-48 overflow-auto rounded-xl bg-white p-3 font-mono text-[11px] ring-1 ring-[var(--color-line)]">
          {JSON.stringify(node.inputsPreview, null, 2)}
        </pre>
      </div>

      {runOutput && (
        <div>
          <div className="mb-1.5 text-xs font-medium text-[var(--color-ink-muted)]">Run 输出</div>
          <pre className="max-h-40 overflow-auto rounded-xl bg-white p-3 font-mono text-[11px] ring-1 ring-[var(--color-line)]">
            {JSON.stringify(runOutput, null, 2)}
          </pre>
        </div>
      )}
    </div>
  )
}
