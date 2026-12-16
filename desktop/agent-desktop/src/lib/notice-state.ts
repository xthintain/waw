/** Pure upsert/merge rules for structured transcript notices (`ChatMessage.notices`). */
import type { TuiNotice, TuiNoticeData } from '@waw/shared-types'

const ERROR_FAMILY = new Set(['llm-error', 'llm-retry-failed', 'empty-response', 'generic'])

function definedData(data: TuiNoticeData | undefined): TuiNoticeData {
  if (!data) return {}
  const out: TuiNoticeData = {}
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined && value !== null && value !== '') {
      ;(out as Record<string, unknown>)[key] = value
    }
  }
  return out
}

/** Normalise a host notice (fill missing key/time, drop undefined fields). */
export function normalizeNotice(raw: TuiNotice): TuiNotice {
  const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : Date.now()
  const data = definedData(raw.data)
  return {
    ...raw,
    key: raw.key || `notice:${raw.kind}:${at}`,
    at,
    ...(Object.keys(data).length > 0 ? { data } : {}),
  }
}

function sameError(a: TuiNotice, b: TuiNotice): boolean {
  const left = a.data?.error?.trim()
  const right = b.data?.error?.trim()
  if (!left || !right) return false
  return left === right || left.includes(right) || right.includes(left)
}

/** Whether two notices describe the same logical event without sharing a key. */
export function sameNotice(a: TuiNotice, b: TuiNotice): boolean {
  if (a.key === b.key) return true
  if (a.kind === 'run-interrupted' && b.kind === 'run-interrupted') return true
  if (ERROR_FAMILY.has(a.kind) && ERROR_FAMILY.has(b.kind) && sameError(a, b)) return true
  return false
}

/** Merge an update into the existing notice, keeping its key/position. */
export function mergeNotice(previous: TuiNotice, next: TuiNotice): TuiNotice {
  const data = { ...definedData(previous.data), ...definedData(next.data) }
  // Terminal retry states keep the context for the detail view, but a pending
  // retry's delay is no longer meaningful and would leak a stale countdown.
  if (next.kind === 'llm-retry-recovered' || next.kind === 'llm-retry-failed') {
    delete data.delayMs
  }
  return {
    ...previous,
    ...next,
    key: previous.key,
    at: next.at ?? previous.at,
    ...(Object.keys(data).length > 0 ? { data } : {}),
  }
}

export type NoticeUpsert = {
  notices: TuiNotice[]
  /** True when the notice opened a new key (caller adds a segment marker). */
  isNew: boolean
  changed: boolean
}

export function upsertNotices(
  existing: readonly TuiNotice[] | undefined,
  incoming: TuiNotice,
): NoticeUpsert {
  const list = existing ?? []
  let index = list.findIndex((item) => item.key === incoming.key)
  if (index < 0) index = list.findIndex((item) => sameNotice(item, incoming))
  if (index >= 0) {
    const merged = mergeNotice(list[index]!, incoming)
    if (JSON.stringify(merged) === JSON.stringify(list[index])) {
      return { notices: [...list], isNew: false, changed: false }
    }
    const notices = [...list]
    notices[index] = merged
    return { notices, isNew: false, changed: true }
  }
  const inserted = normalizeNotice(incoming)
  return { notices: [...list, inserted], isNew: true, changed: true }
}

/** A locally produced notice (desktop-side errors/status, not from the host). */
export function localNotice(input: {
  key?: string
  kind?: TuiNotice['kind']
  severity: TuiNotice['severity']
  title: string
  data?: TuiNoticeData
  final?: boolean
}): TuiNotice {
  return {
    key: input.key ?? `local:${crypto.randomUUID()}`,
    kind: input.kind ?? 'local',
    severity: input.severity,
    title: input.title,
    ...(input.data ? { data: input.data } : {}),
    at: Date.now(),
    ...(input.final || input.severity === 'error' ? { final: true } : {}),
  }
}
