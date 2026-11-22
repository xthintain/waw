/**
 * Right-to-left degradation helper shared by the chrome rows.
 *
 * Keeps the leading items while their cumulative width (gaps included) fits in
 * `budget`; the first item that would overflow — and everything to its right —
 * is dropped. Right-most items are therefore the first to go, which is the
 * whole point: the load-bearing part sits on the left.
 */
export function fitFromLeft<T>(
  keys: readonly T[],
  width: (k: T) => number,
  gap: number,
  budget: number,
): T[] {
  const out: T[] = []
  let used = 0
  for (const k of keys) {
    const next = used + (out.length > 0 ? gap : 0) + width(k)
    if (next > budget) break
    used = next
    out.push(k)
  }
  return out
}

/** Sum of the kept items' widths, gaps included — what the row will occupy. */
export function usedWidth<T>(keys: readonly T[], width: (k: T) => number, gap: number): number {
  let used = 0
  keys.forEach((k, i) => {
    used += (i > 0 ? gap : 0) + width(k)
  })
  return used
}
