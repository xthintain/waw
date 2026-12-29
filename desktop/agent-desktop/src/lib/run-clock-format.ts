/**
 * How the run clock above the composer reads at each magnitude:
 * integer seconds under a minute (`0s`, `28s`), `m:ss` under an hour
 * (`1:32`), then hours and minutes (`1h5min`).
 *
 * Seconds are floored so 59.9s stays `59s` rather than crossing into `60s`.
 * Negative spans clamp to zero: a clock that started in the future is a
 * clock error, not a reason to print a minus sign at the user.
 */
export function formatRunDuration(ms: number): string {
  const totalSec = Math.floor(Math.max(0, ms) / 1000)
  if (totalSec < 60) return `${totalSec}s`
  if (totalSec < 3600) {
    const m = Math.floor(totalSec / 60)
    const s = totalSec % 60
    return `${m}:${String(s).padStart(2, '0')}`
  }
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  return `${h}h${m}min`
}

/**
 * Compact integer-second span for step/tool/thinking/notice durations:
 * `0s`..`59s` under a minute, then `m:ss` (`1:05`) or `XmYYs` (`1m05s`).
 */
export function formatIntegerSeconds(ms: number, style: 'colon' | 'unit' = 'colon'): string {
  if (!Number.isFinite(ms) || ms < 0) return style === 'unit' ? '' : '0s'
  const totalSec = Math.floor(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return style === 'unit'
    ? `${m}m${String(s).padStart(2, '0')}s`
    : `${m}:${String(s).padStart(2, '0')}`
}

const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/**
 * Format a conversation turn end time:
 * - Over 2 days ago (`now - endedAt > 2 days`): `YYYY-MM-DD`
 * - Within 2 days (or slightly in the future from clock skew): `MM-DD HH:mm`
 */
export function formatTurnEndedAt(endedAt: number, now = Date.now()): string {
  if (!Number.isFinite(endedAt) || endedAt <= 0) return ''
  const d = new Date(endedAt)
  if (Number.isNaN(d.getTime())) return ''
  const year = d.getFullYear()
  const month = pad2(d.getMonth() + 1)
  const day = pad2(d.getDate())
  const ageMs = now - endedAt
  if (ageMs >= 0 && ageMs > TWO_DAYS_MS) {
    return `${year}-${month}-${day}`
  }
  const hour = pad2(d.getHours())
  const minute = pad2(d.getMinutes())
  return `${month}-${day} ${hour}:${minute}`
}

/** Full timestamp (`YYYY-MM-DD HH:mm:ss`) for hover tooltips. */
export function formatFullTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}
