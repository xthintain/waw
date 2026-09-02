// 工程树：独立全屏专注前端（由 App.tsx 在 view==='trees' 时整屏接管，无聊天侧栏）。
// 图形 UI：GitKraken 风格 commit 树（SVG lane + 节点 + 右侧信息卡）。
// P0 纯前端 mock：数据本地（tree-api mock），接口后续接 bdy-core。
import { useCallback, useEffect, useState } from 'react'
import { formatApiError } from '../../services/api'
import { treeApi, MOCK_TREE_ROOT } from '../../services/tree-api'
import { useEngineeringTreeStore } from '../../stores/engineering-tree.store'
import type { TreeSnapshotNode } from '../../stores/tree-types'
import { useUiStore } from '../../stores/ui.store'
import { CommitGraph } from './CommitGraph'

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
  const setView = useUiStore((s) => s.setView)

  const nodes = useEngineeringTreeStore((s) => s.nodes)
  const setNodes = useEngineeringTreeStore((s) => s.setNodes)
  const selectedNodeId = useEngineeringTreeStore((s) => s.selectedNodeId)
  const setSelectedNodeId = useEngineeringTreeStore((s) => s.setSelectedNodeId)
  const currentCheckoutId = useEngineeringTreeStore((s) => s.currentCheckoutId)
  const setCurrentCheckoutId = useEngineeringTreeStore((s) => s.setCurrentCheckoutId)
  const setBusy = useEngineeringTreeStore((s) => s.setBusy)
  const setError = useEngineeringTreeStore((s) => s.setError)
  const error = useEngineeringTreeStore((s) => s.error)

  const [status, setStatus] = useState<{ branch: string; remoteRoot: string } | null>(null)
  const [message, setMessage] = useState('')

  const reload = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const st = await treeApi.status(MOCK_TREE_ROOT)
      setStatus({ branch: st.branch, remoteRoot: st.remoteRoot ?? '' })
      const list = await treeApi.list(MOCK_TREE_ROOT)
      setNodes(decorateNodes(list.nodes))
      const saved = await treeApi.currentCheckout()
      setCurrentCheckoutId(saved ?? list.nodes[list.nodes.length - 1]?.commitId ?? null)
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }, [setBusy, setError, setNodes, setCurrentCheckoutId])

  useEffect(() => {
    void reload()
  }, [reload])

  async function onSnapshot(): Promise<void> {
    if (!message.trim()) return
    setBusy(true)
    setError(null)
    try {
      const res = await treeApi.snapshot(MOCK_TREE_ROOT, message.trim(), true)
      setMessage('')
      const list = await treeApi.list(MOCK_TREE_ROOT)
      setNodes(decorateNodes(list.nodes))
      setCurrentCheckoutId(res.commitId)
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  async function onSwitch(id: string): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await treeApi.switchTo(id)
      setCurrentCheckoutId(id)
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  const selected = nodes.find((n) => n.id === selectedNodeId) ?? null

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-surface)]">
      {/* 顶栏：返回 + 标题 + 操作 */}
      <header className="flex shrink-0 items-center justify-between border-b border-[var(--color-line)] bg-[var(--color-panel)] px-5 py-3">
        <div className="flex items-center gap-3">
          <button type="button" className="ui-btn-ghost text-sm" onClick={() => setView('chat')}>
            ← 返回
          </button>
          <div>
            <p className="text-xs font-medium tracking-wide text-[var(--color-accent)]">TREE</p>
            <h1 className="text-lg font-semibold text-[var(--color-ink)]">工程树</h1>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {status ? (
            <span className="rounded-full bg-[var(--color-surface)] px-3 py-1 text-xs text-[var(--color-ink-muted)]">
              {status.branch} · {shortHash(status.remoteRoot)}
            </span>
          ) : null}
          <button type="button" className="ui-btn-ghost text-sm" onClick={() => void reload()}>
            刷新
          </button>
        </div>
      </header>

      {error ? (
        <div className="mx-5 mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          {error}
          <button type="button" className="ml-2 underline" onClick={() => void reload()}>
            重试
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 gap-4 p-5">
        {/* 左：commit 树图形 */}
        <CommitGraph
          nodes={nodes}
          selectedId={selectedNodeId}
          currentCheckoutId={currentCheckoutId}
          onSelect={setSelectedNodeId}
          onSwitch={(id) => void onSwitch(id)}
        />

        {/* 右：详情 + 新建快照 */}
        <aside className="w-80 shrink-0 space-y-3 overflow-y-auto">
          <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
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

          <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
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
                    onClick={() => void onSwitch(selected.id)}
                  >
                    切换到此节点
                  </button>
                )}
              </div>
            ) : (
              <p className="mt-2 text-sm text-[var(--color-ink-muted)]">点击左侧节点查看</p>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
