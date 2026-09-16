/** Pure formatting helpers — no UI dependency, unit-testable. */

/** Context gauge fill percent (0–100). */
export function pct(used: number, cap: number): number {
  if (cap <= 0) return 0
  const v = Math.round((used / cap) * 100)
  return Math.max(0, Math.min(100, v))
}

/** Runtime as HH:MM:SS from a millisecond span. */
export function fmtRuntime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(h)}:${p(m)}:${p(sec)}`
}

/**
 * Compact duration for per-turn/per-tool stats: `823ms` under a second, `2.4s`
 * under a minute, then `1m04s` — stable width per magnitude so stream lines
 * don't jitter.
 */
export function fmtMs(ms: number): string {
  const v = Math.max(0, ms)
  if (v < 1000) return `${Math.round(v)}ms`
  if (v < 60_000) return `${(v / 1000).toFixed(1)}s`
  const m = Math.floor(v / 60_000)
  const s = Math.round((v % 60_000) / 1000)
  return `${m}m${String(s).padStart(2, '0')}s`
}

/** Compact count for stream stats: 842, 1.2k, 12k — stable width per magnitude. */
export function fmtCount(n: number): string {
  const v = Math.max(0, Math.round(n))
  if (v < 1000) return String(v)
  if (v < 10_000) return `${(v / 1000).toFixed(1)}k`
  return `${Math.round(v / 1000)}k`
}

/** Wall clock as HH:MM:SS. */
export function fmtClock(d: Date): string {
  return d.toTimeString().slice(0, 8)
}

/** Compact a long model id by hiding the vendor prefix, e.g. deepseek-ai/DeepSeek… -> DeepSeek. */
export function shortModel(model: string): string {
  const seg = model.split('/').pop()
  return seg && seg.length > 0 ? seg : model
}
