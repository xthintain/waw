/**
 * How the run clock above the composer reads at each magnitude:
 * hundredths of a second under a minute (`0.12 s`), `m:ss` under an hour
 * (`1:32`), then hours and minutes (`1h5min`).
 *
 * Seconds are floored to the hundredth so a 100ms tick never prints the
 * next magnitude a moment early (59.9s stays `59.90 s`, not `60.00 s`).
 * Negative spans clamp to zero: a clock that started in the future is a
 * clock error, not a reason to print a minus sign at the user.
 */
export function formatRunDuration(ms: number): string {
  const v = Math.max(0, ms)
  if (v < 60_000) return `${(Math.floor(v / 10) / 100).toFixed(2)} s`
  const totalSec = Math.floor(v / 1000)
  if (totalSec < 3600) {
    const m = Math.floor(totalSec / 60)
    const s = totalSec % 60
    return `${m}:${String(s).padStart(2, '0')}`
  }
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  return `${h}h${m}min`
}
