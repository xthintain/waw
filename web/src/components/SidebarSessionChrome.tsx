// 侧栏：顶栏图标（清空/新增）+ 底栏可折叠历史 / 归档区。
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Session } from '@waw/shared-types'
import {
  formatApiError,
  llmHubApi,
  sessionsApi,
  settingsApi,
  workspaceApi,
  workspacesApi,
} from '../services/api'
import { persistSessionId, useUiStore } from '../stores/ui.store'
import { useLiveRunsStore } from '../stores/live-runs.store'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { WorkspaceProjectModal } from './chat/WorkspaceProjectModal'
import type { WorkspaceProject } from '@waw/shared-types'

const MODEL_STORAGE_KEY = 'waw.chat.modelId'

function IconBtn({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: (e: React.MouseEvent) => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-7 w-7 items-center justify-center rounded text-gray-600 hover:bg-gray-200 disabled:opacity-40"
    >
      {children}
    </button>
  )
}

/** 运行态指示点：running=绿闪 / done=灰 / interrupted=红。 */
function RunDot({ state }: { state: string | null }) {
  if (!state) return null
  const cls =
    state === 'running'
      ? 'bg-[var(--color-ok)] animate-pulse'
      : state === 'interrupted'
        ? 'bg-[var(--color-danger)]'
        : 'bg-[var(--color-ink-muted)]'
  const title = state === 'running' ? '正在运行' : state === 'interrupted' ? '已中断' : '已结束'
  return (
    <span
      className={`mr-2 ml-1 inline-block h-2 w-2 shrink-0 rounded-full ${cls}`}
      title={title}
      aria-label={title}
    />
  )
}

/** 会话运行态：只订阅 nonce（number 稳定引用），内部经 getState() 读最新 map，避免深比较重渲染。 */
function useRunningSessions() {
  useLiveRunsStore((s) => s.nonce)
  return useLiveRunsStore.getState
}

function useSessionSidebarActions() {
  const activeSessionId = useUiStore((s) => s.activeSessionId)
  const activeWorkspaceId = useUiStore((s) => s.activeWorkspaceId)
  const setActiveWorkspaceId = useUiStore((s) => s.setActiveWorkspaceId)
  const openChatSession = useUiStore((s) => s.openChatSession)
  const bumpSessionList = useUiStore((s) => s.bumpSessionList)
  const setActiveSessionId = useUiStore((s) => s.setActiveSessionId)
  const [busy, setBusy] = useState(false)

  function resetActiveChat(): void {
    persistSessionId(null)
    setActiveSessionId(null)
    useUiStore.setState((s) => ({
      view: 'chat',
      sessionSwitchNonce: s.sessionSwitchNonce + 1,
    }))
  }

  async function onNew(workspaceId?: string | null): Promise<void> {
    setBusy(true)
    try {
      const wid = workspaceId ?? activeWorkspaceId
      if (wid) setActiveWorkspaceId(wid)
      const s = wid ? await workspacesApi.createSession(wid) : await workspaceApi.createSession()
      // 新建会话立即写入 Hub 模型默认推理强度，避免与模型配置脱节
      try {
        const snap = await llmHubApi.snapshot()
        const stored = sessionStorage.getItem(MODEL_STORAGE_KEY)
        const model =
          (stored ? snap.models.find((m) => m.id === stored) : undefined) ??
          snap.models.find((m) => m.id === snap.activeModelId) ??
          snap.models[0]
        if (model) {
          await sessionsApi.updateMeta(s.id, {
            activeModelId: model.id,
            reasoningEffort: model.defaultReasoningEffort,
          })
          sessionStorage.setItem(MODEL_STORAGE_KEY, model.id)
        }
      } catch {
        // 元数据失败不阻断建会话
      }
      bumpSessionList()
      openChatSession(s.id)
    } finally {
      setBusy(false)
    }
  }

  /** 按项目根清空：只删该组内未归档会话 */
  async function onClearGroup(sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return
    setBusy(true)
    try {
      for (const id of sessionIds) {
        await workspaceApi.deleteSession(id)
      }
      if (activeSessionId && sessionIds.includes(activeSessionId)) resetActiveChat()
      bumpSessionList()
    } finally {
      setBusy(false)
    }
  }

  async function onDelete(id: string): Promise<void> {
    setBusy(true)
    try {
      await workspaceApi.deleteSession(id)
      if (activeSessionId === id) resetActiveChat()
      bumpSessionList()
    } finally {
      setBusy(false)
    }
  }

  async function onArchive(id: string): Promise<void> {
    setBusy(true)
    try {
      await workspaceApi.archiveSession(id)
      if (activeSessionId === id) resetActiveChat()
      bumpSessionList()
    } finally {
      setBusy(false)
    }
  }

  async function onUnarchive(id: string): Promise<void> {
    setBusy(true)
    try {
      await workspaceApi.unarchiveSession(id)
      bumpSessionList()
    } finally {
      setBusy(false)
    }
  }

  return {
    busy,
    onNew,
    onClearGroup,
    onDelete,
    onArchive,
    onUnarchive,
    openChatSession,
    activeSessionId,
  }
}

export function SidebarHeader() {
  return (
    <div className="mb-1 flex items-center justify-between gap-1">
      <h1 className="shell-brand">Agent 工作区</h1>
    </div>
  )
}

function SectionToggle({
  label,
  expanded,
  onToggle,
  count,
}: {
  label: string
  expanded: boolean
  onToggle: () => void
  count?: number
}) {
  return (
    <button
      type="button"
      className="ui-accordion-trigger rounded-md px-2 py-1.5 text-xs text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
      onClick={onToggle}
      aria-expanded={expanded}
    >
      <span>
        {label}
        {typeof count === 'number' ? <span className="ml-1 text-gray-400">({count})</span> : null}
      </span>
      <svg
        viewBox="0 0 24 24"
        className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>
  )
}

export function SidebarHistory() {
  const archiveExpanded = useUiStore((s) => s.archiveExpanded)
  const setArchiveExpanded = useUiStore((s) => s.setArchiveExpanded)
  const sessionListNonce = useUiStore((s) => s.sessionListNonce)
  const getRunning = useRunningSessions()
  const activeWorkspaceId = useUiStore((s) => s.activeWorkspaceId)
  const setActiveWorkspaceId = useUiStore((s) => s.setActiveWorkspaceId)
  const {
    busy,
    onNew,
    onClearGroup,
    onDelete,
    onArchive,
    onUnarchive,
    openChatSession,
    activeSessionId,
  } = useSessionSidebarActions()
  const [sessions, setSessions] = useState<Session[]>([])
  const [projects, setProjects] = useState<WorkspaceProject[]>([])
  const [listError, setListError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null)
  const [pendingClearGroup, setPendingClearGroup] = useState<{
    label: string
    sessionIds: string[]
  } | null>(null)
  const [pendingDeleteWorkspace, setPendingDeleteWorkspace] = useState<WorkspaceProject | null>(
    null,
  )
  const [projectModal, setProjectModal] = useState<
    { mode: 'create' } | { mode: 'edit'; project: WorkspaceProject } | null
  >(null)
  const [projectBusy, setProjectBusy] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [defaultPrimaryRoot, setDefaultPrimaryRoot] = useState('')
  /** 折叠的项目根 id；默认不在集合内 = 展开 */
  const [collapsedRootIds, setCollapsedRootIds] = useState<Set<string>>(() => new Set())

  const reload = useCallback(async () => {
    try {
      setListError(null)
      // 先拉工作区（触发服务端 orphan → 默认根挂靠），再拉会话，避免并行竞态
      const wps = await workspacesApi.list().catch(() => [] as WorkspaceProject[])
      const sess = await workspaceApi.listSessions(true)
      setProjects(wps)
      setSessions(sess)
      // 会话运行态统一对账（绑定层）：以「fetched 全会话 + 服务端活跃 run」整体重建 running，
      // 缺失会话补 done(灰)，保证侧栏每个会话都有状态点；组件不自建分支。
      // 注意这里必须用刚 fetch 到的 sess（而非渲染闭包 activeSessions）：
      // useCallback 不依赖 activeSessions，若引用它会在首次挂载时快照成空数组，导致对账永远空跑。
      const activeIds = sess.filter((s) => !s.archived).map((s) => s.id)
      try {
        const running = await workspaceApi.listRunningSessions()
        useLiveRunsStore.getState().reconcileAll(activeIds, {
          runningSessionIds: running.sessionIds,
          outcomes: running.outcomes,
        })
      } catch {
        // 对账失败不阻断列表刷新；仅以可见全会话补灰点
        useLiveRunsStore.getState().reconcileAll(activeIds)
      }
      if (!useUiStore.getState().activeWorkspaceId && wps[0]) {
        setActiveWorkspaceId(wps[0].id)
      }
    } catch (err) {
      setListError(formatApiError(err))
    }
  }, [setActiveWorkspaceId])

  useEffect(() => {
    void reload()
  }, [reload, sessionListNonce])

  const activeSessions = useMemo(() => sessions.filter((s) => !s.archived), [sessions])
  const archivedSessions = useMemo(() => sessions.filter((s) => s.archived), [sessions])

  const grouped = useMemo(() => {
    const byId = new Map<string, Session[]>()
    const orphan: Session[] = []
    for (const s of activeSessions) {
      if (s.workspaceId) {
        const list = byId.get(s.workspaceId) ?? []
        list.push(s)
        byId.set(s.workspaceId, list)
      } else {
        orphan.push(s)
      }
    }
    return { byId, orphan }
  }, [activeSessions])

  async function openCreateWorkspace(): Promise<void> {
    setProjectError(null)
    try {
      const s = await settingsApi.get()
      setDefaultPrimaryRoot(s.workspaceRoot || '')
    } catch {
      setDefaultPrimaryRoot('')
    }
    setProjectModal({ mode: 'create' })
  }

  function openEditWorkspace(p: WorkspaceProject): void {
    setProjectError(null)
    setProjectModal({ mode: 'edit', project: p })
  }

  async function submitProjectModal(values: {
    name: string
    primaryRoot: string
    extraRoots: string[]
  }): Promise<void> {
    if (!projectModal) return
    setProjectBusy(true)
    setProjectError(null)
    try {
      if (projectModal.mode === 'create') {
        const p = await workspacesApi.create({
          name: values.name,
          primaryRoot: values.primaryRoot,
          ...(values.extraRoots.length ? { extraRoots: values.extraRoots } : {}),
        })
        setActiveWorkspaceId(p.id)
      } else {
        await workspacesApi.update(projectModal.project.id, {
          name: values.name,
          primaryRoot: values.primaryRoot,
          extraRoots: values.extraRoots,
        })
      }
      setProjectModal(null)
      await reload()
    } catch (err) {
      setProjectError(formatApiError(err))
    } finally {
      setProjectBusy(false)
    }
  }

  async function handleDelete(id: string, title: string): Promise<void> {
    setPendingDelete({ id, title })
  }

  async function confirmDelete(): Promise<void> {
    if (!pendingDelete) return
    const { id } = pendingDelete
    setPendingDelete(null)
    setActionError(null)
    const prev = sessions
    setSessions((list) => list.filter((s) => s.id !== id))
    try {
      await onDelete(id)
      await reload()
    } catch (err) {
      setSessions(prev)
      setActionError(formatApiError(err))
    }
  }

  async function confirmClearGroup(): Promise<void> {
    if (!pendingClearGroup) return
    const { sessionIds } = pendingClearGroup
    setPendingClearGroup(null)
    setActionError(null)
    try {
      await onClearGroup(sessionIds)
      await reload()
    } catch (err) {
      setActionError(formatApiError(err))
    }
  }

  async function confirmDeleteWorkspace(): Promise<void> {
    if (!pendingDeleteWorkspace) return
    const target = pendingDeleteWorkspace
    setPendingDeleteWorkspace(null)
    setActionError(null)
    try {
      await workspacesApi.remove(target.id)
      const next = projects.find((p) => p.id !== target.id)
      if (useUiStore.getState().activeWorkspaceId === target.id) {
        setActiveWorkspaceId(next?.id ?? null)
      }
      await reload()
    } catch (err) {
      setActionError(formatApiError(err))
    }
  }

  async function handleArchive(id: string): Promise<void> {
    setActionError(null)
    try {
      await onArchive(id)
      await reload()
      setArchiveExpanded(true)
    } catch (err) {
      setActionError(formatApiError(err))
    }
  }

  async function handleUnarchive(id: string): Promise<void> {
    setActionError(null)
    try {
      await onUnarchive(id)
      await reload()
    } catch (err) {
      setActionError(formatApiError(err))
    }
  }

  function toggleRootCollapsed(id: string): void {
    setCollapsedRootIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function isRootExpanded(id: string): boolean {
    return !collapsedRootIds.has(id)
  }

  const allRootsCollapsed = projects.length > 0 && projects.every((p) => collapsedRootIds.has(p.id))

  function toggleAllRoots(): void {
    setCollapsedRootIds((prev) => {
      if (projects.length === 0) return prev
      if (projects.every((p) => prev.has(p.id))) return new Set()
      return new Set(projects.map((p) => p.id))
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {(listError || actionError) && (
        <p className="mb-1 px-1 text-xs text-red-600" role="alert">
          {listError || actionError}
        </p>
      )}

      <div className="ws-rail-label">
        <span>工作区</span>
        <span className="flex items-center gap-2">
          <button
            type="button"
            className="text-[11px] font-medium normal-case tracking-normal text-[var(--color-ink-muted)] hover:text-[var(--color-ink)] hover:underline"
            onClick={toggleAllRoots}
            disabled={projects.length === 0}
          >
            {allRootsCollapsed ? '展开全部' : '折叠全部'}
          </button>
          <button
            type="button"
            className="text-[11px] font-medium normal-case tracking-normal text-[var(--color-accent)] hover:underline"
            onClick={() => void openCreateWorkspace()}
          >
            + 添加工作区
          </button>
        </span>
      </div>

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
        {projects.length === 0 && grouped.orphan.length === 0 && !listError && (
          <p className="px-2 py-3 text-xs text-[var(--color-ink-muted)]">暂无工作区</p>
        )}
        {projects.map((p) => {
          const selected = p.id === activeWorkspaceId
          const list = grouped.byId.get(p.id) ?? []
          const expanded = isRootExpanded(p.id)
          const folder =
            p.name?.trim() || p.primaryRoot.split('/').filter(Boolean).pop() || p.primaryRoot
          return (
            <div key={p.id} className="ws-project" data-selected={selected}>
              <div className="ws-row" data-selected={selected}>
                <button
                  type="button"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--color-ink-muted)] hover:bg-[var(--color-panel-deep)] hover:text-[var(--color-ink)]"
                  aria-label={expanded ? '折叠' : '展开'}
                  aria-expanded={expanded}
                  onClick={() => toggleRootCollapsed(p.id)}
                >
                  <svg
                    viewBox="0 0 24 24"
                    className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="ws-row-main text-left"
                  onClick={() => {
                    setActiveWorkspaceId(p.id)
                    if (!isRootExpanded(p.id)) {
                      setCollapsedRootIds((prev) => {
                        const next = new Set(prev)
                        next.delete(p.id)
                        return next
                      })
                    }
                  }}
                  title={p.primaryRoot}
                >
                  <span className="ws-row-name block">
                    {folder}
                    <span className="ml-1 font-normal text-[var(--color-ink-muted)]">
                      ({list.length})
                    </span>
                    <RunDot
                      state={
                        list.some((s) => getRunning().stateFor(s.id) === 'running')
                          ? 'running'
                          : null
                      }
                    />
                  </span>
                  <span className="ws-row-path block">{p.primaryRoot}</span>
                </button>
                {p.extraRoots.length > 0 ? (
                  <span className="ws-row-meta shrink-0">+{p.extraRoots.length}</span>
                ) : null}
                <span className="ws-row-actions">
                  <IconBtn
                    label="新对话"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation()
                      void onNew(p.id)
                    }}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="h-3.5 w-3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </IconBtn>
                  <IconBtn
                    label="清空本组"
                    disabled={busy || list.length === 0}
                    onClick={(e) => {
                      e.stopPropagation()
                      setPendingClearGroup({
                        label: folder,
                        sessionIds: list.map((s) => s.id),
                      })
                    }}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="h-3.5 w-3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M3 6h18" />
                      <path d="M8 6V4h8v2" />
                      <path d="M19 6l-1 14H6L5 6" />
                    </svg>
                  </IconBtn>
                  <button
                    type="button"
                    className="shrink-0 text-[10px] text-[var(--color-ink-muted)] hover:text-[var(--color-ink)] hover:underline"
                    onClick={() => openEditWorkspace(p)}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="shrink-0 text-[10px] text-[var(--color-danger)] hover:underline disabled:opacity-40"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation()
                      setPendingDeleteWorkspace(p)
                    }}
                  >
                    删除
                  </button>
                </span>
              </div>
              {expanded ? (
                <ul className="ws-threads space-y-0.5">
                  {list.length === 0 ? (
                    <li className="px-2 py-1 text-[10px] text-[var(--color-ink-muted)]">
                      暂无对话
                    </li>
                  ) : (
                    list.map((s) => {
                      const active = s.id === activeSessionId
                      return (
                        <li key={s.id}>
                          <div className="thread-row" data-active={active}>
                            <button
                              type="button"
                              className="thread-title"
                              onClick={() => {
                                setActiveWorkspaceId(p.id)
                                openChatSession(s.id)
                              }}
                              title={s.title}
                            >
                              <RunDot state={getRunning().stateFor(s.id)} />

                              {s.title}
                            </button>
                            <div className="flex shrink-0 opacity-60 hover:opacity-100">
                              <IconBtn
                                label="归档"
                                disabled={busy}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleArchive(s.id)
                                }}
                              >
                                <svg
                                  viewBox="0 0 24 24"
                                  className="h-3.5 w-3.5"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                >
                                  <rect x="3" y="4" width="18" height="4" rx="1" />
                                  <path d="M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8" />
                                  <path d="M10 12h4" />
                                </svg>
                              </IconBtn>
                              <IconBtn
                                label="删除"
                                disabled={busy}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleDelete(s.id, s.title)
                                }}
                              >
                                <svg
                                  viewBox="0 0 24 24"
                                  className="h-3.5 w-3.5"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                >
                                  <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
                                </svg>
                              </IconBtn>
                            </div>
                          </div>
                        </li>
                      )
                    })
                  )}
                </ul>
              ) : null}
            </div>
          )
        })}
        {grouped.orphan.length > 0 && (
          <ul className="mt-1 space-y-0.5 px-0.5">
            {grouped.orphan.map((s) => {
              const active = s.id === activeSessionId
              return (
                <li key={s.id}>
                  <div className="thread-row" data-active={active}>
                    <button
                      type="button"
                      className="thread-title"
                      onClick={() => openChatSession(s.id)}
                      title={s.title}
                    >
                      <RunDot state={getRunning().stateFor(s.id)} />

                      {s.title}
                    </button>
                    <div className="flex shrink-0 opacity-60 hover:opacity-100">
                      <IconBtn
                        label="归档"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleArchive(s.id)
                        }}
                      >
                        <svg
                          viewBox="0 0 24 24"
                          className="h-3.5 w-3.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                        >
                          <rect x="3" y="4" width="18" height="4" rx="1" />
                          <path d="M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8" />
                          <path d="M10 12h4" />
                        </svg>
                      </IconBtn>
                      <IconBtn
                        label="删除"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleDelete(s.id, s.title)
                        }}
                      >
                        <svg
                          viewBox="0 0 24 24"
                          className="h-3.5 w-3.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                        >
                          <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
                        </svg>
                      </IconBtn>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="mt-1 border-t border-[var(--color-line)] pt-1">
        <SectionToggle
          label="归档"
          expanded={archiveExpanded}
          onToggle={() => setArchiveExpanded(!archiveExpanded)}
          count={archivedSessions.length}
        />
        {archiveExpanded && (
          <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto text-sm">
            {archivedSessions.length === 0 && !listError && (
              <li className="px-2 py-2 text-xs text-[var(--color-ink-muted)]">暂无归档</li>
            )}
            {archivedSessions.map((s) => (
              <li key={s.id}>
                <div className="thread-row">
                  <button
                    type="button"
                    className="thread-title text-[var(--color-ink-muted)]"
                    onClick={() => openChatSession(s.id)}
                    title={`${s.title}（已归档）`}
                  >
                    <RunDot state={getRunning().stateFor(s.id)} />

                    {s.title}
                  </button>
                  <div className="flex shrink-0 opacity-60 hover:opacity-100">
                    <IconBtn
                      label="恢复"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleUnarchive(s.id)
                      }}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className="h-3.5 w-3.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <path d="M3 12a9 9 0 101.5-5" />
                        <path d="M3 4v5h5" />
                      </svg>
                    </IconBtn>
                    <IconBtn
                      label="删除"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDelete(s.id, s.title)
                      }}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className="h-3.5 w-3.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
                      </svg>
                    </IconBtn>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={pendingDelete != null}
        title="删除会话"
        message={
          pendingDelete
            ? `确定删除会话「${pendingDelete.title}」？\n\n将从数据库永久删除该会话及消息记录，无法恢复。`
            : ''
        }
        confirmLabel="删除"
        danger
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void confirmDelete()}
      />

      <ConfirmDialog
        open={pendingClearGroup != null}
        title="清空本组对话"
        message={
          pendingClearGroup
            ? `确定清空「${pendingClearGroup.label}」下的 ${pendingClearGroup.sessionIds.length} 条对话？\n\n仅删除该项目根下的未归档会话，归档区不受影响。`
            : ''
        }
        confirmLabel="清空"
        danger
        onCancel={() => setPendingClearGroup(null)}
        onConfirm={() => void confirmClearGroup()}
      />

      <ConfirmDialog
        open={pendingDeleteWorkspace != null}
        title="删除工作区"
        message={
          pendingDeleteWorkspace
            ? `确定删除工作区「${pendingDeleteWorkspace.name}」？\n\n工作区记录会被永久删除，但该工作区下的会话和消息会保留，并移至未归属工作区。`
            : ''
        }
        confirmLabel="删除工作区"
        danger
        onCancel={() => setPendingDeleteWorkspace(null)}
        onConfirm={() => void confirmDeleteWorkspace()}
      />

      {projectModal ? (
        <WorkspaceProjectModal
          mode={projectModal.mode}
          initial={projectModal.mode === 'edit' ? projectModal.project : null}
          defaultPrimaryRoot={defaultPrimaryRoot}
          busy={projectBusy}
          error={projectError}
          onClose={() => {
            if (!projectBusy) {
              setProjectModal(null)
              setProjectError(null)
            }
          }}
          onSubmit={submitProjectModal}
        />
      ) : null}
    </div>
  )
}
