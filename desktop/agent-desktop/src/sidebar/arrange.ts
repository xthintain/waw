import type { Project, Session } from '../types'
import type { SessionArrange } from './prefs'

function compareSessions(a: Session, b: Session, arrange: SessionArrange): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  switch (arrange) {
    case 'updated':
      return b.updatedAt - a.updatedAt
    case 'name':
      return a.title.localeCompare(b.title, 'zh')
    case 'default':
    default:
      return a.createdAt - b.createdAt
  }
}

function compareProjects(a: Project, b: Project, arrange: SessionArrange): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  switch (arrange) {
    case 'name':
      return a.name.localeCompare(b.name, 'zh')
    case 'updated': {
      // projects ordered by latest session activity among visible sessions
      return 0
    }
    case 'default':
    default:
      return a.createdAt - b.createdAt
  }
}

export function sortSessions(
  sessions: Session[],
  arrange: SessionArrange,
  showArchived: boolean,
): Session[] {
  return sessions
    .filter((session) => showArchived || !session.archived)
    .slice()
    .sort((a, b) => compareSessions(a, b, arrange))
}

export function sortProjects(
  projects: Project[],
  sessions: Session[],
  arrange: SessionArrange,
  showArchived: boolean,
): Project[] {
  const visible = sessions.filter((session) => showArchived || !session.archived)
  const latest = new Map<string, number>()
  for (const session of visible) {
    const prev = latest.get(session.projectId) ?? 0
    if (session.updatedAt > prev) latest.set(session.projectId, session.updatedAt)
  }

  return projects
    .filter((project) => showArchived || !project.archived)
    .slice()
    .sort((a, b) => {
      const pin = compareProjects(a, b, arrange === 'updated' ? 'default' : arrange)
      if (arrange !== 'updated') return pin !== 0 ? pin : a.createdAt - b.createdAt
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return (latest.get(b.id) ?? b.createdAt) - (latest.get(a.id) ?? a.createdAt)
    })
}

export function formatWhen(updatedAt: number, now = Date.now()): string {
  const delta = Math.max(0, now - updatedAt)
  if (delta < 60_000) return '刚才'
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`
  if (delta < 7 * 86_400_000) return `${Math.floor(delta / 86_400_000)} 天前`
  return new Date(updatedAt).toLocaleDateString('zh-CN')
}
