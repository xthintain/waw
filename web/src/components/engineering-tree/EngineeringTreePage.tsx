// 工程树：独立全屏专注前端（由 App.tsx 在 view==='trees' 时整屏接管，无聊天侧栏）。
// 图形 UI：GitKraken 风格 commit 树（SVG lane + 节点 + 右侧信息卡）。
// 左侧只画图形树（圆点/分支线），commit 文字全部在右侧详情卡；树在容器内垂直+水平居中，
// 工程树：工作区 primaryRoot 上的 bdy-core 节点库；快照绑对话，非最新点提交必分叉。
// 项目/快照/网盘等调用在 use-tree-project；本文件只保留选中、搜索与渲染。
import { useEffect, useMemo, useState } from 'react'
import { useEngineeringTreeStore } from '../../stores/engineering-tree.store'
import type { TreeSnapshotNode } from '../../stores/tree-types'
import { useUiStore } from '../../stores/ui.store'
import { CommitGraph } from './CommitGraph'
import { TreeSearchBar } from './TreeSearchBar'
import { searchTree, type TreeWalkMode } from '../../lib/tree-search'
import { type WorkspaceProjectFormValues, WorkspaceProjectModal } from '../chat/public'
import { SelectMenu } from '../ui/SelectMenu'
import { DirectoryPicker } from '../DirectoryPicker'
import { TreeLogPanel } from './TreeLogPanel'
import '../../styles/gemini-tree.css'
import '../../styles/gemini-tree-widgets.css'

import { shortHash } from './tree-display'
import { TreeRightPanel } from './TreeRightPanel'
import { useTreeProject } from './use-tree-project'

export function EngineeringTreePage() {
  const setView = useUiStore((s) => s.setView)

  const nodes = useEngineeringTreeStore((s) => s.nodes)
  const selectedNodeId = useEngineeringTreeStore((s) => s.selectedNodeId)
  const setSelectedNodeId = useEngineeringTreeStore((s) => s.setSelectedNodeId)
  const currentCheckoutId = useEngineeringTreeStore((s) => s.currentCheckoutId)
  const busy = useEngineeringTreeStore((s) => s.busy)
  const operationPhase = useEngineeringTreeStore((s) => s.operationPhase)
  const error = useEngineeringTreeStore((s) => s.error)

  const {
    projects,
    activeProject,
    status,
    projectBusy,
    projectError,
    setProjectError,
    netdisk,
    auditEvents,
    auditBusy,
    netdiskBusy,
    device,
    tokenDraft,
    setTokenDraft,
    reload,
    selectProject,
    createProject,
    openExistingRoot,
    snapshot,
    loginNetdisk,
    confirmNetdisk,
    flushNetdisk,
    loadSyncAudit,
    enterConversation,
  } = useTreeProject()

  const [projectModalOpen, setProjectModalOpen] = useState(false)
  const [openPickerOpen, setOpenPickerOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [query, setQuery] = useState('')
  const [walkMode, setWalkMode] = useState<TreeWalkMode>('dfs')
  const [hitIndex, setHitIndex] = useState(0)

  const hits = useMemo(() => searchTree(nodes, query, walkMode), [nodes, query, walkMode])
  const restoring = operationPhase === 'restoring'

  async function onSnapshot(): Promise<void> {
    if (await snapshot(message)) setMessage('')
  }

  function onPickNode(id: string): void {
    const i = hits.findIndex((h) => h.id === id)
    if (i >= 0) setHitIndex(i)
    setSelectedNodeId(id)
  }

  function onOpenExistingRoot(path: string): void {
    setOpenPickerOpen(false)
    void openExistingRoot(path)
  }

  async function onCreateProject(values: WorkspaceProjectFormValues): Promise<void> {
    await createProject(values, { onCreated: () => setProjectModalOpen(false) })
  }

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

  const projectOptions = projects.map((p) => ({
    value: p.id,
    label: `${p.name} · ${p.primaryRoot}`,
  }))

  return (
    <div className="gemini-tree flex h-full min-h-0 flex-col">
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

      {openPickerOpen ? (
        <DirectoryPicker
          open
          title="打开工程树项目"
          allowCreate={false}
          onConfirm={onOpenExistingRoot}
          onClose={() => setOpenPickerOpen(false)}
        />
      ) : null}

      <header className="gemini-tree__top">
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
          <div className="gemini-tree__brand">
            <span className="gemini-tree__spark" aria-hidden />
            <div>
              <h1 className="gemini-tree__title">工程树</h1>
              <p className="gemini-tree__sub">项目快照与节点回溯</p>
            </div>
          </div>
        </div>
        <div className="gemini-tree__tools">
          <SelectMenu
            aria-label="切换工程树项目"
            portal
            className="gemini-tree__project-select"
            value={activeProject?.id ?? ''}
            disabled={busy || restoring || projects.length === 0}
            placeholder={projects.length === 0 ? '暂无工程树项目' : '选择项目'}
            options={projectOptions}
            onChange={(id) => void selectProject(id)}
          />
          <button
            type="button"
            className="ui-btn-ghost text-sm"
            disabled={projectBusy || restoring}
            onClick={() => setOpenPickerOpen(true)}
          >
            打开项目
          </button>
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
                onClick={() => void loginNetdisk()}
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
                  onClick={() => void confirmNetdisk()}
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
                onClick={() => void flushNetdisk()}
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

      <TreeLogPanel />

      <TreeSearchBar
        query={query}
        onQuery={setQuery}
        mode={walkMode}
        onMode={setWalkMode}
        hits={hits}
        activeIndex={hits.length === 0 ? 0 : Math.min(hitIndex, hits.length - 1)}
        onStep={stepHit}
      />

      <div className="flex min-h-0 flex-1 gap-0">
        <div className="gemini-tree__graph min-w-0 flex-1 overflow-hidden">
          {projects.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-[var(--color-ink-muted)]">
              <p>还没有打开的工程树项目。请用右上角「打开项目」选择已有目录，或「创建树」新建。</p>
            </div>
          ) : (
            <CommitGraph
              nodes={nodes}
              selectedId={selectedNodeId}
              currentCheckoutId={currentCheckoutId}
              matchIds={hits.map((h) => h.id)}
              searching={query.trim().length > 0}
              onSelect={onPickNode}
            />
          )}
        </div>

        <TreeRightPanel
          query={query}
          walkMode={walkMode}
          hits={hits}
          hitIndex={hitIndex}
          setHitIndex={setHitIndex}
          onPickNode={onPickNode}
          willFork={willFork}
          message={message}
          setMessage={setMessage}
          restoring={restoring}
          busy={busy}
          onSnapshot={onSnapshot}
          selected={selected}
          auditBusy={auditBusy}
          onLoadSyncAudit={loadSyncAudit}
          auditEvents={auditEvents}
          currentCheckoutId={currentCheckoutId}
          onEnterConversation={enterConversation}
        />
      </div>
    </div>
  )
}
