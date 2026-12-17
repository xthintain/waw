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
