// 会话页：侧栏已承接主流程；本页作为归档/完整列表备用入口。
import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@waw/shared-types'
import { formatApiError, workspaceApi } from '../services/api'
import { useUiStore } from '../stores/ui.store'

export function SessionsPage() {
  const openChatSession = useUiStore((s) => s.openChatSession)
  const bumpSessionList = useUiStore((s) => s.bumpSessionList)
  const [sessions, setSessions] = useState<Session[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setErr(null)
      setSessions(await workspaceApi.listSessions(true))
    } catch (e) {
      setErr(formatApiError(e))
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  async function restore(id: string): Promise<void> {
    setBusyId(id)
    setErr(null)
    try {
      await workspaceApi.unarchiveSession(id)
      bumpSessionList()
      await reload()
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setBusyId(null)
    }
  }

  const active = sessions.filter((s) => !s.archived)
  const archived = sessions.filter((s) => s.archived)

  return (
    <div>
      <h2 className="mb-2 text-xl font-semibold">会话</h2>
      <p className="mb-4 text-sm text-gray-500">
        日常请用左侧历史 / 归档区；此处可浏览全部并恢复归档。
      </p>
      {err && <p className="mb-3 text-sm text-red-600">{err}</p>}

      <h3 className="mb-2 text-sm font-medium text-gray-700">活跃（{active.length}）</h3>
      <ul className="mb-6 max-w-xl divide-y rounded border">
        {active.length === 0 && <li className="px-4 py-3 text-sm text-gray-400">暂无活跃会话</li>}
        {active.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-gray-50"
              onClick={() => openChatSession(s.id)}
            >
              <span>{s.title}</span>
              <span className="text-xs text-gray-400">
                {new Date(s.updatedAt).toLocaleString()}
              </span>
            </button>
          </li>
        ))}
      </ul>

      <h3 className="mb-2 text-sm font-medium text-gray-700">归档（{archived.length}）</h3>
      <ul className="max-w-xl divide-y rounded border">
        {archived.length === 0 && <li className="px-4 py-3 text-sm text-gray-400">暂无归档</li>}
        {archived.map((s) => (
          <li key={s.id} className="flex items-center gap-2 px-4 py-2">
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left text-gray-700 hover:text-gray-900"
              onClick={() => openChatSession(s.id)}
            >
              {s.title}
            </button>
            <span className="shrink-0 text-xs text-gray-400">
              {new Date(s.updatedAt).toLocaleString()}
            </span>
            <button
              type="button"
              disabled={busyId === s.id}
              className="shrink-0 rounded border border-orange-200 bg-orange-50 px-2 py-1 text-xs text-orange-800 hover:bg-orange-100 disabled:opacity-50"
              onClick={() => void restore(s.id)}
            >
              {busyId === s.id ? '恢复中…' : '恢复'}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
