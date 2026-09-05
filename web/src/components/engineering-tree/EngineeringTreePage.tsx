// 工程树：独立全屏专注前端（由 App.tsx 在 view==='trees' 时整屏接管，无聊天侧栏）。
// 图形 UI：GitKraken 风格 commit 树（SVG lane + 节点 + 右侧信息卡）。
// 左侧只画图形树（圆点/分支线），commit 文字全部在右侧详情卡；树在容器内垂直+水平居中，
// 工程树：工作区 primaryRoot 上的 bdy-core 节点库；快照绑对话，非最新点提交必分叉。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceProject } from '@waw/shared-types'
import { formatApiError, workspacesApi } from '../../services/api'
import { treeApi, type NetdiskAuditEvent, type NetdiskStatus } from '../../services/tree-api'
import { useEngineeringTreeStore } from '../../stores/engineering-tree.store'
import type { TreeSnapshotNode } from '../../stores/tree-types'
import { bindTreeNodeConversation, readTreeSessionId } from '../../lib/tree-chat-session'
import { useUiStore } from '../../stores/ui.store'
import { CommitGraph } from './CommitGraph'
import { TreeSearchBar } from './TreeSearchBar'
import { searchTree, type TreeWalkMode } from '../../lib/tree-search'
import { createLogger } from '../../shared/logger'
import {
  WorkspaceProjectModal,
  type WorkspaceProjectFormValues,
} from '../chat/WorkspaceProjectModal'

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

  const nodes = useEngineeringTreeStore((s) => s.nodes)
  const setNodes = useEngineeringTreeStore((s) => s.setNodes)
  const selectedNodeId = useEngineeringTreeStore((s) => s.selectedNodeId)
  const setSelectedNodeId = useEngineeringTreeStore((s) => s.setSelectedNodeId)
  const currentCheckoutId = useEngineeringTreeStore((s) => s.currentCheckoutId)
  const setCurrentCheckoutId = useEngineeringTreeStore((s) => s.setCurrentCheckoutId)
  const busy = useEngineeringTreeStore((s) => s.busy)
  const setBusy = useEngineeringTreeStore((s) => s.setBusy)
  const operationPhase = useEngineeringTreeStore((s) => s.operationPhase)
  const setOperationPhase = useEngineeringTreeStore((s) => s.setOperationPhase)
  const setError = useEngineeringTreeStore((s) => s.setError)
  const error = useEngineeringTreeStore((s) => s.error)
  const setWorkspace = useEngineeringTreeStore((s) => s.setWorkspace)
  const workspaceRoot = useEngineeringTreeStore((s) => s.workspaceRoot)

  const [status, setStatus] = useState<{ branch: string; remoteRoot: string } | null>(null)
  const [projects, setProjects] = useState<WorkspaceProject[]>([])
  const [projectModalOpen, setProjectModalOpen] = useState(false)
  const [projectBusy, setProjectBusy] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [query, setQuery] = useState('')
  const [walkMode, setWalkMode] = useState<TreeWalkMode>('dfs')
  const [hitIndex, setHitIndex] = useState(0)
  const [netdisk, setNetdisk] = useState<NetdiskStatus | null>(null)
  const [auditEvents, setAuditEvents] = useState<NetdiskAuditEvent[] | null>(null)
  const [auditBusy, setAuditBusy] = useState(false)
  const [tokenDraft, setTokenDraft] = useState('')
  const [netdiskBusy, setNetdiskBusy] = useState(false)
  const [device, setDevice] = useState<{
    deviceCode: string
    userCode: string
    verificationUrl: string
    qrcodeUrl?: string
  } | null>(null)

  const selectedNodeIdRef = useRef<string | null>(selectedNodeId)
  useEffect(() => {
    selectedNodeIdRef.current = selectedNodeId
  }, [selectedNodeId])

  const hits = useMemo(() => searchTree(nodes, query, walkMode), [nodes, query, walkMode])
  const restoring = operationPhase === 'restoring'
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeWorkspaceId) ?? null,
    [projects, activeWorkspaceId],
  )

  const loadProjects = useCallback(async (): Promise<WorkspaceProject[]> => {
    const list = await workspacesApi.list()
    setProjects(list)
    return list
  }, [])

  const loadTree = useCallback(
    async (root: string, opts?: { selectCheckout?: boolean }): Promise<void> => {
      await treeApi.init({ root }).catch(() => undefined)
      const st = await treeApi.status(root)
      setStatus({ branch: st.branch, remoteRoot: st.remoteRoot ?? '' })
      const list = await treeApi.list(root)
      const decorated = decorateNodes(list.nodes)
      setNodes(decorated)
      const saved = await treeApi.currentCheckout(root)
      const checkoutId = saved ?? list.nodes[list.nodes.length - 1]?.commitId ?? null
      setCurrentCheckoutId(checkoutId)
      if ((opts?.selectCheckout || !selectedNodeIdRef.current) && checkoutId) {
        setSelectedNodeId(checkoutId)
      }
      const nd = await treeApi.netdiskStatus(root).catch(() => null)
      setNetdisk(nd)
    },
    [setCurrentCheckoutId, setNodes, setSelectedNodeId],
  )

  const resolveRoot = useCallback(
    async (knownProjects?: WorkspaceProject[]): Promise<string> => {
      const list = knownProjects ?? (projects.length > 0 ? projects : await loadProjects())
      const picked =
        (activeWorkspaceId ? list.find((p) => p.id === activeWorkspaceId) : undefined) ??
        (workspaceRoot ? list.find((p) => p.primaryRoot === workspaceRoot) : undefined) ??
        list[0]
      if (!picked?.primaryRoot) {
        throw new Error('没有可用工程树项目，请先创建项目根')
      }
      setWorkspace(picked.id, picked.primaryRoot)
      if (picked.id && picked.id !== activeWorkspaceId) setActiveWorkspaceId(picked.id)
      return picked.primaryRoot
    },
    [workspaceRoot, projects, activeWorkspaceId, loadProjects, setWorkspace, setActiveWorkspaceId],
  )

  const reload = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const list = await loadProjects()
      const root = await resolveRoot(list)
      await loadTree(root)
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }, [loadProjects, resolveRoot, loadTree, setBusy, setError])

  const didInitialLoadRef = useRef(false)
  useEffect(() => {
    if (didInitialLoadRef.current) return
    didInitialLoadRef.current = true
    void reload()
  }, [reload])

  async function onSnapshot(): Promise<void> {
    if (!message.trim()) return
    setBusy(true)
    setOperationPhase('snapshotting')
    setError(null)
    try {
      const root = await resolveRoot()
      const res = await treeApi.snapshot(root, message.trim(), {
        archive: true,
        sessionId: readTreeSessionId(activeWorkspaceId) ?? undefined,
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
      setOperationPhase('idle')
    }
  }

  async function onSelectProject(projectId: string): Promise<void> {
    const project = projects.find((p) => p.id === projectId)
    if (!project) return
    setActiveWorkspaceId(project.id)
    setWorkspace(project.id, project.primaryRoot)
    setSelectedNodeId(null)
    selectedNodeIdRef.current = null
    setCurrentCheckoutId(null)
    setStatus(null)
    setNetdisk(null)
    setAuditEvents(null)
    setBusy(true)
    setError(null)
    try {
      await loadTree(project.primaryRoot, { selectCheckout: true })
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
    }
  }

  async function onCreateProject(values: WorkspaceProjectFormValues): Promise<void> {
    setProjectBusy(true)
    setProjectError(null)
    setError(null)
    try {
      const project = await workspacesApi.create(values)
      const next = await loadProjects()
      setProjects(next.some((p) => p.id === project.id) ? next : [project, ...next])
      setProjectModalOpen(false)
      setActiveWorkspaceId(project.id)
      setWorkspace(project.id, project.primaryRoot)
      setSelectedNodeId(null)
      selectedNodeIdRef.current = null
      setCurrentCheckoutId(null)
      setStatus(null)
      setNetdisk(null)
      setBusy(true)
      try {
        await loadTree(project.primaryRoot, { selectCheckout: true })
      } finally {
        setBusy(false)
      }
    } catch (e) {
      setProjectError(formatApiError(e))
    } finally {
      setProjectBusy(false)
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
    setOperationPhase('syncing')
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
      setOperationPhase('idle')
    }
  }

  function onPickNode(id: string): void {
    const i = hits.findIndex((h) => h.id === id)
    if (i >= 0) setHitIndex(i)
    setSelectedNodeId(id)
  }

  async function onEnterConversation(): Promise<void> {
    if (!selectedNodeId || restoring) return
    const workspaceId = activeWorkspaceId
    if (!workspaceId) {
      setError('没有可用工程树项目')
      return
    }
    setBusy(true)
    setOperationPhase('restoring')
    setError(null)
    try {
      const root = await resolveRoot()
      await bindTreeNodeConversation({ workspaceId, root, commitId: selectedNodeId })
      log.info('tree.switch.ui', { ...remote, event: 'tree.switch.ui' })
      setCurrentCheckoutId(selectedNodeId)
      setView('treeChat')
    } catch (e) {
      setError(formatApiError(e))
    } finally {
      setBusy(false)
      setOperationPhase('idle')
    }
  }

  const onLoadSyncAudit = useCallback(
    async (commitId: string): Promise<void> => {
      setAuditBusy(true)
      try {
        const root = await resolveRoot()
        const result = await treeApi.netdiskAudit(root, commitId)
        if (selectedNodeIdRef.current !== commitId) return
        setAuditEvents(result.events)
      } catch (e) {
        if (selectedNodeIdRef.current === commitId) {
          setAuditEvents(null)
          setError(formatApiError(e))
        }
      } finally {
        setAuditBusy(false)
      }
    },
    [resolveRoot, setError],
  )

  useEffect(() => {
    setAuditEvents(null)
    if (!selectedNodeId) return
    void onLoadSyncAudit(selectedNodeId)
  }, [selectedNodeId, onLoadSyncAudit])

  // 默认选中当前 HEAD，保证右侧详情卡初始有内容。
  useEffect(() => {
    if (!selectedNodeId && currentCheckoutId) {
      setSelectedNodeId(currentCheckoutId)
      return
    }
    if (!selectedNodeId && nodes.length > 0) {
      const head = nodes[nodes.length - 1]
      if (head) setSelectedNodeId(head.id)
    }
  }, [nodes, selectedNodeId, currentCheckoutId, setSelectedNodeId])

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
      {projectModalOpen ? (
        <WorkspaceProjectModal
          mode="create"
          busy={projectBusy}
          error={projectError}
          onClose={() => {
            if (!projectBusy) setProjectModalOpen(false)
          }}
          onSubmit={onCreateProject}
        />
      ) : null}

      <header className="flex shrink-0 items-center justify-between border-b border-[var(--color-line)] bg-[var(--color-panel)] px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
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
            <h1 className="text-lg font-semibold">工程树</h1>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <select
            className="ui-field h-8 max-w-72 truncate py-1 text-sm"
            value={activeProject?.id ?? ''}
            disabled={busy || restoring || projects.length === 0}
            onChange={(e) => void onSelectProject(e.target.value)}
            aria-label="切换工程树项目"
          >
            {projects.length === 0 ? <option value="">暂无工程树项目</option> : null}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.primaryRoot}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="ui-btn-primary text-sm"
            disabled={projectBusy || restoring}
            onClick={() => {
              setProjectError(null)
              setProjectModalOpen(true)
            }}
          >
            创建树
          </button>
          {status ? (
            <span className="rounded-full bg-[var(--color-surface)] px-3 py-1 text-xs text-[var(--color-ink-muted)]">
              {status.branch} · {shortHash(status.remoteRoot)}
            </span>
          ) : null}
          <button
            type="button"
            className="ui-btn-ghost text-sm"
            disabled={restoring}
            onClick={() => void reload()}
          >
            刷新
          </button>
        </div>
      </header>

      {operationPhase === 'restoring' ? (
        <div
          className="mx-5 mt-3 rounded-xl border border-[var(--color-accent)]/25 bg-[var(--color-accent-soft)] px-4 py-3 text-sm"
          role="status"
        >
          <p className="font-medium">正在回溯项目文件…</p>
          <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
            回溯完成后会进入该节点的对话页。
          </p>
        </div>
      ) : operationPhase === 'snapshotting' ? (
        <div
          className="mx-5 mt-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm text-[var(--color-ink-muted)]"
          role="status"
        >
          正在本地保存项目与对话快照，网盘上传将在后台继续…
        </div>
      ) : operationPhase === 'syncing' ? (
        <div
          className="mx-5 mt-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm text-[var(--color-ink-muted)]"
          role="status"
        >
          正在同步本地暂存快照到百度网盘…
        </div>
      ) : null}

      {netdisk && (!netdisk.tokenValid || netdisk.pending > 0) ? (
        <div className="mx-5 mt-3 rounded-xl border border-[var(--color-warn)]/30 bg-[var(--color-warn-soft)] px-4 py-3 text-sm">
          <p className="font-medium">
            {netdisk.exception ? '网盘凭据已过期（有效期 1 个月）' : '网盘同步等待中'}
          </p>
          <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
            固定目录 {netdisk.appRoot}（网盘里是 {netdisk.userVisibleRoot}）· 项目{' '}
            {netdisk.remoteRoot}
            {netdisk.pending > 0 ? ` · ${netdisk.pending} 个快照在本地暂存` : ''}
          </p>
          <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
            {!netdisk.tokenValid
              ? netdisk.hasApp
                ? '当前凭据不可用；请在工程树内重新登录百度网盘。凭据有效期 1 个月。'
                : '缺少应用 AK/SK，无法发起登录。'
              : netdisk.pending > 0
                ? '凭据有效；上次同步未完成。可查看下方诊断后重试，期间本地快照不会丢失。'
                : netdisk.waitMessage || '百度网盘凭据有效。'}
          </p>
          {netdisk.syncDiagnostic ? (
            <div
              className="mt-2 rounded-lg border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2 font-mono text-[11px] leading-5"
              role="status"
            >
              <p>阶段：{netdisk.syncDiagnostic.stage}</p>
              {netdisk.syncDiagnostic.provider ? (
                <p>服务：{netdisk.syncDiagnostic.provider}</p>
              ) : null}
              {netdisk.syncDiagnostic.errorKind || netdisk.syncDiagnostic.errorCode ? (
                <p>
                  错误：
                  {[netdisk.syncDiagnostic.errorKind, netdisk.syncDiagnostic.errorCode]
                    .filter(Boolean)
                    .join(' ')}
                </p>
              ) : null}
              {netdisk.syncDiagnostic.httpStatus ? (
                <p>HTTP：{netdisk.syncDiagnostic.httpStatus}</p>
              ) : null}
              {netdisk.syncDiagnostic.requestId ? (
                <p>请求 ID：{netdisk.syncDiagnostic.requestId}</p>
              ) : null}
              {netdisk.syncDiagnostic.message ? (
                <p>说明：{netdisk.syncDiagnostic.message}</p>
              ) : null}
              {netdisk.syncAttempt ? (
                <p>
                  尝试：{netdisk.syncAttempt}
                  {netdisk.syncNextRetryMs
                    ? ` · 下次重试 ${new Date(netdisk.syncNextRetryMs).toLocaleTimeString()}`
                    : ''}
                </p>
              ) : null}
            </div>
          ) : null}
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
            {!netdisk.tokenValid && netdisk.hasApp ? (
              <button
                type="button"
                className="ui-btn-primary text-sm"
                disabled={netdiskBusy || restoring}
                onClick={() => void onLoginNetdisk()}
              >
                登录百度网盘
              </button>
            ) : null}
            {!netdisk.tokenValid ? (
              <>
                <input
                  className="ui-field min-w-56 flex-1 py-1 text-sm"
                  placeholder="粘贴百度网盘 access_token"
                  value={tokenDraft}
                  onChange={(e) => setTokenDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="ui-btn-primary text-sm"
                  disabled={netdiskBusy || restoring || !tokenDraft.trim()}
                  onClick={() => void onConfirmNetdisk()}
                >
                  确认凭据并同步
                </button>
              </>
            ) : null}
            {netdisk.tokenValid && netdisk.pending > 0 ? (
              <button
                type="button"
                className="ui-btn-ghost text-sm"
                disabled={netdiskBusy || restoring}
                onClick={() => void onFlushNetdisk()}
              >
                同步暂存快照
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="mx-5 mt-3 rounded-xl border border-[var(--color-danger)]/40 bg-[var(--color-danger-soft)] px-4 py-2 text-sm text-[var(--color-danger)]">
          {error}
          <button type="button" className="ml-2 underline" onClick={() => void reload()}>
            重试
          </button>
        </div>
      ) : null}

      <TreeSearchBar
        query={query}
        onQuery={setQuery}
        mode={walkMode}
        onMode={setWalkMode}
        hits={hits}
        activeIndex={hits.length === 0 ? 0 : Math.min(hitIndex, hits.length - 1)}
        onStep={stepHit}
      />

      <div className="flex min-h-0 flex-1 gap-4 p-5">
        <div className="min-w-0 flex-1 overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)]">
          <CommitGraph
            nodes={nodes}
            selectedId={selectedNodeId}
            currentCheckoutId={currentCheckoutId}
            matchIds={hits.map((h) => h.id)}
            searching={query.trim().length > 0}
            onSelect={onPickNode}
          />
        </div>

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
                            ? 'bg-[var(--color-accent-soft)]'
                            : 'hover:bg-[var(--color-surface)]'
                        }`}
                        onClick={() => {
                          setHitIndex(i)
                          onPickNode(h.id)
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
              disabled={restoring || busy}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && message.trim()) void onSnapshot()
              }}
            />
            <button
              type="button"
              className="ui-btn-primary mt-2 w-full text-sm"
              disabled={restoring || busy || !message.trim()}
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
                <p className="mt-1">{selected.message}</p>
                <div className="mt-3 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] p-3 text-xs text-[var(--color-ink-muted)]">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-medium text-[var(--color-ink)]">网盘同步审计</p>
                    <button
                      type="button"
                      className="ui-btn-ghost text-xs"
                      disabled={auditBusy}
                      onClick={() => void onLoadSyncAudit(selected.id)}
                    >
                      {auditBusy ? '读取中…' : '刷新同步审计'}
                    </button>
                  </div>
                  {auditEvents ? (
                    auditEvents.length === 0 ? (
                      <p className="mt-2">该节点尚无持久化同步审计记录。</p>
                    ) : (
                      <ol className="mt-2 max-h-44 space-y-1 overflow-auto font-mono text-[11px]">
                        {auditEvents.map((event, index) => (
                          <li key={`${event.timeMs}-${event.stage}-${index}`}>
                            {new Date(event.timeMs).toLocaleTimeString()} · {event.stage} ·{' '}
                            {event.outcome}
                            {event.objectId ? ` · ${shortHash(event.objectId)}` : ''}
                            {event.diagnostic?.errorCode
                              ? ` · ${event.diagnostic.errorKind ?? 'error'} ${event.diagnostic.errorCode}`
                              : ''}
                          </li>
                        ))}
                      </ol>
                    )
                  ) : (
                    <p className="mt-2">选中节点后会自动加载该提交的同步阶段。</p>
                  )}
                </div>
                {selected.id === currentCheckoutId ? (
                  <p className="mt-2 rounded-lg bg-[var(--color-ok-soft)] px-2 py-1 text-xs text-[var(--color-ok)]">
                    当前 HEAD
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-[var(--color-ink-muted)]">
                    进入对话时会先回溯到此节点。
                  </p>
                )}
                <button
                  type="button"
                  className="ui-btn-primary mt-2 w-full text-sm"
                  disabled={restoring || busy}
                  onClick={() => void onEnterConversation()}
                >
                  选择节点进入此对话
                </button>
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
