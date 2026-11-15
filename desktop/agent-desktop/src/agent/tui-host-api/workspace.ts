// TUI host API — sessions, projects, workspace binding and meta sync.
import type { TuiProjectMeta, TuiSessionMeta } from '../tui-types'
import { getTuiHostBase, post } from '../tui-host-transport'

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

export async function tuiFetchSessions(): Promise<TuiSessionMeta[]> {
  try {
    const res = await fetch(`${base()}/sessions`)
    if (!res.ok) return []
    const data = (await res.json()) as { sessions?: TuiSessionMeta[] }
    return data.sessions ?? []
  } catch {
    return []
  }
}

export async function tuiFetchProjects(): Promise<TuiProjectMeta[]> {
  try {
    const res = await fetch(`${base()}/projects`)
    if (!res.ok) return []
    const data = (await res.json()) as { projects?: TuiProjectMeta[] }
    return data.projects ?? []
  } catch {
    return []
  }
}

/**
 * Bind this conversation's workspace: a remote project (`ssh://alias/path`), a
 * local project (its absolute directory), or `null` for the host's default.
 */
export async function tuiSetWorkspace(
  sessionId: string,
  location: string | null,
): Promise<{ ok: boolean; message?: string }> {
  if (location?.startsWith('ssh://')) {
    try {
      const { getSshPassphrase } = await import('../../settings/ssh-remote')
      const { syncSshPassphrase } = await import('../../shell/ssh-discover')
      const pass = getSshPassphrase()
      if (pass) await syncSshPassphrase(pass)
    } catch {
      /* browse/tool paths still pass passphrase inline when available */
    }
  }
  // 工作区按会话绑定：不带 sessionId 会把别的对话的远程根一起改掉。
  const r = await post('/workspace', { sessionId, location })
  return { ok: r.ok, message: r.message }
}

export async function tuiUpsertProject(
  project: TuiProjectMeta,
): Promise<{ ok: boolean; message?: string }> {
  const r = await post('/projects', project)
  return { ok: r.ok, ...(r.message ? { message: r.message } : {}) }
}

export async function tuiPatchSessionMeta(
  id: string,
  patch: {
    projectId?: string
    title?: string
    pinned?: boolean
    archived?: boolean
    avgTokPerSec?: number | null
  },
): Promise<boolean> {
  const r = await post('/sessions/meta', { id, ...patch })
  return r.ok
}

/** Permanently remove a session (meta row + JSONL). */
export async function tuiDeleteSession(id: string): Promise<boolean> {
  const r = await post('/sessions/delete', { id })
  return r.ok
}

/** Remove a project; when `deleteSessions` is true, also wipe its conversations. */
export async function tuiDeleteProject(
  id: string,
  opts?: { deleteSessions?: boolean },
): Promise<boolean> {
  const r = await post('/projects/delete', {
    id,
    deleteSessions: opts?.deleteSessions ?? false,
  })
  return r.ok
}

export async function tuiSyncMeta(): Promise<boolean> {
  const r = await post('/meta/sync')
  return r.ok
}
