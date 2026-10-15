import { isDesktopDemoMode } from '../api/http'
import { sessionsApi, workspacesApi } from '../api/sessions'
import { ensureDesktopAuth } from '../llm/auth'
import { getAccessToken } from '../api/http'
import type { Project, Session } from '../types'
import { projectFromApi, sessionFromApi } from './map'
import { getAgentWs } from './ws'

export type BootResult = {
  live: boolean
  projects: Project[]
  sessions: Session[]
  activeSessionId: string
}

export async function bootDesktopBackend(): Promise<BootResult | null> {
  if (isDesktopDemoMode()) return null
  const ok = await ensureDesktopAuth()
  if (!ok) return null

  try {
    const [workspaces, sessions] = await Promise.all([
      workspacesApi.list(false),
      sessionsApi.list(false),
    ])
    const projects = workspaces.map(projectFromApi)
    const mapped = sessions.map((row) => sessionFromApi(row))
    if (projects.length === 0 || mapped.length === 0) {
      // 后端空库：建默认工作区会话
      if (projects.length === 0) return null
      const created = await workspacesApi.createSession(projects[0].id)
      const session = sessionFromApi(created)
      return {
        live: true,
        projects,
        sessions: [session],
        activeSessionId: session.id,
      }
    }
    return {
      live: true,
      projects,
      sessions: mapped,
      activeSessionId: mapped[0].id,
    }
  } catch {
    return null
  }
}

export function connectAgentSocket(): boolean {
  const token = getAccessToken()
  if (!token) return false
  getAgentWs().connect(token, true)
  return true
}
