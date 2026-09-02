// 工程树页：三栏布局（侧栏由 AppLayout 提供；本页为主区）。
// P0：工程选择 + commit 树渲染 + 节点详情 + 新建快照。
import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatApiError } from '../../services/api'
import { treeApi, MOCK_TREE_ROOT } from '../../services/tree-api'
import { useEngineeringTreeStore } from '../../stores/engineering-tree.store'
import type { TreeSnapshotNode } from '../../stores/tree-types'

function shortHash(id: string): string {
  return id.replace(/^sha256:/, '').slice(0, 8)
}

function timeLabel(ms: number): string {
  const diff = Date.now() - ms
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`
  return `${Math.floor(diff / 86400_000)} 天前`
}

/** 把 bdy-core 原始节点装饰为 UI 节点（含 parentId 归一化 + 时间标签）。 */
export function decorateNodes(
  raws: {
    commitId: string
    parentId?: string
    branch: string
    seq: number
    message: string
    timeMs: number
  }[],
): TreeSnapshotNode[] {
  return raws.map((n) => ({
    id: n.commitId,
    parentId: n.parentId || null,
    branch: n.branch,
    seq: n.seq,
    message: n.message,
    timeLabel: timeLabel(n.timeMs),
  }))
}

export function EngineeringTreePage() {
  const workspaceId = useEngineeringTreeStore((s) => s.workspaceId)
  const setWorkspace = useEngineeringTreeStore((s) => s.setWorkspace)
  const nodes = useEngineeringTreeStore((s) => s.nodes)
  const setNodes = useEngineeringTreeStore((s) => s.setNodes)
  const selectedNodeId = useEngineeringTreeStore((s) => s.selectedNodeId)
  const setSelectedNodeId = useEngineeringTreeStore((s) => s.setSelectedNodeId)
  const currentCheckoutId = useEngineeringTreeStore((s) => s.currentCheckoutId)
  const setCurrentCheckoutId = useEngineeringTreeStore((s) => s.setCurrentCheckoutId)
  const setBusy = useEngineeringTreeStore((s) => s.setBusy)
  const setError = useEngineeringTreeStore((s) => s.setError)
  const error = useEngineeringTreeStore((s) => s.error)

  const [projects, setProjects] = useState<{ id: string; name: string; primaryRoot: string }[]>([])
  const [status, setStatus] = useState<{ branch: string; remoteRoot: string; dir: string } | null>(
    null,
  )
  const [message, setMessage] = useState('')

  const activeRoot = useMemo(
    () => projects.find((p) => p.id === workspaceId),
    [projects, workspaceId],
  )

  const reloadProjects = useCallback(async () => {
    // mock：固定一个本地工程，不请求后端
    const mapped = [{ id: 'mock-demo', name: 'demo-project', primaryRoot: MOCK_TREE_ROOT }]
    setProjects(mapped)
    if (!workspaceId && mapped[0]) setWorkspace(mapped[0].id, mapped[0].primaryRoot)
  }, [workspaceId, setWorkspace, setError])

  const reload = useCallback(async () => {
    if (!activeRoot) return
    setBusy(true)
    setError(null)
    try {
      const root = activeRoot.primaryRoot
      const st = await treeApi.status(root)
      setStatus({ branch: st.branch, remoteRoot: st.remoteRoot ?? '', dir: st.dir })
      const list = await treeApi.list(root)
      setNodes(decorateNodes(list.nodes))
      if (list.nodes.length) {
        const saved = await treeApi.currentCheckout()
        setCurrentCheckoutId(saved ?? list.nodes[list.nodes.length - 1]?.commitId ?? null)
      }
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }, [activeRoot, setBusy, setError, setNodes, setCurrentCheckoutId, currentCheckoutId])

  useEffect(() => {
    void reloadProjects()
  }, [])

  useEffect(() => {
    void reload()
  }, [activeRoot?.id, reload])

  async function onSnapshot(): Promise<void> {
    if (!activeRoot || !message.trim()) return
    setBusy(true)
    setError(null)
    try {
      const res = await treeApi.snapshot(activeRoot.primaryRoot, message.trim(), true)
      setMessage('')
      const list = await treeApi.list(activeRoot.primaryRoot)
      setNodes(decorateNodes(list.nodes))
      setCurrentCheckoutId(res.commitId)
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  const selected = nodes.find((n) => n.id === selectedNodeId) ?? null

  return (
    <div className="-m-2 flex h-[calc(100vh-2rem)] min-h-0 w-[calc(100%+1rem)] max-w-none flex-col sm:-m-4 sm:h-[calc(100vh-2.5rem)] sm:w-[calc(100%+2rem)]">
      <header className="mb-3 shrink-0 overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)]">
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <p className="text-xs font-medium tracking-wide text-[var(--color-accent)]">TREE</p>
            <h2 className="mt-0.5 text-xl font-semibold tracking-tight text-[var(--color-ink)] sm:text-2xl">
              工程树
            </h2>
            <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
              项目快照树：每个 commit 一个节点，可切换/归档到百度网盘。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="ui-select max-w-[220px] text-sm"
              value={workspaceId ?? ''}
              onChange={(e) => {
                const p = projects.find((x) => x.id === e.target.value)
                setWorkspace(p?.id ?? null, p?.primaryRoot ?? null)
              }}
            >
              {projects.length === 0 && <option value="">加载工作区…</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.primaryRoot}
                </option>
              ))}
            </select>
            {status ? (
              <span className="rounded-full bg-[var(--color-surface)] px-3 py-1 text-xs text-[var(--color-ink-muted)]">
                {status.branch} · {shortHash(status.remoteRoot)}
              </span>
            ) : null}
            <button type="button" className="ui-btn-ghost text-sm" onClick={() => void reload()}>
              刷新
            </button>
          </div>
        </div>
      </header>

      {error ? (
        <div className="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
          <button type="button" className="ml-2 underline" onClick={() => void reload()}>
            重试
          </button>
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {activeRoot ? (
          <div className="flex h-full min-h-0 gap-3">
            <div className="min-w-0 flex-1 overflow-y-auto rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)] p-3">
              {nodes.length === 0 ? (
                <div className="flex h-full items-center justify-center text-sm text-[var(--color-ink-muted)]">
                  <div className="text-center">
                    <p>还没有快照。</p>
                    <p className="mt-1 text-xs">先 add 工作区文件，再「新建快照」。</p>
                  </div>
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {[...nodes].reverse().map((n) => {
                    const active = n.id === selectedNodeId
                    const isHead = n.id === currentCheckoutId
                    return (
                      <li key={n.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedNodeId(n.id)}
                          data-active={active}
                          className={[
                            'w-full rounded-xl border px-3 py-2 text-left transition',
                            active
                              ? 'border-[var(--color-accent)] bg-[var(--color-surface)] shadow-sm'
                              : 'border-[var(--color-line)] bg-[var(--color-surface)]/60 hover:border-[var(--color-line)]',
                          ].join(' ')}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={
                                isHead
                                  ? 'inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--color-ok)]'
                                  : 'inline-block h-2 w-2 shrink-0 rounded-full border border-[var(--color-line)]'
                              }
                              title={isHead ? '当前 HEAD' : ''}
                            />
                            <span className="min-w-0 flex-1 truncate text-sm text-[var(--color-ink)]">
                              {n.message}
                            </span>
                            <span className="shrink-0 text-xs text-[var(--color-ink-muted)]">
                              #{n.seq}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--color-ink-muted)]">
                            <code className="font-mono">{shortHash(n.id)}</code>
                            <span>{n.branch}</span>
                            <span>{n.timeLabel}</span>
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div className="w-80 shrink-0 space-y-3 overflow-y-auto rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
              <div className="rounded-xl bg-[var(--color-surface)] p-3">
                <p className="text-xs font-medium text-[var(--color-accent)]">新建快照</p>
                <input
                  className="ui-field mt-2 w-full text-sm"
                  placeholder="快照说明（commit message）"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && message.trim()) void onSnapshot()
                  }}
                />
                <button
                  type="button"
                  className="ui-btn-primary mt-2 w-full text-sm"
                  disabled={!message.trim()}
                  onClick={() => void onSnapshot()}
                >
                  新建快照并归档
                </button>
              </div>

              <div className="rounded-xl bg-[var(--color-surface)] p-3">
                <p className="text-xs font-medium text-[var(--color-accent)]">节点详情</p>
                {selected ? (
                  <div className="mt-2 space-y-1.5 text-sm">
                    <div className="flex justify-between gap-2">
                      <span className="text-[var(--color-ink-muted)]">编号</span>
                      <span>#{selected.seq}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[var(--color-ink-muted)]">分支</span>
                      <span>{selected.branch}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[var(--color-ink-muted)]">时间</span>
                      <span>{selected.timeLabel}</span>
                    </div>
                    <div className="break-all font-mono text-xs text-[var(--color-ink-muted)]">
                      {selected.id}
                    </div>
                    <p className="mt-1 text-sm text-[var(--color-ink)]">{selected.message}</p>
                    {selected.id === currentCheckoutId ? (
                      <p className="mt-2 rounded-lg bg-[var(--color-ok)]/10 px-2 py-1 text-xs text-[var(--color-ok)]">
                        当前 HEAD
                      </p>
                    ) : (
                      <button
                        type="button"
                        className="ui-btn-ghost mt-2 w-full text-sm"
                        onClick={async () => {
                          await treeApi.switchTo(selected.id)
                          setCurrentCheckoutId(selected.id)
                        }}
                      >
                        切换到此节点
                      </button>
                    )}
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-[var(--color-ink-muted)]">点击左侧节点查看</p>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-[var(--color-ink-muted)]">
            请先在侧栏添加一个工作区
          </div>
        )}
      </div>
    </div>
  )
}
