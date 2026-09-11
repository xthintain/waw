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

/** Wall clock as HH:MM:SS. */
export function fmtClock(d: Date): string {
  return d.toTimeString().slice(0, 8)
}

/** Compact a long model id by hiding the vendor prefix, e.g. deepseek-ai/DeepSeek… -> DeepSeek. */
export function shortModel(model: string): string {
  const seg = model.split('/').pop()
  return seg && seg.length > 0 ? seg : model
}
