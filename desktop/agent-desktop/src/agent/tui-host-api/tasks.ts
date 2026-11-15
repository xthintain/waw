// TUI host API — background tasks, scheduled jobs and the spec index.
import type {
  TuiSchedulerJob,
  TuiSpecFeature,
  TuiSpecReadResult,
  TuiSpecWorkspaceIndex,
  TuiTaskOutput,
  TuiTaskSummary,
} from '../tui-types'
import { getTuiHostBase, post } from '../tui-host-transport'

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

// ---- background tasks -------------------------------------------------------
// The registry lives in the host's `tasks` module. `null` from a read means the
// host is unreachable or the module is off; a failed kill says why (404 unknown
// task, 409 already finished) so the panel can refresh instead of guessing.

export async function tuiFetchTasks(sessionId?: string): Promise<TuiTaskSummary[] | null> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  try {
    const res = await fetch(`${base()}/tasks${query}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; tasks?: unknown }
    if (!data.ok || !Array.isArray(data.tasks)) return null
    return data.tasks as TuiTaskSummary[]
  } catch {
    return null
  }
}

export async function tuiFetchTaskOutput(
  taskId: string,
  maxBytes?: number,
): Promise<TuiTaskOutput | null> {
  const query = new URLSearchParams({ taskId })
  if (maxBytes) query.set('maxBytes', String(maxBytes))
  try {
    const res = await fetch(`${base()}/tasks/output?${query.toString()}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; output?: TuiTaskOutput }
    return data.ok && data.output ? data.output : null
  } catch {
    return null
  }
}

export async function tuiKillTask(
  taskId: string,
): Promise<{ ok: boolean; task?: TuiTaskSummary; message?: string }> {
  const r = await post<{ task?: TuiTaskSummary }>('/tasks/kill', { taskId })
  return { ok: r.ok, task: r.task, message: r.message }
}

// ---- scheduled tasks --------------------------------------------------------
// The schedule lives in the host's `scheduler` module and is persisted there.
// `null` from a read means the host is unreachable or the module is off; a
// failed cancel returns the row's real status (200) or says why (404).

export async function tuiFetchSchedules(sessionId?: string): Promise<TuiSchedulerJob[] | null> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  try {
    const res = await fetch(`${base()}/schedules${query}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; jobs?: unknown }
    if (!data.ok || !Array.isArray(data.jobs)) return null
    return data.jobs as TuiSchedulerJob[]
  } catch {
    return null
  }
}

export async function tuiCreateSchedule(input: {
  task: string
  runAt: number
  intervalMs?: number
  sessionId?: string
}): Promise<{ ok: boolean; job?: TuiSchedulerJob; message?: string }> {
  const r = await post<{ job?: TuiSchedulerJob }>('/schedules', input)
  return { ok: r.ok, job: r.job, message: r.message }
}

export async function tuiCancelSchedule(
  id: string,
): Promise<{ ok: boolean; removed?: boolean; job?: TuiSchedulerJob; message?: string }> {
  const r = await post<{ removed?: boolean; job?: TuiSchedulerJob }>('/schedules/cancel', { id })
  return { ok: r.ok, removed: r.removed, job: r.job, message: r.message }
}

// ---- spec index (spec-kit) --------------------------------------------------
// Read-only: the map and one section. `null` means the host is unreachable or
// the spec module is off — the panel shows that instead of an empty list.

export async function tuiFetchSpecIndex(
  feature?: string,
  sessionId?: string,
): Promise<TuiSpecWorkspaceIndex | TuiSpecFeature | null> {
  const params = new URLSearchParams()
  if (feature) params.set('feature', feature)
  if (sessionId) params.set('sessionId', sessionId)
  const query = params.size > 0 ? `?${params.toString()}` : ''
  try {
    const res = await fetch(`${base()}/spec/index${query}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; index?: unknown }
    if (!data.ok || !data.index || typeof data.index !== 'object') return null
    return data.index as TuiSpecWorkspaceIndex | TuiSpecFeature
  } catch {
    return null
  }
}

export async function tuiReadSpec(input: {
  feature?: string
  artifact: string
  file?: string
  section?: string
  offset?: number
  maxChars?: number
  sessionId?: string
}): Promise<TuiSpecReadResult | null> {
  const query = new URLSearchParams({ artifact: input.artifact })
  if (input.feature) query.set('feature', input.feature)
  if (input.file) query.set('file', input.file)
  if (input.sessionId) query.set('sessionId', input.sessionId)
  if (input.section) query.set('section', input.section)
  if (input.offset != null) query.set('offset', String(input.offset))
  if (input.maxChars != null) query.set('maxChars', String(input.maxChars))
  try {
    const res = await fetch(`${base()}/spec/read?${query.toString()}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean } & Partial<TuiSpecReadResult>
    if (!data.ok || typeof data.text !== 'string' || !data.artifact) return null
    return data as TuiSpecReadResult
  } catch {
    return null
  }
}
