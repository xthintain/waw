/**
 * The chat's right column: one chronological list of everything the model is
 * doing beside the conversation.
 *
 * Three kinds share the column — reports (`ui::report`, already mirrored by
 * `report-store`), workflow runs and scheduled tasks (both polled from the TUI
 * host, because the host keeps them in memory and pushes only run statuses).
 * They are merged by creation time rather than by kind, so "what happened
 * recently" is one scan instead of three lists.
 *
 * The column can be closed. Closed does not mean blind: the store keeps
 * polling and counts what arrived since the user last looked, so the mode dock
 * can show a badge without a new block ever forcing the pane open.
 */
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchSchedules,
  tuiFetchWorkflowRuns,
  tuiFetchWorkflowTemplates,
} from './tui-host-api'
import type { TuiReport, TuiSchedulerJob, TuiWorkflowRun } from './tui-types'
import { sessionReports } from './report-store'
import { subscribeWorkflowRuns } from './workflow-run-store'

/** A settled schedule is history; keep the tail of it, not the whole file. */
const SETTLED_SCHEDULE_LIMIT = 5

export const SIDE_PANE_POLL_MS = 2_000

export type SidePaneItem =
  | { kind: 'report'; id: string; at: number; report: TuiReport }
  | { kind: 'task'; id: string; at: number; run: TuiWorkflowRun; name: string }
  | { kind: 'schedule'; id: string; at: number; job: TuiSchedulerJob }

export type SidePaneSource = {
  reports: TuiReport[]
  runs: TuiWorkflowRun[]
  jobs: TuiSchedulerJob[]
  /** templateId → display name; a missing template falls back to the label. */
  templates?: Map<string, string>
}

const listeners = new Set<() => void>()
let version = 0

/** Session the runs/jobs below belong to; `null` before the first sync. */
let loadedFor: string | null = null
let runs: TuiWorkflowRun[] = []
let jobs: TuiSchedulerJob[] = []
let templates: Map<string, string> | null = null
let hostError: string | null = null
/** sessionId → wall clock of the last time the user saw the pane. */
const seenAt = new Map<string, number>()

let syncSession: string | null = null
let timer: number | null = null
let inFlight = false
let stopRuns: (() => void) | null = null

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getSidePaneVersion(): number {
  return version
}

export function subscribeSidePane(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function runTime(run: TuiWorkflowRun): number {
  const ms = Date.parse(run.createdAt)
  return Number.isFinite(ms) ? ms : 0
}

export function isTerminalRun(run: TuiWorkflowRun): boolean {
  return run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled'
}

/** Work still going: a run that has not settled, or a job still waiting. */
export function isLiveItem(item: SidePaneItem): boolean {
  if (item.kind === 'task') return !isTerminalRun(item.run)
  if (item.kind === 'schedule') return item.job.status === 'scheduled'
  return item.report.status === 'running'
}

/**
 * Merge the three sources into one list, newest first.
 *
 * Ordering never depends on which source reported last: `at` is the creation
 * time of the thing itself, so a report that lands late still sits where it
 * happened. Reports and runs both carry session ids, and a stale run list from
 * a previous session is ignored instead of leaking into the new one.
 */
export function buildSidePaneItems(source: SidePaneSource): SidePaneItem[] {
  const items: SidePaneItem[] = []

  for (const report of source.reports) {
    items.push({ kind: 'report', id: `report:${report.id}`, at: report.createdAt, report })
  }

  for (const run of source.runs) {
    const name =
      (run.templateId && source.templates?.get(run.templateId)) || run.templateId || '任务'
    items.push({ kind: 'task', id: `task:${run.id}`, at: runTime(run), run, name })
  }

  const scheduled = source.jobs.filter((job) => job.status === 'scheduled')
  const settled = source.jobs
    .filter((job) => job.status !== 'scheduled')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, SETTLED_SCHEDULE_LIMIT)
  for (const job of [...scheduled, ...settled]) {
    items.push({ kind: 'schedule', id: `schedule:${job.id}`, at: job.createdAt, job })
  }

  return items.sort((a, b) => {
    if (a.at !== b.at) return b.at - a.at
    return a.id.localeCompare(b.id)
  })
}

export function countUnread(items: SidePaneItem[], since: number | undefined): number {
  if (since === undefined) return 0
  return items.filter((item) => item.at > since).length
}

/** The list for a session, or only its reports until the host answers. */
export function sidePaneItems(sessionId: string | undefined | null): SidePaneItem[] {
  const reports = sessionReports(sessionId)
  if (!sessionId || sessionId !== loadedFor)
    return buildSidePaneItems({ reports, runs: [], jobs: [] })
  return buildSidePaneItems({ reports, runs, jobs, templates: templates ?? undefined })
}

export function sidePaneUnread(sessionId: string | undefined | null): number {
  if (!sessionId) return 0
  return countUnread(sidePaneItems(sessionId), seenAt.get(sessionId))
}

/** Called while the pane is on screen (and when it is opened). */
export function markSidePaneSeen(sessionId: string | undefined | null): void {
  if (!sessionId) return
  if (seenAt.get(sessionId) === undefined) return
  const unread = sidePaneUnread(sessionId)
  seenAt.set(sessionId, Date.now())
  // Clearing a badge is a visible change: the dock reads this store.
  if (unread > 0) emit()
}

export function sidePaneError(): string | null {
  return hostError
}

async function refresh(): Promise<void> {
  const id = syncSession
  if (!id || inFlight) return
  inFlight = true
  try {
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      if (hostError === null) {
        hostError = 'TUI host 未连接（请先启动 pnpm --filter @waw/tui host）'
        loadedFor = id
        runs = []
        jobs = []
        emit()
      }
      return
    }

    const needTemplates = templates === null
    const [nextRuns, nextJobs, nextTemplates] = await Promise.all([
      tuiFetchWorkflowRuns(id),
      tuiFetchSchedules(id),
      needTemplates ? tuiFetchWorkflowTemplates() : Promise.resolve(null),
    ])
    // The session may have changed while these were in flight.
    if (syncSession !== id) return

    const names = nextTemplates ? new Map(nextTemplates.map((t) => [t.id, t.name])) : undefined
    const changed =
      hostError !== null ||
      loadedFor !== id ||
      JSON.stringify(nextRuns) !== JSON.stringify(runs) ||
      JSON.stringify(nextJobs) !== JSON.stringify(jobs) ||
      (names !== undefined && JSON.stringify([...names]) !== JSON.stringify([...(templates ?? [])]))

    hostError = null
    loadedFor = id
    runs = nextRuns ?? []
    jobs = nextJobs ?? []
    if (names) templates = names
    if (changed) emit()
  } catch {
    if (hostError === null) {
      hostError = '读取后台任务失败'
      emit()
    }
  } finally {
    inFlight = false
  }
}

/**
 * Follow one session: fetch now, then poll while the pane is mounted.
 *
 * Schedules can appear at any moment and have no push, so the poll runs even
 * when nothing is live — otherwise a job the model scheduled would stay
 * invisible until the user opened the pane.
 */
export function startSidePaneSync(sessionId: string | undefined | null): () => void {
  stopSidePaneSync()
  if (!sessionId) return () => undefined
  syncSession = sessionId
  if (!seenAt.has(sessionId)) seenAt.set(sessionId, Date.now())
  void refresh()
  timer = window.setInterval(() => void refresh(), SIDE_PANE_POLL_MS)
  // A pushed run status is fresher than the poll: refresh on arrival.
  stopRuns = subscribeWorkflowRuns(() => void refresh())
  return () => stopSidePaneSync(sessionId)
}

function stopSidePaneSync(only?: string): void {
  if (only && syncSession !== only) return
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
  stopRuns?.()
  stopRuns = null
  syncSession = null
}

/** Force a fetch outside the poll cadence (the pane's 刷新 action). */
export async function refreshSidePane(): Promise<void> {
  await refresh()
}

/** Tests only. */
export function resetSidePane(): void {
  stopSidePaneSync()
  listeners.clear()
  version = 0
  loadedFor = null
  runs = []
  jobs = []
  templates = null
  hostError = null
  seenAt.clear()
}
