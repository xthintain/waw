import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import {
  isTuiHostConnected,
  tuiDeleteProject,
  tuiDeleteSession,
  tuiNewSession,
  tuiPatchSessionMeta,
  tuiUpsertProject,
} from '../agent/tui-host-api'
import {
  bootstrapProject,
  bootstrapState,
  getBootstrapVersion,
  subscribeBootstrap,
} from '../agent/tree-bootstrap'
import {
  closePopover,
  getHolographicUi,
  subscribeHolographicUi,
} from '../agent/holographic-ui-store'
import { openNodeTreeWithBranches } from '../agent/tree-branch'
import { Icon } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import { emptySession } from '../fixtures'
import { confirmRequest, promptRequest } from '../lib/dialog-request'
import { getLlmHub } from '../llm/store'
import { forgetSessionModel, setSessionModel } from '../llm/session-models'
import { formatRunDuration } from '../lib/run-clock-format'
import { UiSlot } from '../plugin/UiSlot'
import { sessionRun, useDesktop } from '../store'
import type { Project, Session } from '../types'
import { useNow } from '../lib/use-now'
import { formatExactWhen, formatWhen, sortProjects, sortSessions } from './arrange'
import { itemActions } from './item-actions'
import type { RowMenuEntry, RowMenuRequest } from './row-menu'
import { RowMenu } from './RowMenu'
import { ParallelSessionRows } from './ParallelSessionRows'
import { sessionRowStatus } from './session-row-status'
import { getSidebarPrefs, setProjectExpanded, subscribeSidebarPrefs } from './prefs'
import { ProjectIcon } from './ProjectIcon'
import { RemoteProjectMark } from './RemoteProjectMark'
import { SidebarArrange } from './SidebarArrange'
import { TreeProjectMark } from './TreeProjectMark'
import { TreeTimeline } from './TreeTimeline'

/** Path / host under the project name (last two path segments, or remote host).
 *
 * Split into parents and leaf so the segment that actually names this project
 * can carry the ink while its parents stay quiet — two checkouts of the same
 * repo differ only in the leaf.
 */
function projectWhereParts(
  location: string,
  kind: 'local' | 'remote' | 'tree',
): { parents: string | null; leaf: string } {
  const fallback = kind === 'remote' ? '远程工作区' : kind === 'tree' ? '工程树项目' : '本地工作区'
  const raw = location.trim()
  if (!raw) return { parents: null, leaf: fallback }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const rest = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    return { parents: null, leaf: rest.split(/[/?#]/)[0] || raw }
  }
  const parts = raw
    .replace(/[/\\]+$/, '')
    .split(/[/\\]/)
    .filter(Boolean)
  if (parts.length >= 2) {
    return { parents: parts.slice(-2, -1).join('/'), leaf: parts[parts.length - 1] ?? fallback }
  }
  return { parents: null, leaf: parts[0] || fallback }
}

export function SessionList() {
  const { state, dispatch } = useDesktop()
  /** Ages the "N 分钟前 / 昨天 04:03" labels without reloading the sidebar. */
  const now = useNow()
  const prefs = useSyncExternalStore(subscribeSidebarPrefs, getSidebarPrefs, getSidebarPrefs)
  // The engineering-tree bootstrap lives outside app state; its phases are the
  // only progress a freshly created project can show before the first node.
  useSyncExternalStore(subscribeBootstrap, getBootstrapVersion, getBootstrapVersion)
  const projects = sortProjects(state.projects, state.sessions, prefs.arrange, prefs.showArchived)
  /** Guard against ghost double-clicks flipping expand twice. */
  const toggleLockRef = useRef(new Map<string, number>())
  /** One menu at a time: rows share this state, so a second right-click moves it. */
  const [rowMenu, setRowMenu] = useState<RowMenuRequest | null>(null)
  const mountedRef = useRef(true)
  const pendingProjectRef = useRef<string | null>(null)
  const [newChatError, setNewChatError] = useState<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const openRowMenu = (event: MouseEvent<HTMLElement>, label: string, items: RowMenuEntry[]) => {
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    // Keyboard-triggered contextmenu events carry no pointer position.
    const keyboard = event.clientX === 0 && event.clientY === 0
    setRowMenu({
      x: keyboard ? rect.left + 14 : event.clientX,
      y: keyboard ? rect.top + rect.height : event.clientY,
      label,
      items,
    })
  }

  const openRowMenuFromKeyboard = (
    event: KeyboardEvent<HTMLElement>,
    label: string,
    items: RowMenuEntry[],
  ) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    setRowMenu({
      x: rect.left + 14,
      y: rect.top + rect.height,
      label,
      items,
      trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      fromKeyboard: true,
    })
  }

  const newChatInProject = (projectId: string) => {
    if (pendingProjectRef.current !== null) return
    setNewChatError(null)
    const modelId = getLlmHub().activeModelId
    if (!isTuiHostConnected()) {
      setProjectExpanded(projectId, true)
      const local = emptySession(projectId, '新会话', undefined, modelId)
      setSessionModel(local.id, modelId)
      dispatch({ type: 'add-session', session: local })
      closePopover()
      return
    }

    pendingProjectRef.current = projectId
    const initialPopover = getHolographicUi().activePopover
    let popoverChanged = false
    const unsubscribePopover = subscribeHolographicUi(() => {
      if (getHolographicUi().activePopover !== initialPopover) {
        popoverChanged = true
      }
    })
    const isStillActive = () => mountedRef.current && !popoverChanged

    void (async () => {
      try {
        const created = await tuiNewSession({ projectId, title: '新会话' })
        if (!created.ok || !created.id) {
          if (isStillActive()) {
            setNewChatError('创建会话失败，请确认 TUI host 连接正常')
          }
          return
        }
        const id = created.id
        void tuiPatchSessionMeta(id, { projectId, title: '新会话' })
        const local = emptySession(projectId, '新会话', id, modelId)
        setSessionModel(local.id, modelId)
        if (!isStillActive()) {
          dispatch({ type: 'attach-session', session: local })
          return
        }
        setProjectExpanded(projectId, true)
        dispatch({ type: 'add-session', session: local })
        if (initialPopover === 'workspace') {
          closePopover()
        }
      } catch {
        if (isStillActive()) {
          setNewChatError('创建会话失败，请确认 TUI host 连接正常')
        }
      } finally {
        unsubscribePopover()
        if (pendingProjectRef.current === projectId) {
          pendingProjectRef.current = null
        }
      }
    })()
  }

  /** Built on demand so the menu always closes over the row's latest state. */
  const projectMenuItems = (project: Project): RowMenuEntry[] =>
    itemActions({
      pinned: project.pinned,
      archived: project.archived,
      onNewChat: () => newChatInProject(project.id),
      onConvertTree:
        project.kind === 'local' && project.location.trim()
          ? async () => {
              if (
                !(await confirmRequest({
                  title: '转为工程树',
                  body: `会在「${project.name}」里初始化 .bdynd、挂载 Git 历史并拍摄第一个快照。失败时交给默认模型自动修复，不打断你。`,
                  confirmLabel: '转为工程树',
                }))
              )
                return
              void bootstrapProject(project, 'convert')
            }
          : undefined,
      onNodeTree: project.kind === 'tree' ? () => openNodeTreeWithBranches(project.id) : undefined,
      onRename: async () => {
        const next = (
          await promptRequest({
            title: '重命名项目',
            value: project.name,
            confirmLabel: '重命名',
          })
        )?.trim()
        if (!next || next === project.name) return
        dispatch({ type: 'rename-project', id: project.id, name: next })
        void tuiUpsertProject({ ...project, name: next })
      },
      onPin: () => {
        dispatch({ type: 'toggle-project-pin', id: project.id })
        void tuiUpsertProject({ ...project, pinned: !project.pinned })
      },
      onArchive: () => {
        dispatch({ type: 'toggle-project-archive', id: project.id })
        void tuiUpsertProject({ ...project, archived: !project.archived })
      },
      onDelete: async () => {
        if (
          !(await confirmRequest({
            title: '删除项目',
            body: `「${project.name}」及其对话将被删除，此操作不可恢复。`,
            confirmLabel: '删除',
            danger: true,
          }))
        )
          return
        dispatch({ type: 'delete-project', id: project.id })
        void tuiDeleteProject(project.id, { deleteSessions: true })
      },
    })

  const sessionMenuItems = (session: Session): RowMenuEntry[] =>
    itemActions({
      pinned: session.pinned,
      archived: session.archived,
      onRename: async () => {
        const next = (
          await promptRequest({
            title: '重命名对话',
            value: session.title,
            confirmLabel: '重命名',
          })
        )?.trim()
        if (!next || next === session.title) return
        dispatch({ type: 'rename-session', id: session.id, title: next })
        void tuiPatchSessionMeta(session.id, { title: next })
      },
      onPin: () => {
        dispatch({ type: 'toggle-session-pin', id: session.id })
        void tuiPatchSessionMeta(session.id, { pinned: !session.pinned })
      },
      onArchive: () => {
        dispatch({ type: 'toggle-session-archive', id: session.id })
        void tuiPatchSessionMeta(session.id, { archived: !session.archived })
      },
      onDelete: async () => {
        if (
          !(await confirmRequest({
            title: '删除对话',
            body: `「${session.title}」将被删除，此操作不可恢复。`,
            confirmLabel: '删除',
            danger: true,
          }))
        )
          return
        forgetSessionModel(session.id)
        dispatch({ type: 'delete-session', id: session.id })
        void tuiDeleteSession(session.id)
      },
    })

  const expanded = new Set(prefs.expandedProjectIds)

  return (
    <UiSlot id="sidebar.sessions">
      <div className="session-list">
        <UiSlot id="sidebar.arrange">
          <SidebarArrange />
        </UiSlot>
        {newChatError ? (
          <div className="workspace-remote-error" role="alert">
            <span>{newChatError}</span>
            <button
              type="button"
              className="workspace-remote-error-dismiss"
              aria-label="关闭错误提示"
              onClick={() => setNewChatError(null)}
            >
              ×
            </button>
          </div>
        ) : null}
        {projects.map((project) => {
          const sessions = sortSessions(
            state.sessions.filter((session) => session.projectId === project.id),
            prefs.arrange,
            prefs.showArchived,
          )
          const open = expanded.has(project.id)
          const where = projectWhereParts(project.location, project.kind)
          const hasActive = sessions.some((session) => session.id === state.activeSessionId)
          const boot = bootstrapState(project.id)
          const bootLabel =
            boot.phase === 'checking'
              ? '检查…'
              : boot.phase === 'initializing'
                ? '初始化…'
                : boot.phase === 'snapshotting'
                  ? '首快照…'
                  : boot.phase === 'repairing'
                    ? '修复中…'
                    : null
          return (
            <UiSlot key={project.id} id="sidebar.project">
              <div
                className={[
                  'project-block',
                  open ? '' : 'collapsed',
                  project.archived ? 'archived' : '',
                  hasActive ? 'active' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div
                  className={`group project-head${
                    project.kind === 'remote'
                      ? ' remote-kind'
                      : project.kind === 'tree'
                        ? ' tree-kind'
                        : ''
                  }${open ? ' open' : ''}`}
                  onContextMenu={(event) =>
                    openRowMenu(event, '项目操作', projectMenuItems(project))
                  }
                  onKeyDown={(event) =>
                    openRowMenuFromKeyboard(event, '项目操作', projectMenuItems(project))
                  }
                >
                  <button
                    type="button"
                    className="project-toggle"
                    aria-expanded={open}
                    title={open ? '折叠对话' : '展开对话'}
                    onClick={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      const now = Date.now()
                      const until = toggleLockRef.current.get(project.id) ?? 0
                      if (now < until) return
                      toggleLockRef.current.set(project.id, now + 220)
                      // Drive from visible `open` so a second event cannot race-read prefs mid-flip.
                      setProjectExpanded(project.id, !open)
                    }}
                  >
                    {project.kind === 'remote' ? (
                      <RemoteProjectMark location={project.location} open={open} />
                    ) : project.kind === 'tree' ? (
                      <TreeProjectMark />
                    ) : (
                      <span className="project-mark" title="本地工作区">
                        <ProjectIcon open={open} />
                      </span>
                    )}
                    <span className="group-meta">
                      <span className="group-name">
                        {project.pinned ? (
                          <Tip label="已置顶">
                            <span className="pin-dot">
                              <span className="sr-only">已置顶</span>
                            </span>
                          </Tip>
                        ) : null}
                        <span className="group-name-text" title={project.name}>
                          {project.name}
                        </span>
                        {project.kind === 'tree' ? (
                          <Tip label="工程树 · .bdynd + Git + 网盘快照">
                            <span className="tag-glyph tree-glyph" aria-label="工程树">
                              <Icon name="tree" size={10} />
                            </span>
                          </Tip>
                        ) : null}
                        {project.archived ? (
                          <Tip label="已归档">
                            <span className="tag-glyph" aria-label="已归档">
                              <Icon name="archive" size={10} />
                            </span>
                          </Tip>
                        ) : null}
                      </span>
                      <span className="group-sub">
                        <span className="group-where" title={project.location || undefined}>
                          {where.parents ? (
                            <span className="group-where-parents">{where.parents}/</span>
                          ) : null}
                          <span className="group-where-leaf">{where.leaf}</span>
                        </span>
                        {bootLabel ? (
                          <Tip label={boot.note ?? bootLabel}>
                            <span className="project-boot" aria-label={bootLabel}>
                              <i className="project-boot-spin" aria-hidden />
                              <span className="sr-only">{bootLabel}</span>
                            </span>
                          </Tip>
                        ) : boot.phase === 'degraded' ? (
                          // A span, not a button: this row is already a button.
                          // Retrying lives in the node-tree panel, which has room
                          // for a real action.
                          <Tip label={boot.note ?? boot.error ?? '工程树初始化未完成'}>
                            <span className="project-boot stuck" aria-label="工程树初始化未完成">
                              <Icon name="alert" size={10} />
                            </span>
                          </Tip>
                        ) : null}
                        {sessions.length > 0 ? (
                          <span className="session-count" title={`${sessions.length} 条对话`}>
                            {sessions.length}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                </div>
                {open ? <TreeTimeline project={project} /> : null}
                <div className="project-sessions" hidden={!open} aria-hidden={!open}>
                  {sessions.map((session) => {
                    const live = sessionRun(state, session.id)
                    const lastRun =
                      !live && state.lastRun?.sessionId === session.id ? state.lastRun : null
                    const rowStatus = sessionRowStatus(live, lastRun)
                    return (
                      <UiSlot key={session.id} id="sidebar.session">
                        <div
                          className={
                            session.id === state.activeSessionId
                              ? session.archived
                                ? 'row on archived'
                                : 'row on'
                              : session.archived
                                ? 'row archived'
                                : 'row'
                          }
                          onContextMenu={(event) =>
                            openRowMenu(event, '对话操作', sessionMenuItems(session))
                          }
                          onKeyDown={(event) =>
                            openRowMenuFromKeyboard(event, '对话操作', sessionMenuItems(session))
                          }
                        >
                          <button
                            type="button"
                            className="row-main"
                            tabIndex={open ? 0 : -1}
                            title={session.title}
                            onClick={() => {
                              dispatch({ type: 'select-session', id: session.id })
                              closePopover()
                            }}
                          >
                            <span className="row-title">
                              {session.pinned ? (
                                <Tip label="已置顶">
                                  <span className="pin-dot">
                                    <span className="sr-only">已置顶</span>
                                  </span>
                                </Tip>
                              ) : null}
                              <span className="row-title-text">{session.title}</span>
                              {session.archived ? (
                                <Tip label="已归档">
                                  <span className="tag-glyph" aria-label="已归档">
                                    <Icon name="archive" size={10} />
                                  </span>
                                </Tip>
                              ) : null}
                            </span>
                            <span className="sub" title={formatExactWhen(session.updatedAt)}>
                              {rowStatus?.kind === 'running' ? (
                                <SessionRunStatus startedAt={rowStatus.startedAt} />
                              ) : rowStatus?.kind === 'complete' ? (
                                <span className="row-run is-complete" role="status">
                                  <span className="row-run-check" aria-hidden="true">
                                    ✓
                                  </span>
                                  <span className="row-run-label">{rowStatus.label}</span>
                                  {rowStatus.elapsedMs != null ? (
                                    <span className="row-run-time">
                                      {formatRunDuration(rowStatus.elapsedMs)}
                                    </span>
                                  ) : null}
                                </span>
                              ) : (
                                formatWhen(session.updatedAt, now)
                              )}
                            </span>
                          </button>
                        </div>
                        <ParallelSessionRows parentId={session.id} />
                      </UiSlot>
                    )
                  })}
                  {sessions.length === 0 ? <p className="empty-hint">暂无会话</p> : null}
                </div>
              </div>
            </UiSlot>
          )
        })}
        {projects.length === 0 ? <p className="empty-hint">暂无项目</p> : null}
        {rowMenu ? <RowMenu request={rowMenu} onClose={() => setRowMenu(null)} /> : null}
      </div>
    </UiSlot>
  )
}

/** Compact running badge in the sidebar row (spinner + "Running" + clock). */
function SessionRunStatus({ startedAt }: { startedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 100)
    return () => window.clearInterval(id)
  }, [startedAt])

  return (
    <span className="row-run" role="status" aria-live="polite">
      <i className="run-status-spin" aria-hidden />
      <span className="row-run-label">Running</span>
      {startedAt != null ? (
        <span className="row-run-time">{formatRunDuration(Math.max(0, now - startedAt))}</span>
      ) : null}
    </span>
  )
}
