/**
 * Level 2 fullscreen panorama for workspaces, engineering trees, remote agents,
 * and cross-project session search.
 *
 * Left column: local directories, engineering-tree projects (with snapshot
 * counts and quick snapshot), and Remote Agent nodes.
 * Center column: selected project details or Remote Agent SSH diagnostics.
 * Right column: full-text session search, parallel child rows, and one-click
 * switch back to the conversation.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  closeWorkshop,
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
} from '../../agent/holographic-ui-store'
import { getParallelTasks, parallelSnapshot, subscribeParallel } from '../../agent/parallel-store'
import { openNodeTreeWithBranches } from '../../agent/tree-branch'
import {
  getTreeVersion,
  loadTree,
  setTreeDialogTarget,
  subscribeTree,
  treeState,
} from '../../agent/tree-store'
import { isTuiHostConnected, tuiNewSession, tuiPatchSessionMeta } from '../../agent/tui-host-api'
import { SshRemotePanel } from '../../components/settings/SshRemotePanel'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { emptySession } from '../../fixtures'
import { setSessionModel } from '../../llm/session-models'
import { getLlmHub } from '../../llm/store'
import { useSshRemote } from '../../settings/ssh-remote'
import { formatExactWhen, formatWhen } from '../../sidebar/arrange'
import { ParallelSessionRows } from '../../sidebar/ParallelSessionRows'
import { useDesktop } from '../../store'
import type { Project, Session } from '../../types'
import { useNow } from '../../lib/use-now'

const KIND_LABEL: Record<Project['kind'], string> = {
  local: '本地目录',
  tree: '工程树',
  remote: '远程主机',
}

function matchSession(session: Session, project: Project | undefined, needle: string): boolean {
  if (!needle) return true
  if (session.title.toLowerCase().includes(needle)) return true
  if (project?.name.toLowerCase().includes(needle)) return true
  if (project?.location.toLowerCase().includes(needle)) return true
  return session.messages.some((message) => message.text.toLowerCase().includes(needle))
}

export function WorkspaceCenter() {
  const { state, session: activeSession, dispatch } = useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  useSyncExternalStore(subscribeParallel, parallelSnapshot, parallelSnapshot)
  const now = useNow()

  const open = getHolographicUi().activeWorkshop === 'workspace'
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    activeSession.projectId || state.projects[0]?.id || null,
  )
  const [search, setSearch] = useState('')
  const [showSshPanel, setShowSshPanel] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeWorkshop()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  useEffect(() => {
    if (!open) return
    if (selectedProjectId && state.projects.some((item) => item.id === selectedProjectId)) return
    setSelectedProjectId(activeSession.projectId || state.projects[0]?.id || null)
  }, [open, selectedProjectId, state.projects, activeSession.projectId])

  const selectedProject =
    state.projects.find((item) => item.id === selectedProjectId) ?? state.projects[0] ?? null

  // Hydrate node counts for engineering-tree projects while the panorama is open.
  useEffect(() => {
    if (!open || !isTuiHostConnected()) return
    for (const project of state.projects) {
      if (project.kind !== 'tree' || !project.location.trim()) continue
      const entry = treeState(project.id)
      if (!entry.loaded && !entry.loading) {
        void loadTree(project.id, project.location)
      }
    }
  }, [open, state.projects])

  const projectMap = useMemo(
    () => new Map(state.projects.map((project) => [project.id, project])),
    [state.projects],
  )

  const localProjects = state.projects.filter((project) => project.kind === 'local')
  const treeProjects = state.projects.filter((project) => project.kind === 'tree')
  const remoteProjects = state.projects.filter((project) => project.kind === 'remote')

  const filteredSessions = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return [...state.sessions]
      .filter((session) => matchSession(session, projectMap.get(session.projectId), needle))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [state.sessions, projectMap, search])

  if (!open) return null

  const createChat = (project: Project) => {
    const modelId = getLlmHub().activeModelId
    if (!isTuiHostConnected()) {
      const local = emptySession(project.id, '新会话', undefined, modelId)
      setSessionModel(local.id, modelId)
      dispatch({ type: 'add-session', session: local })
      closeWorkshop()
      return
    }
    void tuiNewSession({ projectId: project.id, title: '新会话' }).then((created) => {
      const id = created.id
      if (id) void tuiPatchSessionMeta(id, { projectId: project.id, title: '新会话' })
      const local = emptySession(project.id, '新会话', id, modelId)
      setSessionModel(local.id, modelId)
      dispatch({ type: 'add-session', session: local })
      closeWorkshop()
    })
  }

  const startSnapshot = (project: Project) => {
    if (!project.location.trim()) return
    setTreeDialogTarget({ kind: 'snapshot', projectId: project.id, location: project.location })
    closeWorkshop()
    dispatch({ type: 'dialog', dialog: 'snapshot' })
  }

  const openTree = (project: Project) => {
    closeWorkshop()
    openNodeTreeWithBranches(project.id)
  }

  const switchSession = (sessionId: string) => {
    dispatch({ type: 'select-session', id: sessionId })
    closeWorkshop()
  }

  return (
    <div
      className="workspace-center"
      role="dialog"
      aria-modal="true"
      aria-label="工作区与远程主机中心"
    >
      <header className="workspace-center-head">
        <div className="workspace-center-title">
          <Icon name="panes" size={15} />
          <h2>工作区与远程节点中心</h2>
          <span className="workspace-center-count">
            {state.projects.length} 项目 · {state.sessions.length} 会话
          </span>
        </div>
        <div className="workspace-center-head-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              closeWorkshop()
              dispatch({ type: 'dialog', dialog: 'open' })
            }}
          >
            打开目录
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              closeWorkshop()
              dispatch({ type: 'dialog', dialog: 'create' })
            }}
          >
            创建项目
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              closeWorkshop()
              dispatch({ type: 'dialog', dialog: 'tree' })
            }}
          >
            新建工程树
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              closeWorkshop()
              dispatch({ type: 'dialog', dialog: 'remote' })
            }}
          >
            + 远程主机
          </button>
          <Tip label="关闭 · Esc">
            <button
              type="button"
              className="workspace-icon-btn"
              aria-label="关闭工作区中心"
              onClick={() => closeWorkshop()}
            >
              <Icon name="close" size={14} />
            </button>
          </Tip>
        </div>
      </header>

      <div className="workspace-center-grid">
        <section className="workspace-col" aria-label="项目与节点列表">
          <ProjectGroup
            title="工程树项目"
            projects={treeProjects}
            selectedId={selectedProject?.id ?? null}
            onSelect={setSelectedProjectId}
            onSnapshot={startSnapshot}
          />
          <ProjectGroup
            title="本地目录"
            projects={localProjects}
            selectedId={selectedProject?.id ?? null}
            onSelect={setSelectedProjectId}
          />
          <ProjectGroup
            title="远程主机"
            projects={remoteProjects}
            selectedId={selectedProject?.id ?? null}
            onSelect={setSelectedProjectId}
          />
          {state.projects.length === 0 ? <p className="workspace-empty">还没有任何项目。</p> : null}
        </section>

        <section className="workspace-col workspace-col-detail" aria-label="详情">
          {selectedProject ? (
            selectedProject.kind === 'remote' ? (
              <RemoteProjectDetail
                project={selectedProject}
                sessions={state.sessions.filter((item) => item.projectId === selectedProject.id)}
                showSshPanel={showSshPanel}
                onToggleSsh={() => setShowSshPanel((value) => !value)}
                onNewChat={() => createChat(selectedProject)}
                onOpenRemoteDialog={() => {
                  closeWorkshop()
                  dispatch({ type: 'dialog', dialog: 'remote' })
                }}
                onSelectSession={switchSession}
              />
            ) : (
              <LocalProjectDetail
                project={selectedProject}
                sessions={state.sessions.filter((item) => item.projectId === selectedProject.id)}
                now={now}
                onNewChat={() => createChat(selectedProject)}
                onOpenTree={() => openTree(selectedProject)}
                onSnapshot={() => startSnapshot(selectedProject)}
                onSelectSession={switchSession}
              />
            )
          ) : (
            <p className="workspace-empty">从左侧选择一个项目或远程主机查看详情。</p>
          )}
        </section>

        <section className="workspace-col workspace-col-sessions" aria-label="跨项目会话检索">
          <div className="workspace-search-bar">
            <Icon name="search" size={13} />
            <input
              type="search"
              value={search}
              placeholder="搜索所有项目的会话标题与内容…"
              aria-label="跨项目搜索会话"
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <div className="workspace-session-results">
            {filteredSessions.map((session) => {
              const project = projectMap.get(session.projectId)
              const parallelCount = getParallelTasks(session.id).length
              return (
                <div
                  key={session.id}
                  className={
                    session.id === activeSession.id
                      ? 'workspace-session-card active'
                      : 'workspace-session-card'
                  }
                >
                  <button
                    type="button"
                    className="workspace-session-pick"
                    onClick={() => switchSession(session.id)}
                  >
                    <span className="workspace-session-title">{session.title}</span>
                    <span className="workspace-session-meta">
                      <span>{project?.name ?? '未分组'}</span>
                      <span>·</span>
                      <span title={formatExactWhen(session.updatedAt)}>
                        {formatWhen(session.updatedAt, now)}
                      </span>
                      {parallelCount > 0 ? (
                        <span className="workspace-chip accent">{parallelCount} 并行</span>
                      ) : null}
                    </span>
                  </button>
                  <ParallelSessionRows parentId={session.id} />
                </div>
              )
            })}
            {filteredSessions.length === 0 ? (
              <p className="workspace-empty">没有匹配的会话。</p>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  )
}

function ProjectGroup({
  title,
  projects,
  selectedId,
  onSelect,
  onSnapshot,
}: {
  title: string
  projects: Project[]
  selectedId: string | null
  onSelect: (id: string) => void
  onSnapshot?: (project: Project) => void
}) {
  if (projects.length === 0) return null
  return (
    <div className="workspace-group">
      <div className="workspace-group-head">
        <h3>{title}</h3>
        <span>{projects.length}</span>
      </div>
      <div className="workspace-group-list">
        {projects.map((project) => {
          const entry = project.kind === 'tree' ? treeState(project.id) : null
          const snapshotCount = entry?.nodes.length ?? 0
          return (
            <div
              key={project.id}
              className={
                project.id === selectedId ? 'workspace-project-row on' : 'workspace-project-row'
              }
            >
              <button
                type="button"
                className="workspace-project-btn"
                onClick={() => onSelect(project.id)}
              >
                <Icon
                  name={
                    project.kind === 'remote' ? 'globe' : project.kind === 'tree' ? 'tree' : 'panes'
                  }
                  size={13}
                />
                <span className="workspace-project-copy">
                  <span className="workspace-project-name">{project.name}</span>
                  <span className="workspace-project-loc" title={project.location}>
                    {project.location || KIND_LABEL[project.kind]}
                  </span>
                </span>
                {project.kind === 'tree' ? (
                  <span className="workspace-chip">
                    {entry?.loading ? '…' : `${snapshotCount} 快照`}
                  </span>
                ) : null}
              </button>
              {project.kind === 'tree' && onSnapshot ? (
                <button
                  type="button"
                  className="workspace-snap-btn"
                  title="拍摄新快照"
                  onClick={() => onSnapshot(project)}
                >
                  + 快照
                </button>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function LocalProjectDetail({
  project,
  sessions,
  now,
  onNewChat,
  onOpenTree,
  onSnapshot,
  onSelectSession,
}: {
  project: Project
  sessions: Session[]
  now: number
  onNewChat: () => void
  onOpenTree: () => void
  onSnapshot: () => void
  onSelectSession: (id: string) => void
}) {
  const tree = project.kind === 'tree' ? treeState(project.id) : null
  const recentNodes = tree ? [...tree.nodes].sort((a, b) => b.timeMs - a.timeMs).slice(0, 6) : []

  return (
    <div className="workspace-detail">
      <div className="workspace-detail-head">
        <div>
          <span className="workspace-chip">{KIND_LABEL[project.kind]}</span>
          <h3>{project.name}</h3>
          <code className="workspace-detail-path">{project.location || '未设置路径'}</code>
        </div>
        <div className="workspace-detail-actions">
          <button type="button" className="btn solid" onClick={onNewChat}>
            新建对话
          </button>
          {project.kind === 'tree' ? (
            <>
              <button type="button" className="btn ghost" onClick={onOpenTree}>
                打开节点树
              </button>
              <button type="button" className="btn ghost" onClick={onSnapshot}>
                + 快照
              </button>
            </>
          ) : null}
        </div>
      </div>

      {project.kind === 'tree' ? (
        <div className="workspace-detail-block">
          <h4>工程树快照 ({tree?.nodes.length ?? 0})</h4>
          {recentNodes.length === 0 ? (
            <p className="workspace-empty">
              {tree?.loading ? '正在加载快照…' : '暂无快照或宿主未连接。'}
            </p>
          ) : (
            <ul className="workspace-timeline">
              {recentNodes.map((node) => (
                <li key={node.id} data-head={node.id === tree?.checkoutId || undefined}>
                  <span className="workspace-node-seq">#{node.seq}</span>
                  <span className="workspace-node-msg">{node.message}</span>
                  <span className="workspace-node-branch">{node.branch}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="workspace-detail-block">
        <h4>该项目会话 ({sessions.length})</h4>
        <div className="workspace-mini-sessions">
          {sessions.slice(0, 8).map((session) => (
            <button
              key={session.id}
              type="button"
              className="workspace-mini-session"
              onClick={() => onSelectSession(session.id)}
            >
              <span>{session.title}</span>
              <span>{formatWhen(session.updatedAt, now)}</span>
            </button>
          ))}
          {sessions.length === 0 ? <p className="workspace-empty">暂无对话。</p> : null}
        </div>
      </div>
    </div>
  )
}

function RemoteProjectDetail({
  project,
  sessions,
  showSshPanel,
  onToggleSsh,
  onNewChat,
  onOpenRemoteDialog,
  onSelectSession,
}: {
  project: Project
  sessions: Session[]
  showSshPanel: boolean
  onToggleSsh: () => void
  onNewChat: () => void
  onOpenRemoteDialog: () => void
  onSelectSession: (id: string) => void
}) {
  const { profile, discover, hasPassphrase } = useSshRemote()
  const hostLabel = profile.sshConfigHost || profile.host || '未配置'
  const portLabel = profile.port || '22'
  const userLabel = profile.user || '默认用户'
  const warnings = discover?.warnings ?? []

  return (
    <div className="workspace-detail">
      <div className="workspace-detail-head">
        <div>
          <span className="workspace-chip accent">远程主机</span>
          <h3>{project.name}</h3>
          <code className="workspace-detail-path">{project.location}</code>
        </div>
        <div className="workspace-detail-actions">
          <button type="button" className="btn solid" onClick={onNewChat}>
            新建对话
          </button>
          <button type="button" className="btn ghost" onClick={onOpenRemoteDialog}>
            连接远程项目
          </button>
          <button type="button" className="btn ghost" onClick={onToggleSsh}>
            {showSshPanel ? '收起 SSH 配置' : 'SSH 配置与诊断'}
          </button>
        </div>
      </div>

      <dl className="workspace-facts">
        <dt>SSH 配置</dt>
        <dd>{hostLabel}</dd>
        <dt>传输方式</dt>
        <dd>{profile.authKind === 'sshConfig' ? '~/.ssh/config' : '私钥直连'}</dd>
        <dt>主机与端口</dt>
        <dd>
          {userLabel}@{profile.host || hostLabel}:{portLabel}
        </dd>
        <dt>默认工作根</dt>
        <dd>{profile.remoteWorkspaceRoot || '—'}</dd>
        <dt>私钥口令</dt>
        <dd>{hasPassphrase ? '已保存' : '未设置'}</dd>
      </dl>

      {warnings.length > 0 ? (
        <div className="workspace-detail-block">
          <h4>SSH 诊断提示</h4>
          <ul className="workspace-warnings">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {showSshPanel ? (
        <div className="workspace-detail-block workspace-ssh-embed">
          <SshRemotePanel />
        </div>
      ) : null}

      <div className="workspace-detail-block">
        <h4>远端会话 ({sessions.length})</h4>
        <div className="workspace-mini-sessions">
          {sessions.slice(0, 6).map((session) => (
            <button
              key={session.id}
              type="button"
              className="workspace-mini-session"
              onClick={() => onSelectSession(session.id)}
            >
              <span>{session.title}</span>
              <span>{session.messages.length} 条记录</span>
            </button>
          ))}
          {sessions.length === 0 ? <p className="workspace-empty">暂无远端对话。</p> : null}
        </div>
      </div>
    </div>
  )
}
