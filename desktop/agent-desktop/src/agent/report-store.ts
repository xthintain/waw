/**
 * Report blocks for the chat's right pane.
 *
 * The host's BUILT-IN `ui::report` tool owns the truth (`.waw/reports/*.json`);
 * this store is the desktop's mirror of the frames it pushes, plus the one
 * connect-time snapshot the host sends for every persisted session. No plugin
 * is involved on either side.
 *
 * Only whole blocks are held, keyed by session and id: a frame always carries
 * the complete block, so an upsert is the only operation, and an out-of-order
 * frame is dropped by its own `updatedAt` rather than by arrival order.
 */
import type { TuiReport, TuiReportStatus, TuiReportStep } from './tui-types'

const STATUSES: ReadonlySet<string> = new Set<TuiReportStatus>([
  'running',
  'done',
  'failed',
  'partial',
  'cancelled',
])
const STEP_STATES: ReadonlySet<string> = new Set([
  'pending',
  'running',
  'done',
  'failed',
  'skipped',
])

/** With more blocks than this, only the newest one stays open. */
export const REPORT_EXPAND_LIMIT = 3

const bySession = new Map<string, Map<string, TuiReport>>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getReportsVersion(): number {
  return version
}

export function subscribeReports(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

/** A frame from an older host build is dropped rather than half-painted. */
export function parseReport(value: unknown): TuiReport | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = str(raw.id)
  const sessionId = str(raw.sessionId)
  const title = str(raw.title)
  const status = str(raw.status)
  if (!id || !sessionId || !title || !status || !STATUSES.has(status)) return null
  if (typeof raw.createdAt !== 'number' || typeof raw.updatedAt !== 'number') return null
  const report: TuiReport = {
    id,
    sessionId,
    title,
    status: status as TuiReportStatus,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
  const note = str(raw.note)
  if (note) report.note = note
  const summary = str(raw.summary)
  if (summary) report.summary = summary
  if (Array.isArray(raw.steps)) {
    report.steps = raw.steps.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const step = item as Record<string, unknown>
      const key = str(step.key)
      const label = str(step.label)
      const state = str(step.state)
      if (!key || !label || !state || !STEP_STATES.has(state)) return []
      const detail = str(step.detail)
      return [
        {
          key,
          label,
          state: state as TuiReportStep['state'],
          ...(detail ? { detail } : {}),
        },
      ]
    })
  }
  if (Array.isArray(raw.facts)) {
    report.facts = raw.facts.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const fact = item as Record<string, unknown>
      const label = str(fact.label)
      const factValue = str(fact.value)
      if (!label || !factValue) return []
      const tone = str(fact.tone)
      return [
        {
          label,
          value: factValue,
          ...(tone === 'ok' || tone === 'warn' || tone === 'bad' ? { tone } : {}),
        },
      ]
    })
  }
  if (Array.isArray(raw.artifacts)) {
    report.artifacts = raw.artifacts.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const artifact = item as Record<string, unknown>
      const label = str(artifact.label)
      if (!label) return []
      const path = str(artifact.path)
      const url = str(artifact.url)
      const noteText = str(artifact.note)
      return [
        {
          label,
          ...(path ? { path } : {}),
          ...(url ? { url } : {}),
          ...(noteText ? { note: noteText } : {}),
        },
      ]
    })
  }
  return report
}

export function applyReportUpdate(value: unknown): void {
  const report = parseReport(value)
  if (!report) return
  let session = bySession.get(report.sessionId)
  if (!session) {
    session = new Map()
    bySession.set(report.sessionId, session)
  }
  const existing = session.get(report.id)
  // A connect snapshot can arrive after a live frame for the same block; the
  // block's own timestamp decides which one is current.
  if (existing && existing.updatedAt > report.updatedAt) return
  if (existing && existing.updatedAt === report.updatedAt && sameBlock(existing, report)) return
  session.set(report.id, report)
  emit()
}

/** Replace a session's set from `GET /reports` (a recovery path, not the live one). */
export function syncReportsFromServer(sessionId: string, rows: unknown[]): void {
  const next = new Map<string, TuiReport>()
  for (const row of rows) {
    const report = parseReport(row)
    if (report && report.sessionId === sessionId) next.set(report.id, report)
  }
  if (next.size === 0) {
    if (bySession.delete(sessionId)) emit()
    return
  }
  bySession.set(sessionId, next)
  emit()
}

function sameBlock(a: TuiReport, b: TuiReport): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Running work first, then the most recently touched block. */
export function sessionReports(sessionId: string | undefined | null): TuiReport[] {
  if (!sessionId) return []
  const session = bySession.get(sessionId)
  if (!session) return []
  return [...session.values()].sort((a, b) => {
    const runA = a.status === 'running' ? 1 : 0
    const runB = b.status === 'running' ? 1 : 0
    if (runA !== runB) return runB - runA
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt
    return a.id.localeCompare(b.id)
  })
}

/**
 * Which blocks are open when the user has expressed no preference.
 *
 * Up to three fit; past that the pane becomes a stack of headers with the
 * newest block open — the list stays scannable, and a live update pulls its
 * block back to the top and reopens it.
 */
export function defaultExpandedIds(reports: TuiReport[]): string[] {
  if (reports.length <= REPORT_EXPAND_LIMIT) return reports.map((report) => report.id)
  return reports.length > 0 ? [reports[0]!.id] : []
}

export function isReportSettled(report: Pick<TuiReport, 'status'>): boolean {
  return report.status !== 'running'
}

/** Tests only. */
export function resetReports(): void {
  bySession.clear()
  listeners.clear()
  version = 0
}
