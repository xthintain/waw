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

const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function startOfDay(at: number): number {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** `HH:mm` — the clock part every label past the hour mark carries. */
function clockAt(at: number): string {
  const date = new Date(at)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/**
 * Sidebar label for a conversation's last activity.
 *
 * Past the first hour this always keeps the clock time: conversations of one
 * project are usually touched in the same work burst, and a bare "3 小时前"
 * made every row read alike. Day boundaries are calendar days, not 24h spans,
 * so "昨天 04:03" means what it says at 07:00 and at 23:00.
 */
export function formatWhen(updatedAt: number, now = Date.now()): string {
  const delta = now - updatedAt
  if (delta < MINUTE) return '刚刚'
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)} 分钟前`
  const days = Math.round((startOfDay(now) - startOfDay(updatedAt)) / DAY)
  if (days <= 0) return clockAt(updatedAt)
  if (days === 1) return `昨天 ${clockAt(updatedAt)}`
  if (days < 7) return `${WEEKDAYS[new Date(updatedAt).getDay()]} ${clockAt(updatedAt)}`
  const date = new Date(updatedAt)
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${clockAt(updatedAt)}`
}

/** Full timestamp for the row's tooltip (seconds included). */
export function formatExactWhen(updatedAt: number): string {
  const date = new Date(updatedAt)
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${clockAt(updatedAt)}:${pad2(date.getSeconds())}`
}
