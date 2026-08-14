// 侧栏：顶栏图标（清空/新增）+ 底栏可折叠历史 / 归档区。
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Session } from '@waw/shared-types'
import { formatApiError, workspaceApi } from '../services/api'
import { persistSessionId, useUiStore } from '../stores/ui.store'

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

function useSessionSidebarActions() {
  const activeSessionId = useUiStore((s) => s.activeSessionId)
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

  async function onNew(): Promise<void> {
    setBusy(true)
    try {
      const s = await workspaceApi.createSession()
      bumpSessionList()
      openChatSession(s.id)
    } finally {
      setBusy(false)
    }
  }

  async function onClearAll(): Promise<void> {
    setBusy(true)
    try {
      await workspaceApi.clearActiveSessions()
      resetActiveChat()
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
    onClearAll,
    onDelete,
    onArchive,
    onUnarchive,
    openChatSession,
    activeSessionId,
  }
}

export function SidebarHeader() {
  const { busy, onNew, onClearAll } = useSessionSidebarActions()
  return (
    <div className="mb-3 flex items-center justify-between gap-1">
      <h1 className="truncate text-lg font-bold">Agent 工作区</h1>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconBtn label="清空会话" onClick={() => void onClearAll()} disabled={busy}>
          <svg
            viewBox="0 0 24 24"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M3 6h18" />
            <path d="M8 6V4h8v2" />
            <path d="M19 6l-1 14H6L5 6" />
          </svg>
        </IconBtn>
        <IconBtn label="新增会话" onClick={() => void onNew()} disabled={busy}>
          <svg
            viewBox="0 0 24 24"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </IconBtn>
      </div>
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
  const historyExpanded = useUiStore((s) => s.historyExpanded)
  const setHistoryExpanded = useUiStore((s) => s.setHistoryExpanded)
  const archiveExpanded = useUiStore((s) => s.archiveExpanded)
  const setArchiveExpanded = useUiStore((s) => s.setArchiveExpanded)
  const sessionListNonce = useUiStore((s) => s.sessionListNonce)
  const { busy, onDelete, onArchive, onUnarchive, openChatSession, activeSessionId } =
    useSessionSidebarActions()
  const [sessions, setSessions] = useState<Session[]>([])
  const [listError, setListError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setListError(null)
      setSessions(await workspaceApi.listSessions(true))
    } catch (err) {
      setListError(formatApiError(err))
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload, sessionListNonce])

  const activeSessions = useMemo(() => sessions.filter((s) => !s.archived), [sessions])
  const archivedSessions = useMemo(() => sessions.filter((s) => s.archived), [sessions])

  async function handleDelete(id: string, title: string): Promise<void> {
    if (
      !window.confirm(
        `确定删除会话「${title}」？\n\n将从数据库永久删除该会话及消息记录，无法恢复。`,
      )
    ) {
      return
    }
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
      setHistoryExpanded(true)
    } catch (err) {
      setActionError(formatApiError(err))
    }
  }

  return (
    <div className="mt-auto border-t border-gray-200 pt-2">
      {(listError || actionError) && (
        <p className="mb-1 px-2 text-xs text-red-600" role="alert">
          {listError || actionError}
        </p>
      )}

      <SectionToggle
        label="历史"
        expanded={historyExpanded}
        onToggle={() => setHistoryExpanded(!historyExpanded)}
        count={activeSessions.length}
      />
      {historyExpanded && (
        <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-sm">
          {activeSessions.length === 0 && !listError && (
            <li className="px-2 py-2 text-xs text-gray-400">暂无会话</li>
          )}
          {activeSessions.map((s) => {
            const active = s.id === activeSessionId
            return (
              <li key={s.id}>
                <div
                  className={
                    active
                      ? 'group flex items-center gap-0.5 rounded bg-gray-200'
                      : 'group flex items-center gap-0.5 rounded hover:bg-gray-100'
                  }
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate px-2 py-1.5 text-left"
                    onClick={() => openChatSession(s.id)}
                    title={s.title}
                  >
                    {s.title}
                  </button>
                  <div className="flex shrink-0 opacity-70 group-hover:opacity-100">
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

      <div className="mt-2 border-t border-gray-100 pt-1">
        <SectionToggle
          label="归档"
          expanded={archiveExpanded}
          onToggle={() => setArchiveExpanded(!archiveExpanded)}
          count={archivedSessions.length}
        />
        {archiveExpanded && (
          <ul className="mt-1 max-h-36 space-y-0.5 overflow-y-auto text-sm">
            {archivedSessions.length === 0 && !listError && (
              <li className="px-2 py-2 text-xs text-gray-400">暂无归档</li>
            )}
            {archivedSessions.map((s) => (
              <li key={s.id}>
                <div className="group flex items-center gap-0.5 rounded hover:bg-gray-100">
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate px-2 py-1.5 text-left text-gray-600"
                    onClick={() => openChatSession(s.id)}
                    title={`${s.title}（已归档）`}
                  >
                    {s.title}
                  </button>
                  <div className="flex shrink-0 opacity-70 group-hover:opacity-100">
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
    </div>
  )
}
