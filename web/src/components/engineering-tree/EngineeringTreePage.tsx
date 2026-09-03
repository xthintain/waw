// 工程树：独立全屏专注前端（由 App.tsx 在 view==='trees' 时整屏接管，无聊天侧栏）。
// 图形 UI：GitKraken 风格 commit 树（SVG lane + 节点 + 右侧信息卡）。
// 左侧只画图形树（圆点/分支线），commit 文字全部在右侧详情卡；树在容器内垂直+水平居中，
// 工程树：工作区 primaryRoot 上的 bdy-core 节点库；快照绑对话，非最新点提交必分叉。
import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatApiError, workspacesApi } from '../../services/api'
import { treeApi, type NetdiskStatus } from '../../services/tree-api'
import { useEngineeringTreeStore } from '../../stores/engineering-tree.store'
import type { TreeSnapshotNode } from '../../stores/tree-types'
import { useUiStore } from '../../stores/ui.store'
import { CommitGraph } from './CommitGraph'
import { TreeSearchBar } from './TreeSearchBar'
import { searchTree, type TreeWalkMode } from '../../lib/tree-search'
import { createLogger } from '../../shared/logger'

const log = createLogger('EngineeringTreePage')
const remote = { layer: 'remote' as const, detail: 'basic' as const }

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
    timeMs: n.timeMs,
  }))
}

export function EngineeringTreePage() {
  const setView = useUiStore((s) => s.setView)
  const activeWorkspaceId = useUiStore((s) => s.activeWorkspaceId)
  const setActiveWorkspaceId = useUiStore((s) => s.setActiveWorkspaceId)
  const activeSessionId = useUiStore((s) => s.activeSessionId)

  const nodes = useEngineeringTreeStore((s) => s.nodes)
  const setNodes = useEngineeringTreeStore((s) => s.setNodes)
  const selectedNodeId = useEngineeringTreeStore((s) => s.selectedNodeId)
  const setSelectedNodeId = useEngineeringTreeStore((s) => s.setSelectedNodeId)
  const currentCheckoutId = useEngineeringTreeStore((s) => s.currentCheckoutId)
  const setCurrentCheckoutId = useEngineeringTreeStore((s) => s.setCurrentCheckoutId)
  const setBusy = useEngineeringTreeStore((s) => s.setBusy)
  const setError = useEngineeringTreeStore((s) => s.setError)
  const error = useEngineeringTreeStore((s) => s.error)
  const setWorkspace = useEngineeringTreeStore((s) => s.setWorkspace)
  const workspaceRoot = useEngineeringTreeStore((s) => s.workspaceRoot)

  const [status, setStatus] = useState<{ branch: string; remoteRoot: string } | null>(null)
  const [message, setMessage] = useState('')
  const [query, setQuery] = useState('')
  const [walkMode, setWalkMode] = useState<TreeWalkMode>('dfs')
  const [hitIndex, setHitIndex] = useState(0)
  const [netdisk, setNetdisk] = useState<NetdiskStatus | null>(null)
  const [tokenDraft, setTokenDraft] = useState('')
  const [netdiskBusy, setNetdiskBusy] = useState(false)
  const [device, setDevice] = useState<{
    deviceCode: string
    userCode: string
    verificationUrl: string
    qrcodeUrl?: string
  } | null>(null)

  const hits = useMemo(() => searchTree(nodes, query, walkMode), [nodes, query, walkMode])

  const resolveRoot = useCallback(async (): Promise<string> => {
    if (workspaceRoot) return workspaceRoot
    const list = await workspacesApi.list()
    const picked =
      (activeWorkspaceId ? list.find((p) => p.id === activeWorkspaceId) : undefined) ?? list[0]
    if (!picked?.primaryRoot) {
      throw new Error('没有可用工作区，请先在侧栏创建项目根')
    }
    setWorkspace(picked.id, picked.primaryRoot)
    if (picked.id) setActiveWorkspaceId(picked.id)
    return picked.primaryRoot
  }, [workspaceRoot, activeWorkspaceId, setWorkspace, setActiveWorkspaceId])

  const reload = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const root = await resolveRoot()
      await treeApi.init({ root }).catch(() => undefined)
      const st = await treeApi.status(root)
      setStatus({ branch: st.branch, remoteRoot: st.remoteRoot ?? '' })
      const list = await treeApi.list(root)
      setNodes(decorateNodes(list.nodes))
      const saved = await treeApi.currentCheckout(root)
      setCurrentCheckoutId(saved ?? list.nodes[list.nodes.length - 1]?.commitId ?? null)
      const nd = await treeApi.netdiskStatus(root).catch(() => null)
      setNetdisk(nd)
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }, [resolveRoot, setBusy, setError, setNodes, setCurrentCheckoutId])

  useEffect(() => {
    void reload()
  }, [reload])

  async function onSnapshot(): Promise<void> {
    if (!message.trim()) return
    setBusy(true)
    setError(null)
    try {
      const root = await resolveRoot()
      const res = await treeApi.snapshot(root, message.trim(), {
        archive: true,
        sessionId: activeSessionId ?? undefined,
        parentId: selectedNodeId ?? undefined,
      })
      log.info('tree.snapshot.ui', { ...remote, event: 'tree.snapshot.ui', forked: res.forked })
      setMessage('')
      const list = await treeApi.list(root)
      setNodes(decorateNodes(list.nodes))
      setCurrentCheckoutId(res.commitId)
      setSelectedNodeId(res.commitId)
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  async function onLoginNetdisk(): Promise<void> {
    setNetdiskBusy(true)
    setError(null)
    try {
      const d = await treeApi.netdiskBegin()
      log.info('tree.netdisk.begin.ui', { ...remote, event: 'tree.netdisk.begin.ui' })
      setDevice({
        deviceCode: d.deviceCode,
        userCode: d.userCode,
        verificationUrl: d.verificationUrl,
        qrcodeUrl: d.qrcodeUrl,
      })
      const root = await resolveRoot()
      const deadline = Date.now() + 5 * 60_000
      const step = Math.max(3, d.interval || 5) * 1000
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, step))
        try {
          await treeApi.netdiskPoll(d.deviceCode, root)
          setDevice(null)
          setNetdisk(await treeApi.netdiskStatus(root))
          return
        } catch {
          // authorization_pending
        }
      }
      throw new Error('登录超时，请重试')
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setNetdiskBusy(false)
    }
  }

  async function onConfirmNetdisk(): Promise<void> {
    if (!tokenDraft.trim()) return
    setNetdiskBusy(true)
    setError(null)
    try {
      const root = await resolveRoot()
      await treeApi.netdiskImport(root, tokenDraft.trim())
      log.info('tree.netdisk.import.ui', { ...remote, event: 'tree.netdisk.import.ui' })
      setTokenDraft('')
      setNetdisk(await treeApi.netdiskStatus(root))
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setNetdiskBusy(false)
    }
  }

  async function onFlushNetdisk(): Promise<void> {
    setNetdiskBusy(true)
    setError(null)
    try {
      const root = await resolveRoot()
      await treeApi.netdiskSync(root)
      log.info('tree.netdisk.sync.ui', { ...remote, event: 'tree.netdisk.sync.ui' })
      setNetdisk(await treeApi.netdiskStatus(root))
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setNetdiskBusy(false)
    }
  }

  async function onSwitch(id: string): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const root = await resolveRoot()
      await treeApi.switchTo(root, id, activeSessionId ?? undefined)
      log.info('tree.switch.ui', { ...remote, event: 'tree.switch.ui' })
      setCurrentCheckoutId(id)
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  // 默认选中当前 HEAD（首个节点），保证右侧详情卡初始有内容
  useEffect(() => {
    if (!selectedNodeId && nodes.length > 0) {
      const head = nodes[nodes.length - 1]
      if (head) setSelectedNodeId(head.id)
    }
  }, [nodes, selectedNodeId, setSelectedNodeId])

  useEffect(() => {
    setHitIndex(0)
    if (!query.trim()) return
    const first = searchTree(nodes, query, walkMode)[0]
    if (first) setSelectedNodeId(first.id)
    // 仅在查询/遍历方式变化时跳到第一条，避免刷新节点时打断浏览
  }, [query, walkMode, setSelectedNodeId])

  function stepHit(delta: number): void {
    if (hits.length === 0) return
    const next = (hitIndex + delta + hits.length) % hits.length
    setHitIndex(next)
    const n = hits[next]
    if (n) setSelectedNodeId(n.id)
  }

  const selected = nodes.find((n) => n.id === selectedNodeId) ?? null
  const latest = nodes.reduce<TreeSnapshotNode | null>((best, n) => {
    if (!best) return n
    const bt = best.timeMs ?? 0
    const nt = n.timeMs ?? 0
    if (nt > bt) return n
    if (nt === bt && n.seq > best.seq) return n
    return best
  }, null)
  const willFork = Boolean(selected && latest && selected.id !== latest.id)

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-surface)]">
      {/* 顶栏：返回 + 标题 + 操作 */}
      <header className="flex shrink-0 items-center justify-between border-b border-[var(--color-line)] bg-[var(--color-panel)] px-5 py-3">
        <div className="flex items-center gap-3">
          <a
            href="/"
            className="ui-btn-ghost text-sm"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
              e.preventDefault()
              setView('chat')
            }}
          >
            ← 返回
          </a>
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

      <TreeSearchBar
        query={query}
        onQuery={setQuery}
        mode={walkMode}
        onMode={setWalkMode}
        hits={hits}
        activeIndex={hits.length === 0 ? 0 : Math.min(hitIndex, hits.length - 1)}
        onStep={stepHit}
      />

      {netdisk && (!netdisk.tokenValid || netdisk.pending > 0) ? (
        <div className="mx-5 mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <p className="font-medium">
            {netdisk.exception ? '网盘凭据已过期（有效期 1 个月）' : '网盘同步等待中'}
          </p>
          <p className="mt-1 text-xs text-amber-900/80">
            固定目录 {netdisk.appRoot}（网盘里是 {netdisk.userVisibleRoot}）· 项目{' '}
            {netdisk.remoteRoot}
            {netdisk.pending > 0 ? ` · ${netdisk.pending} 个快照在本地暂存` : ''}
          </p>
          <p className="mt-1 text-xs text-amber-900/80">
            {netdisk.waitMessage ||
              (netdisk.hasApp
                ? '请在工程树内登录百度网盘（使用项目已嵌入的应用 AK/SK）。凭据有效期 1 个月。'
                : '缺少应用 AK/SK，无法发起登录。')}
          </p>
          {device ? (
            <p className="mt-2 text-sm">
              打开{' '}
              <a
                className="underline"
                href={device.verificationUrl}
                target="_blank"
                rel="noreferrer"
              >
                {device.verificationUrl}
              </a>{' '}
              输入授权码 <span className="font-mono">{device.userCode}</span>
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {netdisk.hasApp ? (
              <button
                type="button"
                className="ui-btn-primary text-sm"
                disabled={netdiskBusy}
                onClick={() => void onLoginNetdisk()}
              >
                登录百度网盘
              </button>
            ) : null}
            <input
              className="ui-field min-w-56 flex-1 py-1 text-sm"
              placeholder="粘贴百度网盘 access_token"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
            />
            <button
              type="button"
              className="ui-btn-primary text-sm"
              disabled={netdiskBusy || !tokenDraft.trim()}
              onClick={() => void onConfirmNetdisk()}
            >
              确认凭据并同步
            </button>
            {netdisk.tokenValid && netdisk.pending > 0 ? (
              <button
                type="button"
                className="ui-btn-ghost text-sm"
                disabled={netdiskBusy}
                onClick={() => void onFlushNetdisk()}
              >
                同步暂存快照
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="mx-5 mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          {error}
          <button type="button" className="ml-2 underline" onClick={() => void reload()}>
            重试
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 gap-4 p-5">
        {/* 左：worktree commit 树（网格背景 + 可拖拽平移；画布初始居中） */}
        <div className="min-w-0 flex-1 overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)]">
          <CommitGraph
            nodes={nodes}
            selectedId={selectedNodeId}
            currentCheckoutId={currentCheckoutId}
            matchIds={hits.map((h) => h.id)}
            searching={query.trim().length > 0}
            onSelect={(id) => {
              setSelectedNodeId(id)
              const i = hits.findIndex((h) => h.id === id)
              if (i >= 0) setHitIndex(i)
            }}
          />
        </div>

        {/* 右：详情 + 新建快照（commit 文字集中在此） */}
        <aside className="w-80 shrink-0 space-y-3 overflow-y-auto">
          {query.trim() ? (
            <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
              <p className="text-xs font-medium text-[var(--color-accent)]">
                {walkMode === 'dfs' ? '深度优先' : '广度优先'} · 匹配结果
              </p>
              {hits.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--color-ink-muted)]">没有匹配的快照说明</p>
              ) : (
                <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto">
                  {hits.map((h, i) => (
                    <li key={h.id}>
                      <button
                        type="button"
                        className={`w-full rounded-lg px-2 py-1.5 text-left text-sm ${
                          i === hitIndex
                            ? 'bg-[var(--color-accent-soft)] text-[var(--color-ink)]'
                            : 'text-[var(--color-ink)] hover:bg-[var(--color-surface)]'
                        }`}
                        onClick={() => {
                          setHitIndex(i)
                          setSelectedNodeId(h.id)
                        }}
                      >
                        <span className="text-[11px] text-[var(--color-ink-muted)]">#{h.seq}</span>
                        <span className="mt-0.5 block truncate">{h.message}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
            <p className="text-xs font-medium text-[var(--color-accent)]">新建快照</p>
            {willFork ? (
              <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
                当前不在最新节点，提交将从选中点分叉。
              </p>
            ) : null}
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
              新建快照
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
                    切换到此节点（恢复项目与对话）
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
