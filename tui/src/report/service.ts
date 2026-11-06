/**
 * Report blocks: the single writer the model tool and the desktop route share.
 *
 * Every mutation goes through here, so "who has to learn about a change" has
 * one answer: the cache is updated, the file is rewritten, and one
 * `report_updated` frame is emitted for the block. The UI never reads the file
 * itself and the model never writes it directly.
 */
import type { AgentEvent } from '../feed/events.js'
import {
  REPORT_CAPS,
  clip,
  isReportStatus,
  isStepState,
  type Report,
  type ReportArtifact,
  type ReportFact,
  type ReportStatus,
  type ReportStep,
  type ReportStepState,
} from './types.js'
import { readReports, writeReports } from './store.js'

export type ReportResult<T> = ({ ok: true } & T) | { ok: false; error: string }

export interface OpenReportInput {
  id?: string
  title: string
  status?: string
  note?: string
}

export interface UpdateReportInput {
  id: string
  title?: string
  status?: string
  note?: string
  summary?: string
  steps?: ReportStep[]
  facts?: ReportFact[]
  artifacts?: ReportArtifact[]
}

export interface StepReportInput {
  id: string
  step: { key?: string; label: string; state?: string; detail?: string }
}

export interface ReportService {
  list(sessionId?: string): Promise<ReportResult<{ reports: Report[] }>>
  get(sessionId: string | undefined, id?: string): Promise<ReportResult<{ reports: Report[] }>>
  open(
    sessionId: string | undefined,
    input: OpenReportInput,
  ): Promise<ReportResult<{ report: Report }>>
  update(
    sessionId: string | undefined,
    input: UpdateReportInput,
  ): Promise<ReportResult<{ report: Report }>>
  step(
    sessionId: string | undefined,
    input: StepReportInput,
  ): Promise<ReportResult<{ report: Report }>>
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function reportId(given: string | undefined, title: string): string {
  const raw = (given ?? '').trim()
  if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(raw)) return raw
  return slug(title).slice(0, 48) || `r${Date.now().toString(36).slice(-6)}`
}

function stepKey(given: string | undefined, label: string, index: number): string {
  const raw = (given ?? '').trim()
  if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(raw)) return raw
  return slug(label).slice(0, 48) || `s${index + 1}`
}

function normalizeSteps(raw: unknown): ReportStep[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const steps: ReportStep[] = []
  const used = new Set<string>()
  for (const [index, item] of raw.slice(0, REPORT_CAPS.steps).entries()) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const label = clip(String(row.label ?? ''), REPORT_CAPS.stepLabel)
    if (!label) continue
    let key = stepKey(typeof row.key === 'string' ? row.key : undefined, label, index)
    if (used.has(key)) key = `${key}-${index + 1}`
    used.add(key)
    const state: ReportStepState = isStepState(row.state) ? row.state : 'pending'
    const detail =
      typeof row.detail === 'string' && row.detail.trim()
        ? clip(row.detail, REPORT_CAPS.stepDetail)
        : undefined
    steps.push({ key, label, state, ...(detail ? { detail } : {}) })
  }
  return steps
}

function normalizeFacts(raw: unknown): ReportFact[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw
    .slice(0, REPORT_CAPS.facts)
    .map((item): ReportFact | null => {
      if (!item || typeof item !== 'object') return null
      const row = item as Record<string, unknown>
      const label = clip(String(row.label ?? ''), REPORT_CAPS.factLabel)
      if (!label) return null
      const fact: ReportFact = {
        label,
        value: clip(String(row.value ?? ''), REPORT_CAPS.factValue),
      }
      if (row.tone === 'ok' || row.tone === 'warn' || row.tone === 'bad') fact.tone = row.tone
      return fact
    })
    .filter((row): row is ReportFact => row !== null)
}

function normalizeArtifacts(raw: unknown): ReportArtifact[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw
    .slice(0, REPORT_CAPS.artifacts)
    .map((item): ReportArtifact | null => {
      if (!item || typeof item !== 'object') return null
      const row = item as Record<string, unknown>
      const path = typeof row.path === 'string' ? row.path.trim() : ''
      const url = typeof row.url === 'string' ? row.url.trim() : ''
      const label = clip(String(row.label ?? '') || path || url, REPORT_CAPS.artifactLabel)
      if (!label) return null
      const artifact: ReportArtifact = { label }
      if (path) artifact.path = path
      if (url) artifact.url = url
      if (typeof row.note === 'string' && row.note.trim()) {
        artifact.note = clip(row.note, REPORT_CAPS.artifactNote)
      }
      return artifact
    })
    .filter((row): row is ReportArtifact => row !== null)
}

function statusOf(raw: unknown, fallback: ReportStatus): ReportStatus {
  return isReportStatus(raw) ? raw : fallback
}

/** Running work first, then the most recently touched blocks. */
export function displayOrder(reports: Report[]): Report[] {
  return [...reports].sort((a, b) => {
    const runA = a.status === 'running' ? 1 : 0
    const runB = b.status === 'running' ? 1 : 0
    if (runA !== runB) return runB - runA
    return b.updatedAt - a.updatedAt
  })
}

export function createReportService(
  workspaceRoot: string,
  emit: (event: AgentEvent, sessionId?: string) => void,
): ReportService {
  const cache = new Map<string, Report[]>()
  const loaded = new Set<string>()
  const chains = new Map<string, Promise<unknown>>()

  function keyOf(sessionId?: string): string {
    return sessionId && /^[a-zA-Z0-9_-]{1,64}$/.test(sessionId) ? sessionId : 'current'
  }

  /** One writer per conversation: a step and an update cannot interleave. */
  function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    chains.set(
      key,
      next.catch(() => undefined),
    )
    return next
  }

  async function ensure(sessionId: string): Promise<Report[]> {
    if (!loaded.has(sessionId)) {
      cache.set(sessionId, await readReports(workspaceRoot, sessionId))
      loaded.add(sessionId)
    }
    return cache.get(sessionId) ?? []
  }

  async function commit(sessionId: string, reports: Report[]): Promise<void> {
    cache.set(sessionId, reports)
    loaded.add(sessionId)
    await writeReports(workspaceRoot, sessionId, reports)
  }

  function publish(sessionId: string, report: Report): void {
    emit({ type: 'report_updated', report }, sessionId)
  }

  function find(reports: Report[], id: string): Report | undefined {
    return reports.find((report) => report.id === id)
  }

  async function open(
    sessionIdRaw: string | undefined,
    input: OpenReportInput,
  ): Promise<ReportResult<{ report: Report }>> {
    const sessionId = keyOf(sessionIdRaw)
    const title = clip(String(input.title ?? ''), REPORT_CAPS.title)
    if (!title) return { ok: false, error: 'title required（这块汇报叫什么）' }
    return serial(sessionId, async () => {
      const reports = [...(await ensure(sessionId))]
      const id = reportId(input.id, title)
      const status = statusOf(input.status, 'running')
      const note =
        typeof input.note === 'string' && input.note.trim()
          ? clip(input.note, REPORT_CAPS.note)
          : undefined
      const now = Date.now()
      const existing = find(reports, id)
      if (existing) {
        const next: Report = {
          ...existing,
          title,
          status,
          ...(note !== undefined ? { note } : {}),
          updatedAt: now,
        }
        reports[reports.indexOf(existing)] = next
        await commit(sessionId, reports)
        publish(sessionId, next)
        return { ok: true, report: next }
      }
      if (reports.length >= REPORT_CAPS.reports) {
        return {
          ok: false,
          error: `汇报块已达 ${REPORT_CAPS.reports} 个上限；先结束并复用 id，不要无限开新块`,
        }
      }
      const report: Report = {
        id,
        sessionId,
        title,
        status,
        ...(note !== undefined ? { note } : {}),
        createdAt: now,
        updatedAt: now,
      }
      reports.push(report)
      await commit(sessionId, reports)
      publish(sessionId, report)
      return { ok: true, report }
    })
  }

  async function update(
    sessionIdRaw: string | undefined,
    input: UpdateReportInput,
  ): Promise<ReportResult<{ report: Report }>> {
    const sessionId = keyOf(sessionIdRaw)
    const id = String(input.id ?? '').trim()
    if (!id) return { ok: false, error: 'report required（要更新哪一块）' }
    return serial(sessionId, async () => {
      const reports = [...(await ensure(sessionId))]
      const existing = find(reports, id)
      if (!existing) {
        return { ok: false, error: `没有这块汇报：${id}（先用 list 看 id）` }
      }
      const next: Report = { ...existing, updatedAt: Date.now() }
      if (typeof input.title === 'string' && input.title.trim()) {
        next.title = clip(input.title, REPORT_CAPS.title)
      }
      if (input.status !== undefined) next.status = statusOf(input.status, existing.status)
      if (typeof input.note === 'string') {
        const note = clip(input.note, REPORT_CAPS.note)
        if (note) next.note = note
        else delete next.note
      }
      if (typeof input.summary === 'string') {
        const summary = clip(input.summary, REPORT_CAPS.summary)
        if (summary) next.summary = summary
        else delete next.summary
      }
      const steps = normalizeSteps(input.steps)
      if (steps) next.steps = steps
      const facts = normalizeFacts(input.facts)
      if (facts) next.facts = facts
      const artifacts = normalizeArtifacts(input.artifacts)
      if (artifacts) next.artifacts = artifacts
      reports[reports.indexOf(existing)] = next
      await commit(sessionId, reports)
      publish(sessionId, next)
      return { ok: true, report: next }
    })
  }

  async function step(
    sessionIdRaw: string | undefined,
    input: StepReportInput,
  ): Promise<ReportResult<{ report: Report }>> {
    const sessionId = keyOf(sessionIdRaw)
    const id = String(input.id ?? '').trim()
    if (!id) return { ok: false, error: 'report required' }
    const raw = input.step ?? ({} as StepReportInput['step'])
    const label = clip(String(raw.label ?? ''), REPORT_CAPS.stepLabel)
    if (!label) return { ok: false, error: 'step.label required' }
    return serial(sessionId, async () => {
      const reports = [...(await ensure(sessionId))]
      const existing = find(reports, id)
      if (!existing) {
        return { ok: false, error: `没有这块汇报：${id}（先用 op=open 建块）` }
      }
      const steps = [...(existing.steps ?? [])]
      const key = stepKey(raw.key, label, steps.length)
      const index = steps.findIndex((row) => row.key === key)
      const state: ReportStepState = isStepState(raw.state)
        ? raw.state
        : index >= 0
          ? steps[index]!.state
          : 'running'
      const detail =
        typeof raw.detail === 'string' && raw.detail.trim()
          ? clip(raw.detail, REPORT_CAPS.stepDetail)
          : undefined
      if (index >= 0) {
        steps[index] = { key, label, state, ...(detail ? { detail } : {}) }
      } else if (steps.length >= REPORT_CAPS.steps) {
        return { ok: false, error: `步骤已达 ${REPORT_CAPS.steps} 个上限` }
      } else {
        steps.push({ key, label, state, ...(detail ? { detail } : {}) })
      }
      const next: Report = { ...existing, steps, updatedAt: Date.now() }
      reports[reports.indexOf(existing)] = next
      await commit(sessionId, reports)
      publish(sessionId, next)
      return { ok: true, report: next }
    })
  }

  async function list(sessionIdRaw?: string): Promise<ReportResult<{ reports: Report[] }>> {
    const reports = await ensure(keyOf(sessionIdRaw))
    return { ok: true, reports: displayOrder(reports) }
  }

  async function get(
    sessionIdRaw: string | undefined,
    id?: string,
  ): Promise<ReportResult<{ reports: Report[] }>> {
    const reports = await ensure(keyOf(sessionIdRaw))
    if (id) {
      const found = find(reports, id)
      return found ? { ok: true, reports: [found] } : { ok: false, error: `没有这块汇报：${id}` }
    }
    return { ok: true, reports: displayOrder(reports) }
  }

  return { list, get, open, update, step }
}
